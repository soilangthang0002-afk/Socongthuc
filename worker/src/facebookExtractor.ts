import { decodeHtmlEntities } from './htmlExtractor.ts';

export type FacebookUrlKind = 'share_link' | 'permalink' | 'posts' | 'mobile' | 'other_fb';

export interface FacebookExtractionDiagnostics {
  isFacebook: true;
  urlKind: FacebookUrlKind;
  method: 'embedded_story_json' | 'mobile_or_post_dom' | 'og_meta' | 'none';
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
    lower.includes('see posts, photos and more on facebook') ||
    lower.includes('xem bài viết, ảnh và nội dung khác trên facebook') ||
    lower.includes('đăng nhập facebook để bắt đầu chia sẻ') ||
    lower.includes('bạn phải đăng nhập để tiếp tục') ||
    lower.includes('you must log in to continue') ||
    lower.includes("this content isn't available right now") ||
    lower.includes('nội dung này hiện không khả dụng') ||
    lower.includes("page isn't available") ||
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
        if (
          sub &&
          typeof sub === 'object' &&
          typeof (sub as Record<string, unknown>).uri === 'string'
        ) {
          const uri = String((sub as Record<string, unknown>).uri).trim();
          if (!isLikelyUiOrReactionImage(uri)) urls.push(uri);
        }
      }
      if (typeof obj.uri === 'string' && !isLikelyUiOrReactionImage(obj.uri)) {
        if (typeof obj.width === 'number' && obj.width >= 200) {
          urls.push(obj.uri);
        }
      }
      for (const key of [
        'media',
        'styles',
        'attachment',
        'all_subattachments',
        'nodes',
        'subattachments',
      ]) {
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

  const scriptRe =
    /<script\b[^>]*type\s*=\s*["']application\/json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let m: RegExpExecArray | null;

  while ((m = scriptRe.exec(html)) !== null) {
    const raw = m[1].trim();
    if (!raw || raw.length < 100) continue;
    if (
      !raw.includes('"message"') &&
      !raw.includes('"comet_sections"') &&
      !raw.includes('"story"')
    ) {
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
        if (
          combinedText &&
          !isFacebookBoilerplateText(combinedText) &&
          !seenText.has(combinedText)
        ) {
          seenText.add(combinedText);
          const postId = typeof obj.post_id === 'string' ? obj.post_id : '';
          const wwwUrl = typeof obj.wwwURL === 'string' ? obj.wwwURL : '';
          const actors = Array.isArray(obj.actors) ? obj.actors : [];
          const firstActor =
            actors[0] && typeof actors[0] === 'object'
              ? (actors[0] as Record<string, unknown>)
              : null;
          const author =
            firstActor && typeof firstActor.name === 'string' ? firstActor.name.trim() : '';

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

function hasExplicitFacebookRestriction(
  html: string,
  finalUrl: string
): {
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
    lower.includes("this content isn't available right now") ||
    lower.includes('nội dung này hiện không khả dụng') ||
    lower.includes("this page isn't available")
  ) {
    return { restricted: true, code: 'captcha_or_blocked' };
  }

  return { restricted: false, code: null };
}

export function extractFacebookPostContent(
  html: string,
  finalUrl: string
): FacebookPostExtractionResult {
  const urlKind = classifyFacebookUrl(finalUrl);
  const titleMatch = html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
  const rawHtmlTitle = titleMatch
    ? decodeHtmlEntities(titleMatch[1]).replace(/\s+/g, ' ').trim()
    : '';
  const ogTitle = getMetaTagContent(html, 'og:title');
  const ogUrl = getMetaTagContent(html, 'og:url');
  const ogDesc = getMetaTagContent(html, 'og:description');
  const ogImage = getMetaTagContent(html, 'og:image');

  const cleanTitle =
    (ogTitle && !isFacebookBoilerplateText(ogTitle)
      ? ogTitle.replace(/\s*\|\s*Facebook$/i, '').trim()
      : '') ||
    (!isFacebookBoilerplateText(rawHtmlTitle)
      ? rawHtmlTitle.replace(/\s*\|\s*Facebook$/i, '').trim()
      : '');

  // 1. Check explicit login / checkpoint / privacy / anti-bot gates first so we never misread restricted shells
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
        oembedAttempted: false,
        oembedSucceeded: false,
        oembedReason: 'skipped_worker_no_secrets',
        extractedTextLength: 0,
      },
    };
  }

  // 2. Embedded public Relay story JSON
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

  // 3. Public post message DOM container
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

  // 4. Non-truncated public og:description fallback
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
        oembedAttempted: false,
        oembedSucceeded: false,
        oembedReason: 'not_configured_on_worker',
        extractedTextLength: cleanedOgDesc.length,
      },
    };
  }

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
      oembedAttempted: false,
      oembedSucceeded: false,
      oembedReason: 'not_configured_on_worker',
      extractedTextLength: 0,
    },
  };
}
