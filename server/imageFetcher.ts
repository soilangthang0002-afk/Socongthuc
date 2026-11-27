import {
  type DnsResolverFn,
  safeFetchPublicResource,
  URL_SECURITY_LIMITS,
  UrlSecurityError,
} from './urlSecurity.ts';

const ALLOWED_IMAGE_MIME_PREFIXES = [
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'image/gif',
  'image/avif',
  'image/heic',
  'image/heif',
];

/**
 * Validates actual file magic bytes so spoofed extensions or Content-Type headers
 * (e.g., HTML/SVG/executables masquerading as JPEG) are always rejected.
 */
export function detectVerifiedImageMimeType(buf: Buffer): string | null {
  if (!buf || buf.length < 12) return null;

  // Reject SVG / XML / HTML explicitly even if wrapped
  const headText = buf.subarray(0, Math.min(buf.length, 256)).toString('utf8').trimStart().toLowerCase();
  if (
    headText.startsWith('<svg') ||
    headText.startsWith('<?xml') ||
    headText.startsWith('<!doctype') ||
    headText.startsWith('<html')
  ) {
    return null;
  }

  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'image/jpeg';
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return 'image/png';
  }

  // GIF: GIF87a or GIF89a
  const sig6 = buf.subarray(0, 6).toString('ascii');
  if (sig6 === 'GIF87a' || sig6 === 'GIF89a') {
    return 'image/gif';
  }

  // WebP: RIFF....WEBP
  if (
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp';
  }

  // ISO BMFF (AVIF / HEIC / HEIF): offset 4..8 == 'ftyp'
  if (buf.subarray(4, 8).toString('ascii') === 'ftyp') {
    const brand = buf.subarray(8, 12).toString('ascii').toLowerCase();
    if (brand === 'avif' || brand === 'avis') return 'image/avif';
    if (brand === 'heic' || brand === 'heix' || brand === 'hevc' || brand === 'hevx') {
      return 'image/heic';
    }
    if (brand === 'mif1' || brand === 'msf1' || brand === 'heif') {
      return 'image/heif';
    }
  }

  return null;
}

export async function fetchVerifiedPublicImage(
  imageUrl: string,
  options?: { resolver?: DnsResolverFn; signal?: AbortSignal }
): Promise<{
  finalUrl: string;
  mimeType: string;
  buffer: Buffer;
}> {
  const res = await safeFetchPublicResource(imageUrl, {
    accept: 'image/avif,image/webp,image/png,image/jpeg,image/gif,*/*;q=0.5',
    maxBytes: URL_SECURITY_LIMITS.MAX_IMAGE_BYTES,
    allowedContentTypePrefixes: ALLOWED_IMAGE_MIME_PREFIXES,
    resolver: options?.resolver,
    signal: options?.signal,
  });

  const verifiedMime = detectVerifiedImageMimeType(res.body);
  if (!verifiedMime) {
    throw new UrlSecurityError(
      'invalid_image',
      'Tệp tải về không phải định dạng ảnh hợp lệ (chỉ hỗ trợ JPG, PNG, WebP, GIF, AVIF, HEIC).',
      415
    );
  }

  return {
    finalUrl: res.finalUrl,
    mimeType: verifiedMime,
    buffer: res.body,
  };
}
