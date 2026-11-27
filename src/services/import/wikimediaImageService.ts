import { ImageAttributionMetadata } from '../../types/recipe';
import { isValidImageMagicBytes } from '../backup/zipBackupService';
import { MAX_IMAGE_INPUT_BYTES } from '../imageService';

export const WIKIMEDIA_API_ENDPOINT = 'https://commons.wikimedia.org/w/api.php';
const SEARCH_TIMEOUT_MS = 15_000;
const DOWNLOAD_TIMEOUT_MS = 25_000;
const PREVIEW_THUMB_WIDTH = 1280;
const MIN_IMAGE_WIDTH = 240;
const MIN_IMAGE_HEIGHT = 180;
const MAX_RESULTS_RETURNED = 12;

const ALLOWED_BITMAP_MIMES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
]);

const DISALLOWED_LICENSE_RE =
  /\b(copyrighted|all\s+rights\s+reserved|fair\s+use|non[- ]?free|no\s+permission|unknown|restricted|nc|nd|by-nc|by-nd)\b/i;

const KNOWN_FREE_LICENSE_RE =
  /\b(cc\s*0|cc0|cc[- ]by|creative\s+commons|public\s+domain|pd[- ]|gfdl|gnu|mit|bsd|fal|free\s+art|attribution|libre)\b/i;

const NON_FOOD_FILENAME_RE =
  /\b(flag\s+of|coat\s+of\s+arms|locator\s+map|map\s+of|diagram|icon|logo|signature|monument|statue|gravestone|postage\s+stamp|coin|banknote|passport|train\s+station|nádraží)\b/i;

const LEADING_QUALIFIER_WORDS = new Set([
  'món',
  'mon',
  'cách',
  'cach',
  'làm',
  'lam',
  'nấu',
  'nau',
  'truyền',
  'truyen',
  'thống',
  'thong',
  'česká',
  'ceska',
  'český',
  'cesky',
  'české',
  'ceske',
  'tradiční',
  'tradicni',
  'traditional',
  'homemade',
  'authentic',
  'classic',
  'vietnamese',
  'czech',
  'recipe',
]);

export interface WikimediaSearchCandidate {
  pageId: number;
  title: string;
  previewUrl: string;
  downloadUrl: string;
  mimeType: string;
  width: number;
  height: number;
  byteSize: number;
  attribution: ImageAttributionMetadata;
  licenseEligible: boolean;
  relevanceScore: number;
}

export interface WikimediaSearchResponse {
  ok: boolean;
  query: string;
  normalizedQuery: string;
  items: WikimediaSearchCandidate[];
  filteredMissingLicenseCount: number;
  errorCode?: 'OFFLINE' | 'INVALID_QUERY' | 'RATE_LIMITED' | 'TIMEOUT' | 'NETWORK_ERROR' | 'API_ERROR';
  message?: string;
}

export interface WikimediaRequestOptions {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export function stripHtmlAndDecodeEntities(raw: string): string {
  if (!raw) return '';
  const withoutTags = raw
    .replace(/<\s*br\s*\/?>/gi, ' ')
    .replace(/<\/\s*(p|div|li|tr)\s*>/gi, ' ')
    .replace(/<[^>]*>/g, ' ');

  const decoded = withoutTags
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_m, dec: string) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    })
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex: string) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    });

  return decoded.replace(/\s+/g, ' ').trim();
}

function validateSafeWikimediaUrl(raw: unknown): string | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  const trimmed = raw.trim();
  const normalized = trimmed.startsWith('//') ? `https:${trimmed}` : trimmed;
  try {
    const parsed = new URL(normalized);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    if (parsed.username || parsed.password) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

export function normalizeFoodSearchQuery(rawQuery: string): string {
  return rawQuery
    .replace(/[()[\]{}"']/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
}

export function buildRelaxedFoodQuery(cleanedQuery: string): string | null {
  const words = cleanedQuery.split(/\s+/).filter(Boolean);
  if (words.length <= 1) return null;
  const stripped = words.filter(
    (w) => !LEADING_QUALIFIER_WORDS.has(w.toLowerCase())
  );
  if (stripped.length >= 1 && stripped.length < words.length) {
    return stripped.join(' ');
  }
  if (words.length > 3) {
    return words.slice(0, 3).join(' ');
  }
  return null;
}

interface RawWikimediaImageInfo {
  url?: unknown;
  thumburl?: unknown;
  descriptionurl?: unknown;
  mime?: unknown;
  size?: unknown;
  width?: unknown;
  height?: unknown;
  extmetadata?: Record<string, { value?: unknown } | undefined>;
}

interface RawWikimediaPage {
  pageid?: unknown;
  title?: unknown;
  imageinfo?: RawWikimediaImageInfo[];
}

export function parseWikimediaPageToCandidate(
  page: RawWikimediaPage,
  queryTokens: string[]
): {
  candidate: WikimediaSearchCandidate | null;
  rejectedForLicense: boolean;
} {
  const pageId = typeof page.pageid === 'number' ? page.pageid : 0;
  const rawTitle = typeof page.title === 'string' ? page.title.trim() : '';
  const ii = Array.isArray(page.imageinfo) ? page.imageinfo[0] : undefined;
  if (!pageId || !rawTitle || !ii) {
    return { candidate: null, rejectedForLicense: false };
  }

  const mimeType = typeof ii.mime === 'string' ? ii.mime.toLowerCase().trim() : '';
  if (!ALLOWED_BITMAP_MIMES.has(mimeType)) {
    return { candidate: null, rejectedForLicense: false };
  }

  const width = typeof ii.width === 'number' ? ii.width : 0;
  const height = typeof ii.height === 'number' ? ii.height : 0;
  const byteSize = typeof ii.size === 'number' ? ii.size : 0;
  if (width < MIN_IMAGE_WIDTH || height < MIN_IMAGE_HEIGHT) {
    return { candidate: null, rejectedForLicense: false };
  }
  if (width > 0 && height > 0 && (width / height > 4 || height / width > 4)) {
    return { candidate: null, rejectedForLicense: false };
  }

  const originalImageUrl = validateSafeWikimediaUrl(ii.url);
  const thumbUrl = validateSafeWikimediaUrl(ii.thumburl);
  const descriptionPageUrl = validateSafeWikimediaUrl(ii.descriptionurl);
  if (!originalImageUrl || !descriptionPageUrl) {
    return { candidate: null, rejectedForLicense: false };
  }

  const ext = ii.extmetadata || {};
  const licenseName = stripHtmlAndDecodeEntities(
    typeof ext.LicenseShortName?.value === 'string' ? ext.LicenseShortName.value : ''
  );
  const licenseUrl = validateSafeWikimediaUrl(ext.LicenseUrl?.value);
  const rawArtist = stripHtmlAndDecodeEntities(
    typeof ext.Artist?.value === 'string' ? ext.Artist.value : ''
  );
  const rawCredit = stripHtmlAndDecodeEntities(
    typeof ext.Credit?.value === 'string' ? ext.Credit.value : ''
  );
  const author = rawArtist || rawCredit;
  const copyrightedFlag =
    typeof ext.Copyrighted?.value === 'string'
      ? ext.Copyrighted.value.trim().toLowerCase()
      : '';
  const restrictions = stripHtmlAndDecodeEntities(
    typeof ext.Restrictions?.value === 'string' ? ext.Restrictions.value : ''
  ).toLowerCase();

  // Strict license verification: NEVER guess or fill in missing license/URL/author
  const hasExplicitFreeLicense =
    Boolean(licenseName) &&
    Boolean(licenseUrl) &&
    Boolean(author) &&
    !DISALLOWED_LICENSE_RE.test(licenseName) &&
    !restrictions.includes('non-commercial') &&
    (copyrightedFlag !== 'true' || KNOWN_FREE_LICENSE_RE.test(licenseName));

  if (!hasExplicitFreeLicense || !licenseUrl) {
    return { candidate: null, rejectedForLicense: true };
  }

  const objectName = stripHtmlAndDecodeEntities(
    typeof ext.ObjectName?.value === 'string' ? ext.ObjectName.value : ''
  );
  const cleanFileTitle = rawTitle.replace(/^File:/i, '').replace(/_/g, ' ').trim();
  const imageTitle = (objectName && objectName.length >= 3 ? objectName : cleanFileTitle).slice(0, 220);

  const imageDescription = stripHtmlAndDecodeEntities(
    typeof ext.ImageDescription?.value === 'string' ? ext.ImageDescription.value : ''
  ).toLowerCase();
  const haystack = `${cleanFileTitle.toLowerCase()} ${imageDescription}`;

  if (NON_FOOD_FILENAME_RE.test(haystack)) {
    return { candidate: null, rejectedForLicense: false };
  }

  let relevanceScore = 0;
  for (const tok of queryTokens) {
    if (cleanFileTitle.toLowerCase().includes(tok)) relevanceScore += 3;
    else if (imageDescription.includes(tok)) relevanceScore += 1;
  }
  if (width >= 600 && height >= 450) relevanceScore += 1;

  const attribution: ImageAttributionMetadata = {
    imageTitle,
    author: author.slice(0, 240),
    sourceName: 'Wikimedia Commons',
    descriptionPageUrl,
    licenseName: licenseName.slice(0, 120),
    licenseUrl,
    originalImageUrl,
  };

  return {
    candidate: {
      pageId,
      title: imageTitle,
      previewUrl: thumbUrl || originalImageUrl,
      downloadUrl: thumbUrl || originalImageUrl,
      mimeType,
      width,
      height,
      byteSize,
      attribution,
      licenseEligible: true,
      relevanceScore,
    },
    rejectedForLicense: false,
  };
}

function createTimeoutSignal(timeoutMs: number, externalSignal?: AbortSignal): {
  signal: AbortSignal;
  wasTimedOut: () => boolean;
  cleanup: () => void;
} {
  const controller = new AbortController();
  let timedOut = false;

  const timer = globalThis.setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  const onAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort();
    } else {
      externalSignal.addEventListener('abort', onAbort, { once: true });
    }
  }

  return {
    signal: controller.signal,
    wasTimedOut: () => timedOut,
    cleanup: () => {
      globalThis.clearTimeout(timer);
      externalSignal?.removeEventListener('abort', onAbort);
    },
  };
}

async function queryCommonsPages(
  searchText: string,
  fetchFn: typeof fetch,
  signal: AbortSignal
): Promise<{ ok: true; pages: RawWikimediaPage[] } | { ok: false; status?: number; rateLimited?: boolean }> {
  const params = new URLSearchParams({
    action: 'query',
    generator: 'search',
    gsrnamespace: '6',
    gsrsearch: `filetype:bitmap ${searchText}`,
    gsrlimit: '18',
    prop: 'imageinfo',
    iiprop: 'url|mime|size|extmetadata',
    iiurlwidth: String(PREVIEW_THUMB_WIDTH),
    format: 'json',
    origin: '*',
  });

  const res = await fetchFn(`${WIKIMEDIA_API_ENDPOINT}?${params.toString()}`, {
    method: 'GET',
    credentials: 'omit',
    headers: { Accept: 'application/json' },
    signal,
  });

  if (res.status === 429) {
    return { ok: false, status: 429, rateLimited: true };
  }
  if (!res.ok) {
    return { ok: false, status: res.status };
  }

  const parsed = (await res.json()) as {
    query?: { pages?: Record<string, RawWikimediaPage> };
  };
  const pages = parsed?.query?.pages ? Object.values(parsed.query.pages) : [];
  return { ok: true, pages };
}

export async function searchWikimediaFoodImages(
  rawQuery: string,
  signal?: AbortSignal,
  options?: WikimediaRequestOptions
): Promise<WikimediaSearchResponse> {
  const normalizedQuery = normalizeFoodSearchQuery(rawQuery);
  if (!normalizedQuery) {
    return {
      ok: false,
      query: rawQuery,
      normalizedQuery: '',
      items: [],
      filteredMissingLicenseCount: 0,
      errorCode: 'INVALID_QUERY',
      message: 'Vui lòng nhập tên món ăn để tìm ảnh minh họa.',
    };
  }

  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return {
      ok: false,
      query: rawQuery,
      normalizedQuery,
      items: [],
      filteredMissingLicenseCount: 0,
      errorCode: 'OFFLINE',
      message: 'Thiết bị đang ngoại tuyến. Cần kết nối Internet để tìm ảnh trên Wikimedia Commons.',
    };
  }

  const fetchFn = options?.fetchImpl ?? ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, init));
  const { signal: reqSignal, wasTimedOut, cleanup } = createTimeoutSignal(
    options?.timeoutMs ?? SEARCH_TIMEOUT_MS,
    signal
  );

  try {
    const primaryRes = await queryCommonsPages(normalizedQuery, fetchFn, reqSignal);
    if (primaryRes.ok === false) {
      if (primaryRes.rateLimited) {
        return {
          ok: false,
          query: rawQuery,
          normalizedQuery,
          items: [],
          filteredMissingLicenseCount: 0,
          errorCode: 'RATE_LIMITED',
          message: 'Wikimedia Commons đang giới hạn tần suất truy vấn (HTTP 429). Vui lòng đợi một lát rồi thử lại.',
        };
      }
      return {
        ok: false,
        query: rawQuery,
        normalizedQuery,
        items: [],
        filteredMissingLicenseCount: 0,
        errorCode: 'API_ERROR',
        message: `Wikimedia Commons trả về lỗi (HTTP ${primaryRes.status ?? 'không xác định'}).`,
      };
    }

    let pages = [...primaryRes.pages];
    const queryTokens = normalizedQuery
      .toLowerCase()
      .split(/\s+/)
      .filter((t) => t.length >= 2);

    const seenPageIds = new Set<number>();
    const items: WikimediaSearchCandidate[] = [];
    let filteredMissingLicenseCount = 0;

    const collectPages = (rawPages: RawWikimediaPage[]) => {
      for (const page of rawPages) {
        const pid = typeof page.pageid === 'number' ? page.pageid : 0;
        if (!pid || seenPageIds.has(pid)) continue;
        seenPageIds.add(pid);
        const parsed = parseWikimediaPageToCandidate(page, queryTokens);
        if (parsed.rejectedForLicense) {
          filteredMissingLicenseCount += 1;
        }
        if (parsed.candidate) {
          items.push(parsed.candidate);
        }
      }
    };

    collectPages(pages);

    // If strict phrasing (e.g. "Česká gulášová polévka") yielded few candidates, run one relaxed food query
    if (items.length < 3) {
      const relaxed = buildRelaxedFoodQuery(normalizedQuery);
      if (relaxed && relaxed.toLowerCase() !== normalizedQuery.toLowerCase()) {
        const relaxedRes = await queryCommonsPages(relaxed, fetchFn, reqSignal);
        if (relaxedRes.ok) {
          collectPages(relaxedRes.pages);
        }
      }
    }

    items.sort((a, b) => b.relevanceScore - a.relevanceScore);

    return {
      ok: true,
      query: rawQuery,
      normalizedQuery,
      items: items.slice(0, MAX_RESULTS_RETURNED),
      filteredMissingLicenseCount,
    };
  } catch (err) {
    if (signal?.aborted) {
      return {
        ok: false,
        query: rawQuery,
        normalizedQuery,
        items: [],
        filteredMissingLicenseCount: 0,
        errorCode: 'NETWORK_ERROR',
        message: 'Đã hủy tìm kiếm ảnh.',
      };
    }
    if (wasTimedOut() || (err instanceof DOMException && err.name === 'AbortError')) {
      return {
        ok: false,
        query: rawQuery,
        normalizedQuery,
        items: [],
        filteredMissingLicenseCount: 0,
        errorCode: 'TIMEOUT',
        message: 'Tìm kiếm ảnh từ Wikimedia Commons bị quá thời gian chờ.',
      };
    }
    return {
      ok: false,
      query: rawQuery,
      normalizedQuery,
      items: [],
      filteredMissingLicenseCount: 0,
      errorCode: 'NETWORK_ERROR',
      message: 'Không thể kết nối tới Wikimedia Commons. Vui lòng kiểm tra kết nối mạng.',
    };
  } finally {
    cleanup();
  }
}

export async function downloadWikimediaImageBlob(
  candidate: WikimediaSearchCandidate,
  signal?: AbortSignal,
  options?: WikimediaRequestOptions
): Promise<{
  blob: Blob;
  mimeType: string;
  fileName: string;
  attribution: ImageAttributionMetadata;
}> {
  if (
    !candidate.licenseEligible ||
    !candidate.attribution.licenseName ||
    !candidate.attribution.licenseUrl ||
    !candidate.attribution.author ||
    !candidate.attribution.descriptionPageUrl ||
    !candidate.attribution.originalImageUrl
  ) {
    throw new Error(
      'Ảnh này không có đủ thông tin tác giả hoặc giấy phép sử dụng rõ ràng nên không thể tải về.'
    );
  }

  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    throw new Error('Thiết bị đang ngoại tuyến nên không thể tải ảnh về máy.');
  }

  const downloadTarget =
    validateSafeWikimediaUrl(candidate.downloadUrl) ||
    validateSafeWikimediaUrl(candidate.attribution.originalImageUrl);
  if (!downloadTarget) {
    throw new Error('Đường dẫn tải ảnh không hợp lệ.');
  }

  const fetchFn = options?.fetchImpl ?? ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, init));
  const { signal: reqSignal, wasTimedOut, cleanup } = createTimeoutSignal(
    options?.timeoutMs ?? DOWNLOAD_TIMEOUT_MS,
    signal
  );

  try {
    const res = await fetchFn(downloadTarget, {
      method: 'GET',
      mode: 'cors',
      credentials: 'omit',
      headers: { Accept: 'image/jpeg,image/png,image/webp,image/*' },
      signal: reqSignal,
    });

    if (res.status === 429) {
      throw new Error('Wikimedia tạm giới hạn tốc độ tải ảnh (HTTP 429). Vui lòng thử lại sau.');
    }
    if (!res.ok) {
      throw new Error(`Không thể tải tệp ảnh từ Wikimedia Commons (HTTP ${res.status}).`);
    }

    const declaredMime = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (declaredMime && (!declaredMime.startsWith('image/') || declaredMime.includes('svg'))) {
      throw new Error('Tệp phản hồi từ nguồn ảnh không phải định dạng ảnh bitmap hợp lệ.');
    }

    const buffer = await res.arrayBuffer();
    if (buffer.byteLength === 0) {
      throw new Error('Tệp ảnh tải về bị rỗng.');
    }
    if (buffer.byteLength > MAX_IMAGE_INPUT_BYTES) {
      throw new Error('Kích thước tệp ảnh gốc vượt quá giới hạn an toàn (25 MB).');
    }

    const bytes = new Uint8Array(buffer);
    const magic = isValidImageMagicBytes(bytes);
    if (!magic.valid) {
      throw new Error('Dữ liệu nhị phân tải về không phải tệp ảnh hợp lệ hoặc bị hỏng.');
    }

    const mimeType =
      declaredMime && ALLOWED_BITMAP_MIMES.has(declaredMime)
        ? declaredMime
        : magic.detectedMime || candidate.mimeType || 'image/jpeg';

    const blob = new Blob([bytes], { type: mimeType });
    const ext = mimeType.includes('png')
      ? 'png'
      : mimeType.includes('webp')
        ? 'webp'
        : 'jpg';
    const baseName = candidate.title
      .replace(/\.[^.]+$/, '')
      .replace(/[^\p{L}\p{N}._-]+/gu, '_')
      .slice(0, 70) || 'wikimedia_food';

    return {
      blob,
      mimeType,
      fileName: `${baseName}.${ext}`,
      attribution: candidate.attribution,
    };
  } catch (err) {
    if (signal?.aborted) {
      throw new Error('Đã hủy tải ảnh.');
    }
    if (wasTimedOut() || (err instanceof DOMException && err.name === 'AbortError')) {
      throw new Error('Tải ảnh từ Wikimedia Commons bị quá thời gian chờ.');
    }
    throw err instanceof Error ? err : new Error('Không thể tải ảnh từ Wikimedia Commons.');
  } finally {
    cleanup();
  }
}
