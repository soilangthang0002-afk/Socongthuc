export const URL_SECURITY_LIMITS = {
  MAX_REQUEST_BODY_BYTES: 16 * 1024, // 16 KB
  MAX_URL_LENGTH: 2048,
  MAX_REDIRECTS: 5,
  FETCH_TIMEOUT_MS: 12_000,
  ROBOTS_TIMEOUT_MS: 2_500,
  MAX_HTML_BYTES: 2 * 1024 * 1024, // 2 MB
  MAX_DECLARED_HTML_BYTES: 10 * 1024 * 1024, // 10 MB upfront rejection
} as const;

export const WORKER_USER_AGENT =
  'SoCongThucRecipeImporter/1.0 (+https://github.com/soilangthang0002-afk/LuuCongThuc)';

export type UrlFetchErrorCode =
  | 'invalid_url'
  | 'unsupported_protocol'
  | 'ssrf_blocked'
  | 'robots_disallowed'
  | 'website_inaccessible'
  | 'login_required'
  | 'captcha_or_blocked'
  | 'rate_limited'
  | 'page_not_found'
  | 'upstream_server_error'
  | 'unsupported_content_type'
  | 'page_too_large'
  | 'timeout'
  | 'too_many_redirects';

export class UrlSecurityError extends Error {
  readonly code: UrlFetchErrorCode;
  readonly httpStatus: number;

  constructor(code: UrlFetchErrorCode, message: string, httpStatus = 400) {
    super(message);
    this.name = 'UrlSecurityError';
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'ip6-localhost',
  'ip6-loopback',
  'metadata',
  'metadata.google.internal',
  'metadata.goog',
  'instance-data',
  '169.254.169.254',
]);

const BLOCKED_HOSTNAME_SUFFIXES = [
  '.localhost',
  '.local',
  '.internal',
  '.localdomain',
  '.arpa',
  '.home',
  '.lan',
  '.corp',
  '.intranet',
];

const ALLOWED_PORTS = new Set(['', '80', '443']);

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let num = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    if (part.length > 1 && part.startsWith('0')) return null;
    const n = Number(part);
    if (n < 0 || n > 255) return null;
    num = ((num << 8) | n) >>> 0;
  }
  return num;
}

export function isBlockedIpv4(ip: string): boolean {
  const val = ipv4ToInt(ip);
  if (val === null) return true;

  const first = (val >>> 24) & 0xff;
  const second = (val >>> 16) & 0xff;
  const third = (val >>> 8) & 0xff;

  if (first === 0) return true; // 0.0.0.0/8
  if (first === 10) return true; // 10.0.0.0/8
  if (first === 100 && second >= 64 && second <= 127) return true; // 100.64.0.0/10 CGNAT
  if (first === 127) return true; // 127.0.0.0/8 Loopback
  if (first === 169 && second === 254) return true; // 169.254.0.0/16 Link-local & Metadata
  if (first === 172 && second >= 16 && second <= 31) return true; // 172.16.0.0/12
  if (first === 192 && second === 0 && (third === 0 || third === 2)) return true; // 192.0.0.0/24, TEST-NET-1
  if (first === 192 && second === 168) return true; // 192.168.0.0/16
  if (first === 198 && (second === 18 || second === 19)) return true; // 198.18.0.0/15
  if (first === 198 && second === 51 && third === 100) return true; // TEST-NET-2
  if (first === 203 && second === 0 && third === 113) return true; // TEST-NET-3
  if (first >= 224) return true; // Multicast & reserved

  return false;
}

function normalizeIpv6ToWords(ip: string): number[] | null {
  const withoutZone = ip.split('%')[0].toLowerCase();
  const hasIpv4Tail = withoutZone.includes('.');
  let working = withoutZone;

  if (hasIpv4Tail) {
    const lastColon = working.lastIndexOf(':');
    if (lastColon === -1) return null;
    const v4Part = working.slice(lastColon + 1);
    const v4Int = ipv4ToInt(v4Part);
    if (v4Int === null) return null;
    const hi = ((v4Int >>> 16) & 0xffff).toString(16);
    const lo = (v4Int & 0xffff).toString(16);
    working = `${working.slice(0, lastColon)}:${hi}:${lo}`;
  }

  const doubleColonParts = working.split('::');
  if (doubleColonParts.length > 2) return null;

  const left = doubleColonParts[0] ? doubleColonParts[0].split(':').filter(Boolean) : [];
  const right =
    doubleColonParts.length === 2 && doubleColonParts[1]
      ? doubleColonParts[1].split(':').filter(Boolean)
      : [];

  const totalExplicit = left.length + right.length;
  if (doubleColonParts.length === 1 && totalExplicit !== 8) return null;
  if (doubleColonParts.length === 2 && totalExplicit > 7) return null;

  const zerosNeeded = doubleColonParts.length === 2 ? 8 - totalExplicit : 0;
  const fullParts = [...left, ...Array<string>(zerosNeeded).fill('0'), ...right];
  if (fullParts.length !== 8) return null;

  const words: number[] = [];
  for (const part of fullParts) {
    if (!/^[0-9a-f]{1,4}$/.test(part)) return null;
    words.push(Number.parseInt(part, 16));
  }
  return words;
}

function detectIpVersion(host: string): 4 | 6 | 0 {
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) {
    return ipv4ToInt(host) !== null ? 4 : 0;
  }
  if (host.includes(':')) {
    return normalizeIpv6ToWords(host) !== null ? 6 : 0;
  }
  return 0;
}

export function isBlockedIpAddress(ip: string): boolean {
  const trimmed = ip.trim().replace(/^\[|\]$/g, '');
  const version = detectIpVersion(trimmed);
  if (version === 4) {
    return isBlockedIpv4(trimmed);
  }
  if (version === 6) {
    const words = normalizeIpv6ToWords(trimmed);
    if (!words) return true;

    const isAllZeroPrefix = words.slice(0, 7).every((w) => w === 0);
    if (isAllZeroPrefix && (words[7] === 0 || words[7] === 1)) return true; // :: and ::1

    // ::ffff:0:0/96 (IPv4-mapped) and ::/96 (IPv4-compatible)
    if (
      words.slice(0, 5).every((w) => w === 0) &&
      (words[5] === 0xffff || words[5] === 0)
    ) {
      const mappedIpv4 = [
        (words[6] >>> 8) & 0xff,
        words[6] & 0xff,
        (words[7] >>> 8) & 0xff,
        words[7] & 0xff,
      ].join('.');
      return isBlockedIpv4(mappedIpv4);
    }

    if ((words[0] & 0xfe00) === 0xfc00) return true; // fc00::/7 ULA
    if ((words[0] & 0xffc0) === 0xfe80) return true; // fe80::/10 Link-local
    if ((words[0] & 0xffc0) === 0xfec0) return true; // fec0::/10 Site-local
    if ((words[0] & 0xff00) === 0xff00) return true; // ff00::/8 Multicast
    if (words[0] === 0x2001 && words[1] === 0x0db8) return true; // 2001:db8::/32 Documentation
    if (words[0] === 0x0100 && words[1] === 0x0000) return true; // 100::/64 Discard-only

    // 64:ff9b::/96 NAT64
    if (
      words[0] === 0x0064 &&
      words[1] === 0xff9b &&
      words.slice(2, 6).every((w) => w === 0)
    ) {
      const nat64V4 = [
        (words[6] >>> 8) & 0xff,
        words[6] & 0xff,
        (words[7] >>> 8) & 0xff,
        words[7] & 0xff,
      ].join('.');
      return isBlockedIpv4(nat64V4);
    }

    return false;
  }
  return true;
}

export function validateAndNormalizePublicUrl(rawInput: unknown): URL {
  if (typeof rawInput !== 'string') {
    throw new UrlSecurityError('invalid_url', 'Đường dẫn URL không hợp lệ.', 400);
  }

  const trimmed = rawInput.trim();
  if (!trimmed) {
    throw new UrlSecurityError('invalid_url', 'Vui lòng nhập đường dẫn URL công thức.', 400);
  }

  if (trimmed.length > URL_SECURITY_LIMITS.MAX_URL_LENGTH) {
    throw new UrlSecurityError(
      'invalid_url',
      `Đường dẫn URL vượt quá giới hạn tối đa ${URL_SECURITY_LIMITS.MAX_URL_LENGTH} ký tự.`,
      400
    );
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new UrlSecurityError('invalid_url', 'Định dạng URL không hợp lệ.', 400);
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new UrlSecurityError(
      'unsupported_protocol',
      'Ứng dụng chỉ hỗ trợ đường dẫn HTTP hoặc HTTPS công khai.',
      400
    );
  }

  if (parsed.username || parsed.password) {
    throw new UrlSecurityError(
      'invalid_url',
      'Không chấp nhận URL có chứa thông tin đăng nhập (username/password).',
      400
    );
  }

  if (!ALLOWED_PORTS.has(parsed.port)) {
    throw new UrlSecurityError(
      'ssrf_blocked',
      'Chỉ cho phép kết nối tới cổng HTTP (80) hoặc HTTPS (443) công khai.',
      403
    );
  }

  const rawHostname = parsed.hostname.toLowerCase();
  const hostname = rawHostname.replace(/^\[|\]$/g, '').replace(/\.+$/, '');
  if (!hostname) {
    throw new UrlSecurityError('invalid_url', 'URL không chứa tên miền hợp lệ.', 400);
  }

  if (
    BLOCKED_HOSTNAMES.has(hostname) ||
    BLOCKED_HOSTNAME_SUFFIXES.some((suffix) => hostname.endsWith(suffix))
  ) {
    throw new UrlSecurityError(
      'ssrf_blocked',
      'Không được phép truy cập địa chỉ nội bộ, cục bộ hoặc metadata.',
      403
    );
  }

  const isBracketedIpv6 = rawHostname.startsWith('[') && rawHostname.endsWith(']');
  const ipVer = detectIpVersion(hostname);
  if (isBracketedIpv6 || ipVer !== 0) {
    if (isBlockedIpAddress(hostname)) {
      throw new UrlSecurityError(
        'ssrf_blocked',
        'Không được phép truy cập địa chỉ IP riêng tư, loopback hoặc metadata.',
        403
      );
    }
  } else {
    // Reject single-label hostnames (e.g. http://redis/, http://internal-api/) and raw integer/hex IPs
    if (!hostname.includes('.') || /^(0x[0-9a-f]+|\d+|0[0-7]+)$/i.test(hostname)) {
      throw new UrlSecurityError(
        'ssrf_blocked',
        'Tên miền nội bộ hoặc địa chỉ IP không chuẩn bị chặn.',
        403
      );
    }
  }

  parsed.hash = '';
  return parsed;
}

export function isFacebookHostname(hostname: string): boolean {
  const clean = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  return (
    clean === 'facebook.com' ||
    clean.endsWith('.facebook.com') ||
    clean === 'fb.com' ||
    clean.endsWith('.fb.com') ||
    clean === 'fb.watch' ||
    clean.endsWith('.fb.watch')
  );
}

interface RobotsRule {
  allow: boolean;
  pattern: string;
}

function matchesRobotsPattern(pathAndQuery: string, pattern: string): boolean {
  if (!pattern) return false;
  const anchoredEnd = pattern.endsWith('$');
  const raw = anchoredEnd ? pattern.slice(0, -1) : pattern;
  const escaped = raw
    .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*');
  const re = new RegExp(`^${escaped}${anchoredEnd ? '$' : ''}`);
  return re.test(pathAndQuery);
}

export function isPathAllowedByRobotsTxt(
  robotsTxt: string,
  pathAndQuery: string,
  options?: { includeWildcard?: boolean }
): boolean {
  const includeWildcard = options?.includeWildcard ?? true;
  const lines = robotsTxt.split(/\r?\n/);

  const groups: Array<{ agents: string[]; rules: RobotsRule[] }> = [];
  let currentAgents: string[] = [];
  let currentRules: RobotsRule[] = [];
  let sawRuleInGroup = false;

  const flushGroup = () => {
    if (currentAgents.length > 0) {
      groups.push({ agents: currentAgents, rules: currentRules });
    }
    currentAgents = [];
    currentRules = [];
    sawRuleInGroup = false;
  };

  for (const rawLine of lines) {
    const commentIdx = rawLine.indexOf('#');
    const line = (commentIdx >= 0 ? rawLine.slice(0, commentIdx) : rawLine).trim();
    if (!line) continue;

    const colonIdx = line.indexOf(':');
    if (colonIdx === -1) continue;
    const directive = line.slice(0, colonIdx).trim().toLowerCase();
    const value = line.slice(colonIdx + 1).trim();

    if (directive === 'user-agent') {
      if (sawRuleInGroup) {
        flushGroup();
      }
      currentAgents.push(value.toLowerCase());
    } else if (directive === 'disallow' || directive === 'allow') {
      if (currentAgents.length === 0) continue;
      sawRuleInGroup = true;
      if (!value && directive === 'disallow') continue; // Empty Disallow means allow all
      currentRules.push({ allow: directive === 'allow', pattern: value });
    }
  }
  flushGroup();

  const specificGroups = groups.filter((g) =>
    g.agents.some((a) => a === 'socongthucrecipeimporter')
  );
  const targetGroups =
    specificGroups.length > 0
      ? specificGroups
      : includeWildcard
        ? groups.filter((g) => g.agents.includes('*'))
        : [];

  if (targetGroups.length === 0) return true;

  const matchingRules: RobotsRule[] = [];
  for (const group of targetGroups) {
    for (const rule of group.rules) {
      if (matchesRobotsPattern(pathAndQuery, rule.pattern)) {
        matchingRules.push(rule);
      }
    }
  }

  if (matchingRules.length === 0) return true;

  matchingRules.sort((a, b) => {
    const lenDiff = b.pattern.length - a.pattern.length;
    if (lenDiff !== 0) return lenDiff;
    return Number(b.allow) - Number(a.allow);
  });

  return matchingRules[0].allow;
}

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface SafeFetchHtmlOptions {
  fetchImpl?: FetchLike;
  signal?: AbortSignal;
  timeoutMs?: number;
  maxRedirects?: number;
  maxBytes?: number;
  checkRobots?: boolean;
}

export interface SafeFetchHtmlResult {
  finalUrl: string;
  statusCode: number;
  contentType: string;
  rawContentTypeHeader: string;
  html: string;
  truncatedBySizeLimit: boolean;
  byteLength: number;
}

export function decodeHtmlBytes(bytes: Uint8Array, contentTypeHeader = ''): string {
  const headerCharsetMatch = contentTypeHeader.match(/charset\s*=\s*["']?([a-z0-9\-_]+)["']?/i);
  let charset = headerCharsetMatch?.[1]?.trim().toLowerCase() || '';

  if (!charset) {
    const sampleLen = Math.min(bytes.length, 4096);
    let headAscii = '';
    for (let i = 0; i < sampleLen; i++) {
      headAscii += String.fromCharCode(bytes[i]);
    }
    const metaCharsetMatch =
      headAscii.match(/<meta\b[^>]*charset\s*=\s*["']?\s*([a-z0-9\-_]+)/i) ||
      headAscii.match(/<meta\b[^>]*content\s*=\s*["'][^"']*charset\s*=\s*([a-z0-9\-_]+)/i);
    charset = metaCharsetMatch?.[1]?.trim().toLowerCase() || '';
  }

  if (charset && charset !== 'utf-8' && charset !== 'utf8') {
    try {
      return new TextDecoder(charset).decode(bytes);
    } catch {
      // Fall back to UTF-8 if charset label is unsupported
    }
  }

  return new TextDecoder('utf-8').decode(bytes);
}

async function readBoundedResponseBytes(
  res: Response,
  maxBytes: number
): Promise<{ bytes: Uint8Array; truncated: boolean }> {
  if (!res.body) {
    const buf = new Uint8Array(await res.arrayBuffer());
    if (buf.byteLength > maxBytes) {
      return { bytes: buf.subarray(0, maxBytes), truncated: true };
    }
    return { bytes: buf, truncated: false };
  }

  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  let truncated = false;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;

      const remaining = maxBytes - totalBytes;
      if (value.byteLength > remaining) {
        if (remaining > 0) {
          chunks.push(value.subarray(0, remaining));
          totalBytes += remaining;
        }
        truncated = true;
        await reader.cancel().catch(() => {});
        break;
      }

      chunks.push(value);
      totalBytes += value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }

  const combined = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return { bytes: combined, truncated };
}

function isLoginRedirectUrl(url: URL): boolean {
  const path = url.pathname.toLowerCase();
  return (
    path === '/login' ||
    path.startsWith('/login/') ||
    path.startsWith('/login.php') ||
    path.startsWith('/signin') ||
    path.startsWith('/auth/login') ||
    path.startsWith('/checkpoint') ||
    path.startsWith('/recover') ||
    path.startsWith('/accounts/login')
  );
}

async function verifyRobotsAllowed(
  targetUrl: URL,
  fetchImpl: FetchLike,
  signal?: AbortSignal
): Promise<void> {
  const robotsUrl = `${targetUrl.origin}/robots.txt`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), URL_SECURITY_LIMITS.ROBOTS_TIMEOUT_MS);
  const onAbort = () => controller.abort();
  signal?.addEventListener('abort', onAbort, { once: true });

  try {
    const res = await fetchImpl(robotsUrl, {
      method: 'GET',
      redirect: 'manual',
      signal: controller.signal,
      headers: {
        'User-Agent': WORKER_USER_AGENT,
        Accept: 'text/plain',
      },
    });

    if (res.status !== 200) {
      await res.body?.cancel().catch(() => {});
      return;
    }

    const ct = (res.headers.get('content-type') || '').toLowerCase();
    if (ct && !ct.includes('text/plain')) {
      await res.body?.cancel().catch(() => {});
      return;
    }

    const { bytes } = await readBoundedResponseBytes(res, 128 * 1024);
    const robotsText = new TextDecoder('utf-8').decode(bytes);
    const pathAndQuery = `${targetUrl.pathname}${targetUrl.search}`;
    const isFb = isFacebookHostname(targetUrl.hostname);

    const allowed = isPathAllowedByRobotsTxt(robotsText, pathAndQuery, {
      includeWildcard: !isFb,
    });

    if (!allowed) {
      throw new UrlSecurityError(
        'robots_disallowed',
        'Trang web từ chối truy cập tự động đối với đường dẫn này theo quy tắc robots.txt. Vui lòng sao chép công thức và dùng mục Nhập từ văn bản.',
        403
      );
    }
  } catch (err) {
    if (err instanceof UrlSecurityError) throw err;
    // If robots.txt cannot be reached or times out, proceed safely (page-level 401/403/CAPTCHA checks still apply)
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

export async function safeFetchPublicHtml(
  rawUrl: string,
  options?: SafeFetchHtmlOptions
): Promise<SafeFetchHtmlResult> {
  const fetchImpl: FetchLike = options?.fetchImpl ?? ((input, init) => fetch(input, init));
  const maxRedirects = options?.maxRedirects ?? URL_SECURITY_LIMITS.MAX_REDIRECTS;
  const maxBytes = options?.maxBytes ?? URL_SECURITY_LIMITS.MAX_HTML_BYTES;
  const timeoutMs = options?.timeoutMs ?? URL_SECURITY_LIMITS.FETCH_TIMEOUT_MS;
  const shouldCheckRobots = options?.checkRobots ?? true;

  let currentUrl = validateAndNormalizePublicUrl(rawUrl);

  const masterController = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    masterController.abort();
  }, timeoutMs);
  const onExternalAbort = () => masterController.abort();
  if (options?.signal) {
    if (options.signal.aborted) masterController.abort();
    else options.signal.addEventListener('abort', onExternalAbort, { once: true });
  }

  try {
    if (shouldCheckRobots) {
      await verifyRobotsAllowed(currentUrl, fetchImpl, masterController.signal);
    }

    for (let hop = 0; hop <= maxRedirects; hop++) {
      let res: Response;
      try {
        res = await fetchImpl(currentUrl.toString(), {
          method: 'GET',
          redirect: 'manual',
          signal: masterController.signal,
          headers: {
            'User-Agent': WORKER_USER_AGENT,
            Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.1',
            'Accept-Language': 'vi,cs;q=0.9,en;q=0.8',
          },
        });
      } catch (err) {
        if (timedOut || masterController.signal.aborted) {
          throw new UrlSecurityError(
            'timeout',
            'Trang web phản hồi quá chậm hoặc yêu cầu đã bị hủy (quá thời gian chờ).',
            504
          );
        }
        throw new UrlSecurityError(
          'website_inaccessible',
          err instanceof Error && err.message
            ? 'Không thể kết nối tới trang web này.'
            : 'Không thể tải trang web từ đường dẫn đã nhập.',
          502
        );
      }

      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get('location');
        await res.body?.cancel().catch(() => {});
        if (!location) {
          throw new UrlSecurityError(
            'website_inaccessible',
            'Trang web trả về chuyển hướng không hợp lệ.',
            502
          );
        }
        if (hop === maxRedirects) {
          throw new UrlSecurityError(
            'too_many_redirects',
            'Trang web chuyển hướng quá nhiều lần.',
            502
          );
        }
        let nextResolved: URL;
        try {
          nextResolved = new URL(location, currentUrl);
        } catch {
          throw new UrlSecurityError('invalid_url', 'Đường dẫn chuyển hướng không hợp lệ.', 502);
        }

        const validatedNext = validateAndNormalizePublicUrl(nextResolved.toString());
        if (isLoginRedirectUrl(validatedNext)) {
          throw new UrlSecurityError(
            'login_required',
            'Trang web chuyển hướng sang trang đăng nhập. Ứng dụng không vượt qua rào cản đăng nhập; hãy sao chép công thức và dùng mục Nhập từ văn bản.',
            403
          );
        }
        currentUrl = validatedNext;
        continue;
      }

      if (res.status === 401 || res.status === 407) {
        await res.body?.cancel().catch(() => {});
        throw new UrlSecurityError(
          'login_required',
          'Trang web yêu cầu đăng nhập nên không thể tự động lấy nội dung. Hãy sao chép công thức và dùng mục Nhập từ văn bản.',
          403
        );
      }

      if (res.status === 429) {
        await res.body?.cancel().catch(() => {});
        throw new UrlSecurityError(
          'rate_limited',
          'Trang web đang giới hạn tần suất truy cập (HTTP 429). Vui lòng thử lại sau hoặc dùng mục Nhập từ văn bản.',
          429
        );
      }

      if (res.status === 403 || res.status === 451) {
        await res.body?.cancel().catch(() => {});
        throw new UrlSecurityError(
          'captcha_or_blocked',
          `Trang web chặn truy cập tự động (HTTP ${res.status}, anti-bot hoặc hạn chế khu vực). Vui lòng sao chép nội dung công thức và dán vào mục Nhập từ văn bản.`,
          403
        );
      }

      if (res.status === 404 || res.status === 410) {
        await res.body?.cancel().catch(() => {});
        throw new UrlSecurityError(
          'page_not_found',
          `Không tìm thấy trang công thức tại đường dẫn này (HTTP ${res.status}).`,
          404
        );
      }

      if (res.status >= 500 && res.status < 600) {
        await res.body?.cancel().catch(() => {});
        throw new UrlSecurityError(
          'upstream_server_error',
          `Trang web đích đang gặp sự cố máy chủ (HTTP ${res.status}).`,
          502
        );
      }

      if (res.status < 200 || res.status >= 300) {
        await res.body?.cancel().catch(() => {});
        throw new UrlSecurityError(
          'website_inaccessible',
          `Không thể truy cập trang web (HTTP ${res.status}).`,
          502
        );
      }

      const rawContentTypeHeader = res.headers.get('content-type') || '';
      const contentType = rawContentTypeHeader.split(';')[0].trim().toLowerCase();
      if (
        !contentType ||
        (!contentType.startsWith('text/html') &&
          !contentType.startsWith('application/xhtml+xml'))
      ) {
        await res.body?.cancel().catch(() => {});
        throw new UrlSecurityError(
          'unsupported_content_type',
          `Định dạng nội dung "${contentType || 'không xác định'}" không phải HTML/XHTML nên không thể trích xuất công thức.`,
          415
        );
      }

      const contentLengthHeader = res.headers.get('content-length');
      if (contentLengthHeader) {
        const declaredSize = Number.parseInt(contentLengthHeader, 10);
        if (
          Number.isFinite(declaredSize) &&
          declaredSize > URL_SECURITY_LIMITS.MAX_DECLARED_HTML_BYTES
        ) {
          await res.body?.cancel().catch(() => {});
          throw new UrlSecurityError(
            'page_too_large',
            'Trang web vượt quá giới hạn dung lượng an toàn cho phép.',
            413
          );
        }
      }

      const { bytes, truncated } = await readBoundedResponseBytes(res, maxBytes);
      const html = decodeHtmlBytes(bytes, rawContentTypeHeader);

      return {
        finalUrl: currentUrl.toString(),
        statusCode: res.status,
        contentType,
        rawContentTypeHeader,
        html,
        truncatedBySizeLimit: truncated,
        byteLength: bytes.byteLength,
      };
    }

    throw new UrlSecurityError(
      'too_many_redirects',
      'Trang web chuyển hướng quá nhiều lần.',
      502
    );
  } finally {
    clearTimeout(timer);
    options?.signal?.removeEventListener('abort', onExternalAbort);
  }
}
