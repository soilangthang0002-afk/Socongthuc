import dns from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import zlib from 'node:zlib';

export const URL_SECURITY_LIMITS = {
  MAX_URL_LENGTH: 2048,
  MAX_REDIRECTS: 5,
  FETCH_TIMEOUT_MS: 12_000,
  MAX_HTML_BYTES: 2 * 1024 * 1024, // 2 MB
  MAX_IMAGE_BYTES: 6 * 1024 * 1024, // 6 MB
} as const;

export type UrlFetchErrorCode =
  | 'invalid_url'
  | 'unsupported_protocol'
  | 'ssrf_blocked'
  | 'website_inaccessible'
  | 'login_required'
  | 'captcha_or_blocked'
  | 'rate_limited'
  | 'page_not_found'
  | 'upstream_server_error'
  | 'unsupported_content_type'
  | 'page_too_large'
  | 'timeout'
  | 'too_many_redirects'
  | 'invalid_image'
  | 'image_too_large';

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
  '169.254.169.254',
]);

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let num = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (n < 0 || n > 255) return null;
    num = ((num << 8) | n) >>> 0;
  }
  return num;
}

function isBlockedIpv4(ip: string): boolean {
  const val = ipv4ToInt(ip);
  if (val === null) return true;

  const first = (val >>> 24) & 0xff;
  const second = (val >>> 16) & 0xff;
  const third = (val >>> 8) & 0xff;

  // 0.0.0.0/8 (This host on this network)
  if (first === 0) return true;
  // 10.0.0.0/8 (Private RFC1918)
  if (first === 10) return true;
  // 100.64.0.0/10 (Carrier-grade NAT RFC6598)
  if (first === 100 && second >= 64 && second <= 127) return true;
  // 127.0.0.0/8 (Loopback)
  if (first === 127) return true;
  // 169.254.0.0/16 (Link-local & Cloud Metadata 169.254.169.254)
  if (first === 169 && second === 254) return true;
  // 172.16.0.0/12 (Private RFC1918)
  if (first === 172 && second >= 16 && second <= 31) return true;
  // 192.0.0.0/24 & 192.0.2.0/24
  if (first === 192 && second === 0 && (third === 0 || third === 2)) return true;
  // 192.168.0.0/16 (Private RFC1918)
  if (first === 192 && second === 168) return true;
  // 198.18.0.0/15 (Benchmarking)
  if (first === 198 && (second === 18 || second === 19)) return true;
  // 198.51.100.0/24 & 203.0.113.0/24 (TEST-NET)
  if (first === 198 && second === 51 && third === 100) return true;
  if (first === 203 && second === 0 && third === 113) return true;
  // 224.0.0.0/4 (Multicast) & 240.0.0.0/4 (Reserved / Broadcast)
  if (first >= 224) return true;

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

export function isBlockedIpAddress(ip: string): boolean {
  const trimmed = ip.trim().replace(/^\[|\]$/g, '');
  const version = net.isIP(trimmed);
  if (version === 4) {
    return isBlockedIpv4(trimmed);
  }
  if (version === 6) {
    const words = normalizeIpv6ToWords(trimmed);
    if (!words) return true;

    // :: (unspecified) and ::1 (loopback)
    const isAllZeroPrefix = words.slice(0, 7).every((w) => w === 0);
    if (isAllZeroPrefix && (words[7] === 0 || words[7] === 1)) return true;

    // ::ffff:0:0/96 (IPv4-mapped IPv6) or ::/96 (IPv4-compatible)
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

    // fc00::/7 (Unique Local Address fc00:: - fdff::)
    if ((words[0] & 0xfe00) === 0xfc00) return true;

    // fe80::/10 (Link-Local)
    if ((words[0] & 0xffc0) === 0xfe80) return true;

    // fec0::/10 (Deprecated Site-Local)
    if ((words[0] & 0xffc0) === 0xfec0) return true;

    // ff00::/8 (Multicast)
    if ((words[0] & 0xff00) === 0xff00) return true;

    // 2001:db8::/32 (Documentation)
    if (words[0] === 0x2001 && words[1] === 0x0db8) return true;

    // 64:ff9b::/96 (NAT64 embedding IPv4)
    if (words[0] === 0x0064 && words[1] === 0xff9b && words.slice(2, 6).every((w) => w === 0)) {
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
    throw new UrlSecurityError('invalid_url', 'Đường dẫn URL không hợp lệ.');
  }

  const trimmed = rawInput.trim();
  if (!trimmed) {
    throw new UrlSecurityError('invalid_url', 'Vui lòng nhập đường dẫn URL công thức.');
  }

  if (trimmed.length > URL_SECURITY_LIMITS.MAX_URL_LENGTH) {
    throw new UrlSecurityError(
      'invalid_url',
      `Đường dẫn URL vượt quá giới hạn tối đa ${URL_SECURITY_LIMITS.MAX_URL_LENGTH} ký tự.`
    );
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new UrlSecurityError('invalid_url', 'Định dạng URL không hợp lệ.');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new UrlSecurityError(
      'unsupported_protocol',
      'Ứng dụng chỉ hỗ trợ đường dẫn HTTP hoặc HTTPS công khai.'
    );
  }

  if (parsed.username || parsed.password) {
    throw new UrlSecurityError(
      'invalid_url',
      'Không chấp nhận URL có chứa thông tin đăng nhập (username/password).'
    );
  }

  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!hostname) {
    throw new UrlSecurityError('invalid_url', 'URL không chứa tên miền hợp lệ.');
  }

  if (
    BLOCKED_HOSTNAMES.has(hostname) ||
    hostname.endsWith('.localhost') ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal') ||
    hostname.endsWith('.localdomain')
  ) {
    throw new UrlSecurityError(
      'ssrf_blocked',
      'Không được phép truy cập địa chỉ nội bộ hoặc cục bộ.',
      403
    );
  }

  if (net.isIP(hostname) !== 0 && isBlockedIpAddress(hostname)) {
    throw new UrlSecurityError(
      'ssrf_blocked',
      'Không được phép truy cập địa chỉ IP riêng tư, loopback hoặc metadata.',
      403
    );
  }

  // Normalize away fragments so source URLs remain clean
  parsed.hash = '';
  return parsed;
}

export type DnsResolverFn = (
  hostname: string
) => Promise<Array<{ address: string; family: number }>>;

const defaultDnsResolver: DnsResolverFn = async (hostname) => {
  const results = await dns.lookup(hostname, { all: true, verbatim: true });
  return results.map((r) => ({ address: r.address, family: r.family }));
};

export async function resolveAndVerifyPublicHost(
  hostname: string,
  resolver: DnsResolverFn = defaultDnsResolver
): Promise<{ address: string; family: number }> {
  const cleanedHost = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (net.isIP(cleanedHost) !== 0) {
    if (isBlockedIpAddress(cleanedHost)) {
      throw new UrlSecurityError(
        'ssrf_blocked',
        'Địa chỉ IP đích nằm trong dải mạng nội bộ hoặc bị chặn.',
        403
      );
    }
    return { address: cleanedHost, family: net.isIP(cleanedHost) };
  }

  let records: Array<{ address: string; family: number }>;
  try {
    records = await resolver(cleanedHost);
  } catch {
    throw new UrlSecurityError(
      'website_inaccessible',
      'Không thể phân giải tên miền trang web này. Vui lòng kiểm tra lại URL.',
      502
    );
  }

  if (!records || records.length === 0) {
    throw new UrlSecurityError(
      'website_inaccessible',
      'Tên miền trang web không trả về địa chỉ mạng hợp lệ.',
      502
    );
  }

  // Reject if ANY resolved address belongs to a blocked/private/metadata network
  for (const rec of records) {
    if (isBlockedIpAddress(rec.address)) {
      throw new UrlSecurityError(
        'ssrf_blocked',
        'Tên miền đích trỏ tới địa chỉ mạng nội bộ hoặc không được phép truy cập.',
        403
      );
    }
  }

  return records[0];
}

export interface SafeFetchOptions {
  accept: string;
  maxBytes: number;
  timeoutMs?: number;
  maxRedirects?: number;
  allowedContentTypePrefixes: string[];
  allowHtmlPrefixOnSizeLimit?: boolean;
  resolver?: DnsResolverFn;
  signal?: AbortSignal;
}

export interface SafeFetchResponse {
  finalUrl: string;
  statusCode: number;
  contentType: string;
  rawContentTypeHeader: string;
  body: Buffer;
  truncatedBySizeLimit: boolean;
  compressedBytes: number;
  decompressedBytes: number;
}

function createBoundedDecompressor(
  contentEncodingHeader: string | string[] | undefined
): { kind: 'identity' | 'gzip' | 'deflate' | 'br'; stream: zlib.Gunzip | zlib.Inflate | zlib.BrotliDecompress | null } {
  const rawEncoding = (
    Array.isArray(contentEncodingHeader)
      ? contentEncodingHeader[0]
      : contentEncodingHeader || ''
  )
    .split(',')[0]
    .trim()
    .toLowerCase();

  if (!rawEncoding || rawEncoding === 'identity') {
    return { kind: 'identity', stream: null };
  }
  if (rawEncoding === 'gzip' || rawEncoding === 'x-gzip') {
    return { kind: 'gzip', stream: zlib.createGunzip() };
  }
  if (rawEncoding === 'deflate') {
    return { kind: 'deflate', stream: zlib.createInflate() };
  }
  if (rawEncoding === 'br') {
    return { kind: 'br', stream: zlib.createBrotliDecompress() };
  }
  throw new UrlSecurityError(
    'website_inaccessible',
    `Định dạng nén "${rawEncoding}" từ trang web không được hỗ trợ.`,
    502
  );
}

function executePinnedSingleRequest(
  targetUrl: URL,
  verifiedIp: { address: string; family: number },
  options: SafeFetchOptions
): Promise<{
  statusCode: number;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
  truncatedBySizeLimit: boolean;
  compressedBytes: number;
  decompressedBytes: number;
}> {
  return new Promise((resolve, reject) => {
    const isHttps = targetUrl.protocol === 'https:';
    const transport = isHttps ? https : http;
    const timeoutMs = options.timeoutMs ?? URL_SECURITY_LIMITS.FETCH_TIMEOUT_MS;
    let settled = false;

    const finishResolve = (val: {
      statusCode: number;
      headers: http.IncomingHttpHeaders;
      body: Buffer;
      truncatedBySizeLimit: boolean;
      compressedBytes: number;
      decompressedBytes: number;
    }) => {
      if (settled) return;
      settled = true;
      resolve(val);
    };

    const finishReject = (err: unknown) => {
      if (settled) return;
      settled = true;
      reject(err);
    };

    const req = transport.request(
      {
        protocol: targetUrl.protocol,
        hostname: targetUrl.hostname,
        port: targetUrl.port || (isHttps ? 443 : 80),
        path: `${targetUrl.pathname}${targetUrl.search}`,
        method: 'GET',
        // Pin DNS resolution directly to the verified public IP so no TOCTOU DNS rebinding can happen.
        // Support both Node <=18 single-address lookup and Node 20/22 autoSelectFamily { all: true } lookup.
        lookup: (_hostname, opts, cb) => {
          if (opts && typeof opts === 'object' && 'all' in opts && opts.all) {
            (
              cb as unknown as (
                err: NodeJS.ErrnoException | null,
                addresses: Array<{ address: string; family: number }>
              ) => void
            )(null, [{ address: verifiedIp.address, family: verifiedIp.family }]);
            return;
          }
          cb(null, verifiedIp.address, verifiedIp.family);
        },
        headers: {
          'User-Agent': 'SoCongThucRecipeImporter/1.0 (+local-first-personal-cookbook)',
          Accept: options.accept,
          'Accept-Language': 'vi,cs;q=0.9,en;q=0.8',
          'Accept-Encoding': 'gzip, deflate, br, identity',
          Connection: 'close',
        },
        timeout: timeoutMs,
      },
      (res) => {
        const statusCode = res.statusCode ?? 0;
        const headers = res.headers;

        // If redirect, drain and return headers immediately so caller validates next hop
        if (statusCode >= 300 && statusCode < 400 && headers.location) {
          res.resume();
          finishResolve({
            statusCode,
            headers,
            body: Buffer.alloc(0),
            truncatedBySizeLimit: false,
            compressedBytes: 0,
            decompressedBytes: 0,
          });
          return;
        }

        // For non-2xx responses, drain small body or skip heavy payload so caller maps HTTP status cleanly
        if (statusCode < 200 || statusCode >= 300) {
          res.resume();
          finishResolve({
            statusCode,
            headers,
            body: Buffer.alloc(0),
            truncatedBySizeLimit: false,
            compressedBytes: 0,
            decompressedBytes: 0,
          });
          return;
        }

        // Early Content-Type validation before streaming/decompressing large payloads
        const rawContentType = String(headers['content-type'] || '')
          .split(';')[0]
          .trim()
          .toLowerCase();
        if (
          rawContentType &&
          !options.allowedContentTypePrefixes.some((prefix) => rawContentType.startsWith(prefix))
        ) {
          res.destroy();
          finishReject(
            new UrlSecurityError(
              'unsupported_content_type',
              `Định dạng nội dung "${rawContentType}" không được hỗ trợ để trích xuất.`,
              415
            )
          );
          return;
        }

        const allowHtmlPrefix = Boolean(options.allowHtmlPrefixOnSizeLimit);
        const contentLengthHeader = headers['content-length'];
        if (contentLengthHeader) {
          const declaredSize = Number.parseInt(String(contentLengthHeader), 10);
          // For images/binary, strictly reject oversized Content-Length up front.
          // For HTML pages, allow up to 3x transfer cap only if streaming stops at maxBytes; reject extreme >10MB upfront.
          const declaredHardCap = allowHtmlPrefix
            ? URL_SECURITY_LIMITS.MAX_HTML_BYTES * 5
            : options.maxBytes;
          if (Number.isFinite(declaredSize) && declaredSize > declaredHardCap) {
            res.destroy();
            finishReject(
              new UrlSecurityError(
                options.maxBytes === URL_SECURITY_LIMITS.MAX_IMAGE_BYTES
                  ? 'image_too_large'
                  : 'page_too_large',
                'Nội dung tải về vượt quá giới hạn dung lượng cho phép.',
                413
              )
            );
            return;
          }
        }

        let decompressorInfo: ReturnType<typeof createBoundedDecompressor>;
        try {
          decompressorInfo = createBoundedDecompressor(headers['content-encoding']);
        } catch (err) {
          res.destroy();
          finishReject(err);
          return;
        }

        const chunks: Buffer[] = [];
        let compressedBytes = 0;
        let decompressedBytes = 0;
        let truncatedBySizeLimit = false;
        let streamStopped = false;

        const rejectSizeLimit = (msg: string) => {
          streamStopped = true;
          res.destroy();
          decompressorInfo.stream?.destroy();
          finishReject(
            new UrlSecurityError(
              options.maxBytes === URL_SECURITY_LIMITS.MAX_IMAGE_BYTES
                ? 'image_too_large'
                : 'page_too_large',
              msg,
              413
            )
          );
        };

        const appendBoundedOutput = (outChunk: Buffer) => {
          if (settled || streamStopped) return;
          const remaining = options.maxBytes - decompressedBytes;
          if (outChunk.length > remaining) {
            if (allowHtmlPrefix) {
              if (remaining > 0) {
                chunks.push(outChunk.subarray(0, remaining));
                decompressedBytes += remaining;
              }
              truncatedBySizeLimit = true;
              streamStopped = true;
              res.destroy();
              decompressorInfo.stream?.destroy();
              finishResolve({
                statusCode,
                headers,
                body: Buffer.concat(chunks),
                truncatedBySizeLimit: true,
                compressedBytes,
                decompressedBytes,
              });
              return;
            }
            rejectSizeLimit(
              options.maxBytes === URL_SECURITY_LIMITS.MAX_IMAGE_BYTES
                ? 'Tệp ảnh vượt quá kích thước tối đa cho phép.'
                : 'Nội dung giải nén vượt quá giới hạn dung lượng cho phép.'
            );
            return;
          }
          chunks.push(outChunk);
          decompressedBytes += outChunk.length;
        };

        if (decompressorInfo.stream) {
          const zStream = decompressorInfo.stream;
          zStream.on('data', (outChunk: Buffer) => {
            appendBoundedOutput(outChunk);
          });
          zStream.on('end', () => {
            if (settled || streamStopped) return;
            finishResolve({
              statusCode,
              headers,
              body: Buffer.concat(chunks),
              truncatedBySizeLimit,
              compressedBytes,
              decompressedBytes,
            });
          });
          zStream.on('error', () => {
            if (settled || streamStopped) return;
            res.destroy();
            finishReject(
              new UrlSecurityError(
                'website_inaccessible',
                'Không thể giải nén dữ liệu phản hồi từ trang web (luồng nén bị lỗi hoặc không hợp lệ).',
                502
              )
            );
          });
        }

        res.on('data', (chunk: Buffer) => {
          if (settled || streamStopped) return;
          compressedBytes += chunk.length;
          if (compressedBytes > options.maxBytes) {
            if (allowHtmlPrefix && chunks.length > 0) {
              truncatedBySizeLimit = true;
              streamStopped = true;
              res.destroy();
              decompressorInfo.stream?.destroy();
              finishResolve({
                statusCode,
                headers,
                body: Buffer.concat(chunks),
                truncatedBySizeLimit: true,
                compressedBytes,
                decompressedBytes,
              });
              return;
            }
            rejectSizeLimit('Dữ liệu tải về vượt quá giới hạn dung lượng cho phép.');
            return;
          }

          if (decompressorInfo.stream) {
            decompressorInfo.stream.write(chunk);
          } else {
            appendBoundedOutput(chunk);
          }
        });

        res.on('end', () => {
          if (settled || streamStopped) return;
          if (decompressorInfo.stream) {
            decompressorInfo.stream.end();
          } else {
            finishResolve({
              statusCode,
              headers,
              body: Buffer.concat(chunks),
              truncatedBySizeLimit,
              compressedBytes,
              decompressedBytes,
            });
          }
        });

        res.on('error', () => {
          if (settled || streamStopped) return;
          decompressorInfo.stream?.destroy();
          finishReject(
            new UrlSecurityError(
              'website_inaccessible',
              'Kết nối tới trang web bị gián đoạn khi đang tải dữ liệu.',
              502
            )
          );
        });
      }
    );

    const onAbort = () => {
      req.destroy();
      finishReject(
        new UrlSecurityError('timeout', 'Yêu cầu tải trang đã bị hủy hoặc quá thời gian.', 504)
      );
    };

    if (options.signal) {
      if (options.signal.aborted) {
        onAbort();
        return;
      }
      options.signal.addEventListener('abort', onAbort, { once: true });
    }

    req.on('timeout', () => {
      req.destroy();
      finishReject(
        new UrlSecurityError(
          'timeout',
          'Trang web phản hồi quá chậm (quá thời gian chờ).',
          504
        )
      );
    });

    req.on('error', (err) => {
      if (err instanceof UrlSecurityError) {
        finishReject(err);
        return;
      }
      finishReject(
        new UrlSecurityError(
          'website_inaccessible',
          'Không thể kết nối tới trang web này.',
          502
        )
      );
    });

    req.on('close', () => {
      options.signal?.removeEventListener('abort', onAbort);
    });

    req.end();
  });
}

export async function safeFetchPublicResource(
  rawUrl: string,
  options: SafeFetchOptions
): Promise<SafeFetchResponse> {
  const maxRedirects = options.maxRedirects ?? URL_SECURITY_LIMITS.MAX_REDIRECTS;
  let currentUrl = validateAndNormalizePublicUrl(rawUrl);

  for (let hop = 0; hop <= maxRedirects; hop++) {
    const verifiedIp = await resolveAndVerifyPublicHost(
      currentUrl.hostname,
      options.resolver
    );
    const res = await executePinnedSingleRequest(currentUrl, verifiedIp, options);

    if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
      if (hop === maxRedirects) {
        throw new UrlSecurityError(
          'too_many_redirects',
          'Trang web chuyển hướng quá nhiều lần.',
          502
        );
      }
      const nextRaw = Array.isArray(res.headers.location)
        ? res.headers.location[0]
        : res.headers.location;
      let resolvedNext: URL;
      try {
        resolvedNext = new URL(nextRaw, currentUrl);
      } catch {
        throw new UrlSecurityError('invalid_url', 'Đường dẫn chuyển hướng không hợp lệ.', 502);
      }
      currentUrl = validateAndNormalizePublicUrl(resolvedNext.toString());
      continue;
    }

    if (res.statusCode === 401 || res.statusCode === 407) {
      throw new UrlSecurityError(
        'login_required',
        'Trang web yêu cầu đăng nhập nên không thể tự động lấy nội dung. Bạn hãy sao chép nội dung công thức và dùng mục Nhập từ văn bản.',
        403
      );
    }

    if (res.statusCode === 429) {
      throw new UrlSecurityError(
        'rate_limited',
        'Trang web đang giới hạn tần suất truy cập (HTTP 429). Vui lòng đợi một lát rồi thử lại hoặc dán nội dung vào mục Nhập từ văn bản.',
        429
      );
    }

    if (res.statusCode === 403 || res.statusCode === 451) {
      throw new UrlSecurityError(
        'captcha_or_blocked',
        `Trang web chặn truy cập tự động (HTTP ${res.statusCode}, anti-bot hoặc hạn chế khu vực). Bạn có thể sao chép nội dung công thức và dán vào mục Nhập từ văn bản.`,
        403
      );
    }

    if (res.statusCode === 404 || res.statusCode === 410) {
      throw new UrlSecurityError(
        'page_not_found',
        `Không tìm thấy trang công thức tại đường dẫn này (mã lỗi HTTP ${res.statusCode}). Vui lòng kiểm tra lại URL.`,
        404
      );
    }

    if (res.statusCode >= 500 && res.statusCode < 600) {
      throw new UrlSecurityError(
        'upstream_server_error',
        `Trang web đích đang gặp sự cố máy chủ (mã lỗi HTTP ${res.statusCode}). Vui lòng thử lại sau hoặc dùng mục Nhập từ văn bản.`,
        502
      );
    }

    if (res.statusCode < 200 || res.statusCode >= 300) {
      throw new UrlSecurityError(
        'website_inaccessible',
        `Không thể truy cập trang web (mã phản hồi HTTP ${res.statusCode}).`,
        502
      );
    }

    const rawContentTypeHeader = String(res.headers['content-type'] || '');
    const rawContentType = rawContentTypeHeader
      .split(';')[0]
      .trim()
      .toLowerCase();

    if (
      rawContentType &&
      !options.allowedContentTypePrefixes.some((prefix) => rawContentType.startsWith(prefix))
    ) {
      throw new UrlSecurityError(
        'unsupported_content_type',
        `Định dạng nội dung "${rawContentType}" không được hỗ trợ để trích xuất.`,
        415
      );
    }

    return {
      finalUrl: currentUrl.toString(),
      statusCode: res.statusCode,
      contentType: rawContentType,
      rawContentTypeHeader,
      body: res.body,
      truncatedBySizeLimit: res.truncatedBySizeLimit,
      compressedBytes: res.compressedBytes,
      decompressedBytes: res.decompressedBytes,
    };
  }

  throw new UrlSecurityError('too_many_redirects', 'Trang web chuyển hướng quá nhiều lần.', 502);
}
