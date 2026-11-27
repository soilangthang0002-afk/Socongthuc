import https from 'node:https';
import { decodeHtmlEntities } from './htmlExtractor.ts';
import { resolveAndVerifyPublicHost, URL_SECURITY_LIMITS } from './urlSecurity.ts';

export type FacebookUrlKind = 'share_link' | 'permalink' | 'posts' | 'mobile' | 'other_fb';

export interface FacebookExtractionDiagnostics {
  isFacebook: true;
  urlKind: FacebookUrlKind;
  method:
    | 'embedded_story_json'
    | 'mobile_or_post_dom'
    | 'og_meta'
    | 'meta_oembed'
    | 'none';
  oembedAttempted: boolean;
  oembedSucceeded: boolean;
  oembedReason: string;
  extractedTextLength: number;
}

export interface FacebookPostExtractionResult {
  postText: string;
  title: string;
  author: string;
  canonicalPostUrl: string;
  candidateImages: string[];
  accessRestricted: boolean;
  restrictionCode: 'login_required' | 'captcha_or_blocked' | null;
  restrictionReason: string | null;
  diagnostics: FacebookExtractionDiagnostics;
}

export const FACEBOOK_ACCESS_RESTRICTED_MESSAGE =
  'Không thể tự động truy cập nội dung bài viết Facebook này (bài viết có thể yêu cầu đăng nhập, giới hạn quyền riêng tư, CAPTCHA hoặc bị Facebook hạn chế truy cập tự động). Vui lòng mở Facebook, sao chép nội dung chính của bài viết và dán vào mục Nhập từ văn bản.';

export function isFacebookUrl(rawUrl: string): boolean {
  try {
    const hostname = new URL(rawUrl).hostname.toLowerCase().replace(/^\[|\]$/g, '');
    return (
      hostname === 'facebook.com' ||
      hostname.endsWith('.facebook.com') ||
      hostname === 'fb.com' ||
      hostname.endsWith('.fb.com') ||
      hostname === 'fb.watch' ||
      hostname.endsWith('.fb.watch')
    );
  } catch {
    return false;
  }
}

export function classifyFacebookUrl(rawUrl: string): FacebookUrlKind {
  try {
    const u = new URL(rawUrl);
    const host = u.hostname.toLowerCase();
    const path = u.pathname.toLowerCase();
    if (path.startsWith('/share/')) return 'share_link';
    if (path.includes('/permalink.php') || path.includes('/permalink/')) return 'permalink';
    if (path.includes('/posts/') || path.includes('/story.php')) return 'posts';
    if (host.startsWith('m.') || host.startsWith('mbasic.') || host.startsWith('touch.')) {
      return 'mobile';
    }
    return 'other_fb';
  } catch {
    return 'other_fb';
  }
}

function isFacebookBoilerplateText(text: string): boolean {
  const lower = text.trim().toLowerCase();
  if (!lower) return true;
  return (
    lower === 'facebook' ||
    lower === 'log in or sign up to view' ||
    lower.includes('log into facebook to start sharing') ||
    lower.includes('log in or sign up to view') ||
    lower.includes('see posts, photos and more on facebook') ||
    lower.includes('xem bài viết, ảnh và nội dung khác trên facebook') ||
    lower.includes('đăng nhập facebook để bắt đầu chia sẻ') ||
    lower.includes('bạn phải đăng nhập để tiếp tục') ||
    lower.includes('you must log in to continue') ||
    lower.includes('this content isn\'t available right now') ||
    lower.includes('nội dung này hiện không khả dụng') ||
    lower.includes('page isn\'t available') ||
    lower.includes('trang này hiện không khả dụng')
  );
}

function getMetaTagContent(html: string, key: string): string {
  const regex = new RegExp(
    `<meta\\b[^>]*(?:property|name)\\s*=\\s*["']${key}["'][^>]*content\\s*=\\s*["']([^"']*)["'][^>]*>|<meta\\b[^>]*content\\s*=\\s*["']([^"']*)["'][^>]*(?:property|name)\\s*=\\s*["']${key}["'][^>]*>`,
    'i'
  );
  const m = html.match(regex);
  return decodeHtmlEntities(m?.[1] || m?.[2] || '').trim();
}

function stripTagsPreservingNewlines(fragment: string): string {
  const withBreaks = fragment
    .replace(/<\/(p|div|li|br|h[1-6])>/gi, '\n')
    .replace(/<br\b(?:[^>"']|"[^"]*"|'[^']*')*\/?>/gi, '\n')
    .replace(/<(?:[^>"']|"[^"]*"|'[^']*')*>/g, ' ');
  return decodeHtmlEntities(withBreaks)
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .join('\n')
    .trim();
}

function isLikelyUiOrReactionImage(url: string): boolean {
  const lower = url.toLowerCase();
  if (!lower.startsWith('http://') && !lower.startsWith('https://')) {
    return true;
  }
  return (
    lower.includes('.kf') ||
    lower.includes('rsrc.php') ||
    lower.includes('emoji.php') ||
    lower.includes('/emoji') ||
    lower.includes('static.xx.fbcdn.net') ||
    lower.includes('s40x40') ||
    lower.includes('s50x50') ||
    lower.includes('p50x50')
  );
}

function collectAttachmentImagesFromStory(story: Record<string, unknown>): string[] {
  const urls: string[] = [];
  const attachments = Array.isArray(story.attachments) ? story.attachments : [];

  const visitMedia = (node: unknown, depth = 0) => {
    if (!node || depth > 6) return;
    if (Array.isArray(node)) {
      for (const item of node) visitMedia(item, depth + 1);
      return;
    }
    if (typeof node === 'object') {
      const obj = node as Record<string, unknown>;
      for (const field of ['photo_image', 'image', 'large_share_image', 'thumbnailImage']) {
        const sub = obj[field];
        if (sub && typeof sub === 'object' && typeof (sub as Record<string, unknown>).uri === 'string') {
          const uri = String((sub as Record<string, unknown>).uri).trim();
          if (!isLikelyUiOrReactionImage(uri)) urls.push(uri);
        }
      }
      if (typeof obj.uri === 'string' && !isLikelyUiOrReactionImage(obj.uri)) {
        // Only take media URIs from media-looking nodes (have width/height or photo_image parent)
        if (typeof obj.width === 'number' && obj.width >= 200) {
          urls.push(obj.uri);
        }
      }
      for (const key of ['media', 'styles', 'attachment', 'all_subattachments', 'nodes', 'subattachments']) {
        if (obj[key]) visitMedia(obj[key], depth + 1);
      }
    }
  };

  visitMedia(attachments);
  return Array.from(new Set(urls));
}

interface ParsedStoryCandidate {
  postText: string;
  author: string;
  postId: string;
  wwwUrl: string;
  images: string[];
  score: number;
}

const SKIP_JSON_KEYS = new Set([
  'feedback',
  'comment_list_renderer',
  'comments',
  'replies',
  'associated_group_comments',
  'suggested_posts',
  'related_posts',
  'sponsored_data',
  'trackingdata',
  'encrypted_tracking',
  'extensions',
]);

function extractTargetPostIdFromUrl(url: string): string | null {
  const m =
    url.match(/\/permalink\/(\d{6,})/) ||
    url.match(/\/posts\/(?:[^/]+\/)?(\d{6,})/) ||
    url.match(/[?&]story_fbid=(\d{6,})/);
  return m?.[1] || null;
}

function extractStoryCandidatesFromRelayJson(
  html: string,
  finalUrl: string
): ParsedStoryCandidate[] {
  const targetPostId = extractTargetPostIdFromUrl(finalUrl);
  const candidates: ParsedStoryCandidate[] = [];
  const seenText = new Set<string>();

  const scriptRe = /<script\b[^>]*type\s*=\s*["']application\/json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let m: RegExpExecArray | null;

  while ((m = scriptRe.exec(html)) !== null) {
    const raw = m[1].trim();
    if (!raw || raw.length < 100) continue;
    // Fast skip scripts that clearly have no story message payload
    if (!raw.includes('"message"') && !raw.includes('"comet_sections"') && !raw.includes('"story"')) {
      continue;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      continue;
    }

    const walk = (node: unknown, depth: number, inCometContent: boolean) => {
      if (!node || depth > 24) return;
      if (Array.isArray(node)) {
        for (const item of node) walk(item, depth + 1, inCometContent);
        return;
      }
      if (typeof node !== 'object') return;

      const obj = node as Record<string, unknown>;

      // If this node looks like a Story object with a message.text
      const messageObj =
        obj.message && typeof obj.message === 'object'
          ? (obj.message as Record<string, unknown>)
          : null;
      const mainMsg =
        messageObj && typeof messageObj.text === 'string' ? messageObj.text.trim() : '';

      const attachedStory =
        obj.attached_story && typeof obj.attached_story === 'object'
          ? (obj.attached_story as Record<string, unknown>)
          : null;
      const attachedMsgObj =
        attachedStory?.message && typeof attachedStory.message === 'object'
          ? (attachedStory.message as Record<string, unknown>)
          : null;
      const attachedMsg =
        attachedMsgObj && typeof attachedMsgObj.text === 'string'
          ? attachedMsgObj.text.trim()
          : '';

      if (mainMsg || attachedMsg) {
        const combinedText = [mainMsg, attachedMsg].filter(Boolean).join('\n\n').trim();
        if (combinedText && !isFacebookBoilerplateText(combinedText) && !seenText.has(combinedText)) {
          seenText.add(combinedText);
          const postId = typeof obj.post_id === 'string' ? obj.post_id : '';
          const wwwUrl = typeof obj.wwwURL === 'string' ? obj.wwwURL : '';
          const actors = Array.isArray(obj.actors) ? obj.actors : [];
          const firstActor =
            actors[0] && typeof actors[0] === 'object'
              ? (actors[0] as Record<string, unknown>)
              : null;
          const author = firstActor && typeof firstActor.name === 'string' ? firstActor.name.trim() : '';

          let score = Math.min(combinedText.length, 4000);
          if (inCometContent) score += 2000;
          if (targetPostId && (postId === targetPostId || wwwUrl.includes(targetPostId))) {
            score += 5000;
          }
          if (obj.comet_sections || obj.actors || obj.attachments) {
            score += 500;
          }

          candidates.push({
            postText: combinedText,
            author,
            postId,
            wwwUrl,
            images: collectAttachmentImagesFromStory(obj),
            score,
          });
        }
      }

      for (const [k, v] of Object.entries(obj)) {
        if (!v || typeof v !== 'object') continue;
        if (SKIP_JSON_KEYS.has(k)) continue;
        const nextInContent =
          inCometContent || k === 'content' || k === 'story' || k === 'creation_story';
        walk(v, depth + 1, nextInContent);
      }
    };

    walk(parsed, 0, false);
  }

  candidates.sort((a, b) => b.score - a.score);
  return candidates;
}

function extractBalancedDivTextByAttr(html: string, attrPattern: RegExp): string {
  const openRe = /<div\b([^>]*)>/gi;
  let m: RegExpExecArray | null;
  while ((m = openRe.exec(html)) !== null) {
    if (!attrPattern.test(m[1])) continue;
    const tagScanRe = /<(\/?)div\b[^>]*>/gi;
    tagScanRe.lastIndex = m.index;
    let depth = 0;
    let endIdx = -1;
    let tm: RegExpExecArray | null;
    while ((tm = tagScanRe.exec(html)) !== null) {
      if (tm[1] === '/') {
        depth -= 1;
        if (depth <= 0) {
          endIdx = tm.index + tm[0].length;
          break;
        }
      } else {
        depth += 1;
      }
    }
    if (endIdx > m.index) {
      const inner = html.slice(m.index + m[0].length, endIdx - 6);
      const text = stripTagsPreservingNewlines(inner);
      if (text && !isFacebookBoilerplateText(text) && text.length >= 40) {
        return text;
      }
    }
  }
  return '';
}

function hasExplicitFacebookRestriction(html: string, finalUrl: string): {
  restricted: boolean;
  code: 'login_required' | 'captcha_or_blocked' | null;
} {
  let pathname = '';
  try {
    pathname = new URL(finalUrl).pathname.toLowerCase();
  } catch {
    // ignore
  }

  if (
    pathname.startsWith('/login') ||
    pathname.startsWith('/checkpoint') ||
    pathname.startsWith('/recover') ||
    pathname.startsWith('/cookie/')
  ) {
    return { restricted: true, code: 'login_required' };
  }

  const lower = html.toLowerCase();
  if (
    lower.includes('cf-turnstile') ||
    lower.includes('verify you are human') ||
    lower.includes('g-recaptcha') ||
    lower.includes('h-captcha')
  ) {
    return { restricted: true, code: 'captcha_or_blocked' };
  }

  const hasLoginForm =
    /<input[^>]+type\s*=\s*["']password["']/i.test(html) &&
    (lower.includes('you must log in') ||
      lower.includes('bạn phải đăng nhập') ||
      lower.includes('log in or sign up') ||
      lower.includes('đăng nhập hoặc đăng ký') ||
      lower.includes('log into facebook'));

  if (hasLoginForm) {
    return { restricted: true, code: 'login_required' };
  }

  if (
    lower.includes('this content isn\'t available right now') ||
    lower.includes('nội dung này hiện không khả dụng') ||
    lower.includes('this page isn\'t available')
  ) {
    return { restricted: true, code: 'captcha_or_blocked' };
  }

  return { restricted: false, code: null };
}

export function getMetaOembedAccessToken(): string | null {
  const directToken = process.env.META_OEMBED_ACCESS_TOKEN?.trim();
  if (directToken && directToken !== 'MY_META_OEMBED_ACCESS_TOKEN') {
    return directToken;
  }
  const appId = process.env.META_APP_ID?.trim();
  const appSecret = process.env.META_APP_SECRET?.trim();
  if (appId && appSecret) {
    return `${appId}|${appSecret}`;
  }
  return null;
}

export interface MetaOembedFetchResult {
  attempted: boolean;
  succeeded: boolean;
  reason: string;
  postText: string;
  author: string;
}

export type OembedHttpFetcherFn = (
  endpointUrl: string,
  bearerToken: string,
  signal?: AbortSignal
) => Promise<{ status: number; json: unknown }>;

const defaultOembedFetcher: OembedHttpFetcherFn = async (endpointUrl, bearerToken, signal) => {
  const parsed = new URL(endpointUrl);
  if (parsed.hostname !== 'graph.facebook.com' || parsed.protocol !== 'https:') {
    throw new Error('Invalid Meta oEmbed host');
  }
  const verifiedIp = await resolveAndVerifyPublicHost(parsed.hostname);

  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        protocol: 'https:',
        hostname: parsed.hostname,
        port: 443,
        path: `${parsed.pathname}${parsed.search}`,
        method: 'GET',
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
          Authorization: `Bearer ${bearerToken}`,
          Accept: 'application/json',
          'User-Agent': 'SoCongThucRecipeImporter/1.0',
          Connection: 'close',
        },
        timeout: URL_SECURITY_LIMITS.FETCH_TIMEOUT_MS,
      },
      (res) => {
        const chunks: Buffer[] = [];
        let total = 0;
        res.on('data', (c: Buffer) => {
          total += c.length;
          if (total <= 512 * 1024) chunks.push(c);
        });
        res.on('end', () => {
          const raw = Buffer.concat(chunks).toString('utf8');
          let json: unknown = null;
          try {
            json = JSON.parse(raw);
          } catch {
            json = null;
          }
          resolve({ status: res.statusCode ?? 0, json });
        });
        res.on('error', reject);
      }
    );

    const onAbort = () => {
      req.destroy();
      reject(new Error('oEmbed aborted'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    req.on('timeout', () => {
      req.destroy();
      reject(new Error('oEmbed timeout'));
    });
    req.on('error', reject);
    req.on('close', () => signal?.removeEventListener('abort', onAbort));
    req.end();
  });
};

export function extractTextFromOembedHtml(oembedHtml: string): string {
  if (!oembedHtml) return '';
  // Meta oEmbed returns <blockquote class="fb-xfbml-parse-ignore">...<p>POST TEXT</p>...</blockquote>
  const paragraphs: string[] = [];
  const pRe = /<p\b[^>]*>([\s\S]*?)<\/p>/gi;
  let m: RegExpExecArray | null;
  while ((m = pRe.exec(oembedHtml)) !== null) {
    const txt = stripTagsPreservingNewlines(m[1]);
    if (txt && !isFacebookBoilerplateText(txt)) {
      paragraphs.push(txt);
    }
  }
  if (paragraphs.length > 0) {
    return paragraphs.join('\n\n').trim();
  }
  return stripTagsPreservingNewlines(oembedHtml);
}

export async function tryMetaOembedPost(
  postUrl: string,
  options?: {
    signal?: AbortSignal;
    token?: string | null;
    fetcher?: OembedHttpFetcherFn;
  }
): Promise<MetaOembedFetchResult> {
  const token = options?.token !== undefined ? options.token : getMetaOembedAccessToken();
  if (!token) {
    return {
      attempted: false,
      succeeded: false,
      reason: 'meta_token_not_configured',
      postText: '',
      author: '',
    };
  }

  const endpoint = `https://graph.facebook.com/v21.0/oembed_post?url=${encodeURIComponent(postUrl)}&omitscript=true`;
  const fetcher = options?.fetcher || defaultOembedFetcher;

  try {
    const { status, json } = await fetcher(endpoint, token, options?.signal);
    if (status !== 200 || !json || typeof json !== 'object') {
      return {
        attempted: true,
        succeeded: false,
        reason: `oembed_http_${status}`,
        postText: '',
        author: '',
      };
    }

    const record = json as Record<string, unknown>;
    const embedHtml = typeof record.html === 'string' ? record.html : '';
    const author = typeof record.author_name === 'string' ? record.author_name.trim() : '';
    const postText = extractTextFromOembedHtml(embedHtml);

    if (!postText || isFacebookBoilerplateText(postText)) {
      return {
        attempted: true,
        succeeded: false,
        reason: 'oembed_empty_text',
        postText: '',
        author,
      };
    }

    return {
      attempted: true,
      succeeded: true,
      reason: 'ok',
      postText,
      author,
    };
  } catch {
    return {
      attempted: true,
      succeeded: false,
      reason: 'oembed_request_failed',
      postText: '',
      author: '',
    };
  }
}

export async function extractFacebookPostContent(
  html: string,
  finalUrl: string,
  options?: {
    signal?: AbortSignal;
    oembedToken?: string | null;
    oembedFetcher?: OembedHttpFetcherFn;
  }
): Promise<FacebookPostExtractionResult> {
  const urlKind = classifyFacebookUrl(finalUrl);
  const titleMatch = html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
  const rawHtmlTitle = titleMatch ? decodeHtmlEntities(titleMatch[1]).replace(/\s+/g, ' ').trim() : '';
  const ogTitle = getMetaTagContent(html, 'og:title');
  const ogUrl = getMetaTagContent(html, 'og:url');
  const ogDesc = getMetaTagContent(html, 'og:description');
  const ogImage = getMetaTagContent(html, 'og:image');

  const cleanTitle =
    (ogTitle && !isFacebookBoilerplateText(ogTitle) ? ogTitle.replace(/\s*\|\s*Facebook$/i, '').trim() : '') ||
    (!isFacebookBoilerplateText(rawHtmlTitle) ? rawHtmlTitle.replace(/\s*\|\s*Facebook$/i, '').trim() : '');

  // 1. Check embedded Relay JSON first (contains complete post message without comments/ads)
  const storyCandidates = extractStoryCandidatesFromRelayJson(html, finalUrl);
  const bestStory = storyCandidates[0];
  if (bestStory && bestStory.postText.length >= 40) {
    const images = Array.from(
      new Set([
        ...bestStory.images,
        ...(ogImage && !isLikelyUiOrReactionImage(ogImage) ? [ogImage] : []),
      ])
    );

    return {
      postText: bestStory.postText,
      title: cleanTitle,
      author: bestStory.author,
      canonicalPostUrl: bestStory.wwwUrl || ogUrl || finalUrl,
      candidateImages: images,
      accessRestricted: false,
      restrictionCode: null,
      restrictionReason: null,
      diagnostics: {
        isFacebook: true,
        urlKind,
        method: 'embedded_story_json',
        oembedAttempted: false,
        oembedSucceeded: false,
        oembedReason: 'not_needed_story_json_found',
        extractedTextLength: bestStory.postText.length,
      },
    };
  }

  // 2. Try mobile/classic Facebook post message DOM container (excludes comments/sidebar)
  const domPostText =
    extractBalancedDivTextByAttr(html, /data-testid\s*=\s*["']post_message["']/i) ||
    extractBalancedDivTextByAttr(html, /data-ad-comet-preview\s*=\s*["']message["']/i) ||
    extractBalancedDivTextByAttr(html, /class\s*=\s*["'][^"']*userContent\b[^"']*["']/i);

  if (domPostText && domPostText.length >= 40) {
    return {
      postText: domPostText,
      title: cleanTitle,
      author: '',
      canonicalPostUrl: ogUrl || finalUrl,
      candidateImages: ogImage && !isLikelyUiOrReactionImage(ogImage) ? [ogImage] : [],
      accessRestricted: false,
      restrictionCode: null,
      restrictionReason: null,
      diagnostics: {
        isFacebook: true,
        urlKind,
        method: 'mobile_or_post_dom',
        oembedAttempted: false,
        oembedSucceeded: false,
        oembedReason: 'not_needed_dom_found',
        extractedTextLength: domPostText.length,
      },
    };
  }

  // 3. Try Meta's official oEmbed Post API if server-side token is configured
  const oembedTargetUrl = ogUrl || finalUrl;
  const oembed = await tryMetaOembedPost(oembedTargetUrl, {
    signal: options?.signal,
    token: options?.oembedToken,
    fetcher: options?.oembedFetcher,
  });
  if (oembed.succeeded && oembed.postText.length >= 40) {
    return {
      postText: oembed.postText,
      title: cleanTitle,
      author: oembed.author,
      canonicalPostUrl: oembedTargetUrl,
      candidateImages: ogImage && !isLikelyUiOrReactionImage(ogImage) ? [ogImage] : [],
      accessRestricted: false,
      restrictionCode: null,
      restrictionReason: null,
      diagnostics: {
        isFacebook: true,
        urlKind,
        method: 'meta_oembed',
        oembedAttempted: true,
        oembedSucceeded: true,
        oembedReason: oembed.reason,
        extractedTextLength: oembed.postText.length,
      },
    };
  }

  // 4. Check explicit login / checkpoint / privacy / anti-bot gates
  const restriction = hasExplicitFacebookRestriction(html, finalUrl);
  if (restriction.restricted) {
    return {
      postText: '',
      title: cleanTitle,
      author: '',
      canonicalPostUrl: ogUrl || finalUrl,
      candidateImages: [],
      accessRestricted: true,
      restrictionCode: restriction.code,
      restrictionReason: FACEBOOK_ACCESS_RESTRICTED_MESSAGE,
      diagnostics: {
        isFacebook: true,
        urlKind,
        method: 'none',
        oembedAttempted: oembed.attempted,
        oembedSucceeded: false,
        oembedReason: oembed.reason,
        extractedTextLength: 0,
      },
    };
  }

  // 5. Public og:description fallback ONLY if it is NOT boilerplate and NOT truncated ("...")
  const cleanedOgDesc = ogDesc.trim();
  const isTruncatedTeaser = cleanedOgDesc.endsWith('...') || cleanedOgDesc.endsWith('…');
  if (
    cleanedOgDesc &&
    !isFacebookBoilerplateText(cleanedOgDesc) &&
    !isTruncatedTeaser &&
    cleanedOgDesc.length >= 60
  ) {
    return {
      postText: cleanedOgDesc,
      title: cleanTitle,
      author: '',
      canonicalPostUrl: ogUrl || finalUrl,
      candidateImages: ogImage && !isLikelyUiOrReactionImage(ogImage) ? [ogImage] : [],
      accessRestricted: false,
      restrictionCode: null,
      restrictionReason: null,
      diagnostics: {
        isFacebook: true,
        urlKind,
        method: 'og_meta',
        oembedAttempted: oembed.attempted,
        oembedSucceeded: false,
        oembedReason: oembed.reason,
        extractedTextLength: cleanedOgDesc.length,
      },
    };
  }

  // Otherwise Facebook did not expose readable full post text without login/JS
  return {
    postText: '',
    title: cleanTitle,
    author: '',
    canonicalPostUrl: ogUrl || finalUrl,
    candidateImages: [],
    accessRestricted: true,
    restrictionCode: 'captcha_or_blocked',
    restrictionReason: FACEBOOK_ACCESS_RESTRICTED_MESSAGE,
    diagnostics: {
      isFacebook: true,
      urlKind,
      method: 'none',
      oembedAttempted: oembed.attempted,
      oembedSucceeded: false,
      oembedReason: oembed.reason,
      extractedTextLength: 0,
    },
  };
}
