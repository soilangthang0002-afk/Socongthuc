import type {
  ExtractedJsonLdRecipe,
  ExtractionDiagnostics,
  MainCategory,
  RecipeExtractionResult,
  WebpageExtractionResult,
} from './types.ts';

const MAX_EXTRACTED_TEXT_CHARS = 18_000;

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ensp: ' ',
  emsp: ' ',
  thinsp: ' ',
  ndash: '–',
  mdash: '—',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
  hellip: '...',
  bull: '•',
  middot: '·',
  frac12: '1/2',
  frac14: '1/4',
  frac34: '3/4',
  frac13: '1/3',
  frac23: '2/3',
  deg: '°',
  times: '×',
  plusmn: '±',
  euro: '€',
  aacute: 'á',
  agrave: 'à',
  acirc: 'â',
  atilde: 'ã',
  auml: 'ä',
  eacute: 'é',
  egrave: 'è',
  ecirc: 'ê',
  euml: 'ë',
  iacute: 'í',
  igrave: 'ì',
  icirc: 'î',
  iuml: 'ï',
  oacute: 'ó',
  ograve: 'ò',
  ocirc: 'ô',
  otilde: 'õ',
  ouml: 'ö',
  uacute: 'ú',
  ugrave: 'ù',
  ucirc: 'û',
  uuml: 'ü',
  yacute: 'ý',
  ccedil: 'ç',
  ntilde: 'ñ',
  scaron: 'š',
  ccaron: 'č',
  zcaron: 'ž',
  rcaron: 'ř',
  ecaron: 'ě',
  uring: 'ů',
  dcaron: 'ď',
  tcaron: 'ť',
  ncaron: 'ň',
};

export function decodeHtmlEntities(input: string): string {
  if (!input) return '';
  let out = input;
  for (let pass = 0; pass < 2; pass++) {
    const next = out
      .replace(/&#x([0-9a-f]+);/gi, (_m, hex) => {
        const code = Number.parseInt(hex, 16);
        return Number.isFinite(code) && code > 0 && code <= 0x10ffff
          ? String.fromCodePoint(code)
          : '';
      })
      .replace(/&#(\d+);/g, (_m, dec) => {
        const code = Number.parseInt(dec, 10);
        return Number.isFinite(code) && code > 0 && code <= 0x10ffff
          ? String.fromCodePoint(code)
          : '';
      })
      .replace(/&([a-z0-9]+);/gi, (m, name) => {
        const exact = NAMED_ENTITIES[name];
        if (exact) return exact;
        const lower = NAMED_ENTITIES[name.toLowerCase()];
        if (lower) {
          return name[0] === name[0].toUpperCase() && lower.length === 1
            ? lower.toUpperCase()
            : lower;
        }
        return m;
      });
    if (next === out) break;
    out = next;
  }
  return out;
}

export function parseIso8601DurationToMinutes(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0) {
    return Math.round(raw);
  }
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  if (/^\d+$/.test(trimmed)) {
    return Number.parseInt(trimmed, 10);
  }

  const match = trimmed.match(
    /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/i
  );
  if (!match) return null;

  const days = match[1] ? Number.parseInt(match[1], 10) : 0;
  const hours = match[2] ? Number.parseInt(match[2], 10) : 0;
  const mins = match[3] ? Number.parseInt(match[3], 10) : 0;
  const secs = match[4] ? Number.parseInt(match[4], 10) : 0;

  if (days === 0 && hours === 0 && mins === 0 && secs === 0) return null;
  return days * 24 * 60 + hours * 60 + mins + (secs >= 30 ? 1 : 0);
}

function stripTagsAndCollapse(htmlFragment: string): string {
  return decodeHtmlEntities(htmlFragment.replace(/<(?:[^>"']|"[^"]*"|'[^']*')*>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

function resolvePublicImageUrl(raw: unknown, baseUrl: string): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.startsWith('data:')) return null;
  try {
    const resolved = new URL(trimmed, baseUrl);
    if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') return null;
    if (resolved.username || resolved.password) return null;
    return resolved.toString();
  } catch {
    return null;
  }
}

function isLikelyDecorativeOrAdImage(url: string, alt: string): boolean {
  const lowerUrl = url.trim().toLowerCase();
  const pathWithoutQuery = lowerUrl.split(/[?#]/)[0];
  const combined = `${lowerUrl} ${alt.trim().toLowerCase()}`;
  return (
    pathWithoutQuery.endsWith('.svg') ||
    pathWithoutQuery.endsWith('.ico') ||
    combined.includes('/favicon') ||
    combined.includes('apple-touch-icon') ||
    combined.includes('logo') ||
    combined.includes('avatar') ||
    combined.includes('profile-pic') ||
    combined.includes('pixel') ||
    combined.includes('tracking') ||
    combined.includes('analytics') ||
    combined.includes('doubleclick') ||
    combined.includes('googlesyndication') ||
    combined.includes('badge') ||
    combined.includes('sprite') ||
    combined.includes('1x1') ||
    combined.includes('placeholder') ||
    combined.includes('spinner') ||
    combined.includes('emoji')
  );
}

function resolveGraphRef(
  val: unknown,
  idMap: Map<string, Record<string, unknown>>,
  seen = new Set<string>()
): unknown {
  if (!val || typeof val !== 'object' || Array.isArray(val)) return val;
  const obj = val as Record<string, unknown>;
  const keys = Object.keys(obj);
  if (typeof obj['@id'] === 'string' && keys.length <= 2) {
    const refId = obj['@id'];
    if (!seen.has(refId) && idMap.has(refId)) {
      seen.add(refId);
      return idMap.get(refId);
    }
  }
  return val;
}

function extractImagesFromJsonLdField(
  raw: unknown,
  baseUrl: string,
  idMap: Map<string, Record<string, unknown>>
): string[] {
  const out: string[] = [];
  const collect = (val: unknown, depth = 0) => {
    if (!val || depth > 5) return;
    const resolvedVal = resolveGraphRef(val, idMap);
    if (typeof resolvedVal === 'string') {
      const resolved = resolvePublicImageUrl(resolvedVal, baseUrl);
      if (resolved && !isLikelyDecorativeOrAdImage(resolved, '')) out.push(resolved);
      return;
    }
    if (Array.isArray(resolvedVal)) {
      for (const item of resolvedVal) collect(item, depth + 1);
      return;
    }
    if (typeof resolvedVal === 'object') {
      const obj = resolvedVal as Record<string, unknown>;
      collect(obj.url ?? obj.contentUrl ?? obj['@id'], depth + 1);
    }
  };
  collect(raw);
  return Array.from(new Set(out));
}

function extractAuthorName(
  raw: unknown,
  idMap: Map<string, Record<string, unknown>>
): string {
  const resolved = resolveGraphRef(raw, idMap);
  if (!resolved) return '';
  if (typeof resolved === 'string') return decodeHtmlEntities(resolved).trim();
  if (Array.isArray(resolved)) {
    return resolved.map((r) => extractAuthorName(r, idMap)).filter(Boolean).join(', ');
  }
  if (typeof resolved === 'object') {
    const obj = resolved as Record<string, unknown>;
    if (typeof obj.name === 'string') return decodeHtmlEntities(obj.name).trim();
  }
  return '';
}

function extractYieldText(raw: unknown): string {
  if (typeof raw === 'number' && Number.isFinite(raw)) return String(raw);
  if (typeof raw === 'string') return decodeHtmlEntities(raw).trim();
  if (Array.isArray(raw)) {
    const firstStr = raw.find((x) => typeof x === 'string' || typeof x === 'number');
    return firstStr !== undefined ? decodeHtmlEntities(String(firstStr)).trim() : '';
  }
  if (raw && typeof raw === 'object') {
    const obj = raw as Record<string, unknown>;
    if (typeof obj.value === 'string' || typeof obj.value === 'number') {
      return `${obj.value}${typeof obj.unitText === 'string' ? ` ${obj.unitText}` : ''}`.trim();
    }
  }
  return '';
}

function splitHtmlOrMultilineSteps(raw: string): string[] {
  if (/<(?:li|p|br|div)\b/i.test(raw)) {
    const normalized = raw
      .replace(/<\/(?:p|li|div)>/gi, '\n')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<li\b[^>]*>/gi, '\n');
    const parts = normalized
      .split('\n')
      .map((s) => stripTagsAndCollapse(s))
      .filter((s) => s.length > 0);
    if (parts.length > 0) return parts;
  }

  const collapsed = decodeHtmlEntities(raw).replace(/\r\n/g, '\n').trim();
  const lines = collapsed
    .split('\n')
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  if (lines.length > 1) return lines;

  const numbered = collapsed
    .split(/(?:^|\s)(?=\d{1,2}[.)]\s+[A-ZÀ-Ỹ])/u)
    .map((s) => s.replace(/^\d{1,2}[.)]\s*/, '').replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  if (numbered.length > 1) return numbered;

  const single = stripTagsAndCollapse(raw);
  return single ? [single] : [];
}

function extractInstructionsFromJsonLd(
  raw: unknown,
  idMap: Map<string, Record<string, unknown>>
): Array<{ title: string; text: string; sectionName?: string }> {
  const steps: Array<{ title: string; text: string; sectionName?: string }> = [];

  const visit = (node: unknown, sectionName?: string, depth = 0) => {
    if (!node || depth > 8) return;
    const resolved = resolveGraphRef(node, idMap);
    if (!resolved) return;

    if (typeof resolved === 'string') {
      for (const line of splitHtmlOrMultilineSteps(resolved)) {
        steps.push({ title: '', text: line, sectionName });
      }
      return;
    }

    if (Array.isArray(resolved)) {
      for (const item of resolved) {
        visit(item, sectionName, depth + 1);
      }
      return;
    }

    if (typeof resolved === 'object') {
      const obj = resolved as Record<string, unknown>;
      const nodeType = Array.isArray(obj['@type'])
        ? obj['@type'].map(String)
        : typeof obj['@type'] === 'string'
          ? [obj['@type']]
          : [];

      if (nodeType.some((t) => t.toLowerCase().includes('howtosection'))) {
        const secTitle =
          typeof obj.name === 'string' ? stripTagsAndCollapse(obj.name) : sectionName;
        if (obj.itemListElement) {
          visit(obj.itemListElement, secTitle, depth + 1);
        } else if (obj.steps) {
          visit(obj.steps, secTitle, depth + 1);
        } else if (obj.step) {
          visit(obj.step, secTitle, depth + 1);
        }
        return;
      }

      if (obj.itemListElement) {
        visit(obj.itemListElement, sectionName, depth + 1);
        return;
      }
      if (obj.steps) {
        visit(obj.steps, sectionName, depth + 1);
        return;
      }
      if (obj.step) {
        visit(obj.step, sectionName, depth + 1);
        return;
      }

      const title = typeof obj.name === 'string' ? stripTagsAndCollapse(obj.name) : '';
      const rawText =
        typeof obj.text === 'string'
          ? obj.text
          : typeof obj.description === 'string'
            ? obj.description
            : '';

      if (rawText) {
        const lines = splitHtmlOrMultilineSteps(rawText);
        lines.forEach((line, idx) => {
          steps.push({
            title: idx === 0 && title && title !== line ? title : '',
            text: line,
            sectionName,
          });
        });
      } else if (title) {
        steps.push({ title: '', text: title, sectionName });
      }
    }
  };

  visit(raw);
  return steps;
}

function extractIngredientsFromJsonLd(raw: unknown): string[] {
  const out: string[] = [];
  const visit = (val: unknown) => {
    if (!val) return;
    if (typeof val === 'string') {
      const lines = val
        .split(/\r?\n|<br\s*\/?>/i)
        .map((s) => stripTagsAndCollapse(s))
        .filter(Boolean);
      out.push(...lines);
      return;
    }
    if (Array.isArray(val)) {
      for (const item of val) visit(item);
      return;
    }
    if (typeof val === 'object') {
      const obj = val as Record<string, unknown>;
      const qty =
        typeof obj.amount === 'string' || typeof obj.amount === 'number'
          ? String(obj.amount)
          : typeof obj.quantity === 'string' || typeof obj.quantity === 'number'
            ? String(obj.quantity)
            : '';
      const unit = typeof obj.unit === 'string' ? obj.unit : '';
      const name =
        typeof obj.name === 'string'
          ? obj.name
          : typeof obj.text === 'string'
            ? obj.text
            : '';
      const combined = stripTagsAndCollapse([qty, unit, name].filter(Boolean).join(' '));
      if (combined) out.push(combined);
    }
  };
  visit(raw);
  return out;
}

function isRecipeNodeType(typeField: unknown): boolean {
  if (typeof typeField === 'string') {
    const lower = typeField.trim().toLowerCase();
    return lower === 'recipe' || lower.endsWith('/recipe') || lower.endsWith(':recipe');
  }
  if (Array.isArray(typeField)) {
    return typeField.some((t) => isRecipeNodeType(t));
  }
  return false;
}

function indexGraphIds(node: unknown, idMap: Map<string, Record<string, unknown>>, depth = 0) {
  if (!node || depth > 10) return;
  if (Array.isArray(node)) {
    for (const item of node) indexGraphIds(item, idMap, depth + 1);
    return;
  }
  if (typeof node === 'object') {
    const obj = node as Record<string, unknown>;
    if (typeof obj['@id'] === 'string' && Object.keys(obj).length > 1) {
      idMap.set(obj['@id'], obj);
    }
    for (const val of Object.values(obj)) {
      if (val && typeof val === 'object') {
        indexGraphIds(val, idMap, depth + 1);
      }
    }
  }
}

function collectRecipeObjects(
  node: unknown,
  out: Array<Record<string, unknown>>,
  seen = new Set<Record<string, unknown>>(),
  depth = 0
) {
  if (!node || depth > 10) return;
  if (Array.isArray(node)) {
    for (const item of node) collectRecipeObjects(item, out, seen, depth + 1);
    return;
  }
  if (typeof node === 'object') {
    const obj = node as Record<string, unknown>;
    if (isRecipeNodeType(obj['@type']) && !seen.has(obj)) {
      seen.add(obj);
      out.push(obj);
    }
    if (obj['@graph']) collectRecipeObjects(obj['@graph'], out, seen, depth + 1);
    if (obj.mainEntity) collectRecipeObjects(obj.mainEntity, out, seen, depth + 1);
    if (obj.mainEntityOfPage) collectRecipeObjects(obj.mainEntityOfPage, out, seen, depth + 1);
    if (obj.subjectOf) collectRecipeObjects(obj.subjectOf, out, seen, depth + 1);
    if (obj.hasPart) collectRecipeObjects(obj.hasPart, out, seen, depth + 1);
    if (obj.itemListElement) collectRecipeObjects(obj.itemListElement, out, seen, depth + 1);
  }
}

function hasPaywallJsonLdFlag(node: unknown, depth = 0): boolean {
  if (!node || depth > 6) return false;
  if (Array.isArray(node)) {
    return node.some((item) => hasPaywallJsonLdFlag(item, depth + 1));
  }
  if (typeof node === 'object') {
    const obj = node as Record<string, unknown>;
    if (obj.isAccessibleForFree === false || obj.isAccessibleForFree === 'False') {
      return true;
    }
    if (obj.hasPart && hasPaywallJsonLdFlag(obj.hasPart, depth + 1)) {
      return true;
    }
  }
  return false;
}

function extractJsonLdRecipes(
  html: string,
  baseUrl: string
): { recipes: ExtractedJsonLdRecipe[]; paywalled: boolean } {
  const scriptRegex =
    /<script\b[^>]*type\s*=\s*(?:["'][^"']*ld\+json[^"']*["']|application\/ld\+json\b)[^>]*>([\s\S]*?)<\/script>/gi;
  const parsedDocs: unknown[] = [];

  let match: RegExpExecArray | null;
  while ((match = scriptRegex.exec(html)) !== null) {
    const rawJson = match[1].trim();
    if (!rawJson) continue;
    try {
      parsedDocs.push(JSON.parse(rawJson));
    } catch {
      try {
        const cleaned = rawJson
          .replace(/^<!--/, '')
          .replace(/-->$/, '')
          .replace(/^\s*\/\*[\s\S]*?\*\//, '')
          .replace(/,\s*([}\]])/g, '$1')
          .trim();
        parsedDocs.push(JSON.parse(cleaned));
      } catch {
        // Ignore malformed JSON-LD safely
      }
    }
  }

  const paywalled = parsedDocs.some((doc) => hasPaywallJsonLdFlag(doc));

  const idMap = new Map<string, Record<string, unknown>>();
  for (const doc of parsedDocs) {
    indexGraphIds(doc, idMap);
  }

  const rawNodes: Array<Record<string, unknown>> = [];
  const seenNodes = new Set<Record<string, unknown>>();
  for (const doc of parsedDocs) {
    collectRecipeObjects(doc, rawNodes, seenNodes);
  }

  const results: ExtractedJsonLdRecipe[] = [];
  const dedupKeys = new Set<string>();

  for (const node of rawNodes) {
    const ingredients = extractIngredientsFromJsonLd(
      node.recipeIngredient ?? node.ingredients
    );
    const instructions = extractInstructionsFromJsonLd(node.recipeInstructions, idMap);
    const name = typeof node.name === 'string' ? stripTagsAndCollapse(node.name) : '';

    if (!name && ingredients.length === 0 && instructions.length === 0) {
      continue;
    }

    const dedupKey = `${name.toLowerCase()}|${ingredients.length}|${instructions.length}`;
    if (dedupKeys.has(dedupKey)) continue;
    dedupKeys.add(dedupKey);

    const categoryRaw = Array.isArray(node.recipeCategory)
      ? node.recipeCategory.join(', ')
      : typeof node.recipeCategory === 'string'
        ? node.recipeCategory
        : '';

    const cuisineRaw = Array.isArray(node.recipeCuisine)
      ? node.recipeCuisine.join(', ')
      : typeof node.recipeCuisine === 'string'
        ? node.recipeCuisine
        : '';

    results.push({
      name,
      description:
        typeof node.description === 'string' ? stripTagsAndCollapse(node.description) : '',
      images: extractImagesFromJsonLdField(node.image, baseUrl, idMap),
      ingredients,
      instructions,
      yieldText: extractYieldText(node.recipeYield),
      prepTimeMinutes: parseIso8601DurationToMinutes(node.prepTime),
      cookTimeMinutes: parseIso8601DurationToMinutes(node.cookTime),
      totalTimeMinutes: parseIso8601DurationToMinutes(node.totalTime),
      category: stripTagsAndCollapse(categoryRaw),
      cuisine: stripTagsAndCollapse(cuisineRaw),
      author: extractAuthorName(node.author, idMap),
      datePublished: typeof node.datePublished === 'string' ? node.datePublished.trim() : '',
      language: typeof node.inLanguage === 'string' ? node.inLanguage.trim() : '',
    });
    if (results.length >= 5) break;
  }

  return { recipes: results, paywalled };
}

function extractMicrodataRecipes(
  html: string,
  pageTitle: string,
  baseUrl: string,
  ogImage: string
): ExtractedJsonLdRecipe[] {
  const ingredients: string[] = [];
  const ingSeen = new Set<string>();

  const ingRe =
    /<([a-z0-9]+)\b[^>]*(?:itemprop\s*=\s*["'](?:recipeIngredient|ingredients)["']|class\s*=\s*["'][^"']*(?:wprm-recipe-ingredient\b|tasty-recipes-ingredient|mv-create-ingredient)[^"']*["'])[^>]*>([\s\S]*?)<\/\1>/gi;
  let m: RegExpExecArray | null;
  while ((m = ingRe.exec(html)) !== null && ingredients.length < 80) {
    const txt = stripTagsAndCollapse(m[2]);
    if (txt && txt.length <= 220 && !ingSeen.has(txt)) {
      ingSeen.add(txt);
      ingredients.push(txt);
    }
  }

  const instructions: Array<{ title: string; text: string }> = [];
  const stepSeen = new Set<string>();
  const stepRe =
    /<([a-z0-9]+)\b[^>]*(?:itemprop\s*=\s*["']recipeInstructions["']|class\s*=\s*["'][^"']*(?:wprm-recipe-instruction-text|tasty-recipes-instruction|mv-create-instruction)[^"']*["'])[^>]*>([\s\S]*?)<\/\1>/gi;
  while ((m = stepRe.exec(html)) !== null && instructions.length < 60) {
    const raw = m[2];
    for (const line of splitHtmlOrMultilineSteps(raw)) {
      if (line && !stepSeen.has(line)) {
        stepSeen.add(line);
        instructions.push({ title: '', text: line });
      }
    }
  }

  if (ingredients.length === 0 && instructions.length === 0) {
    return [];
  }

  const images: string[] = [];
  if (ogImage) {
    const resolved = resolvePublicImageUrl(ogImage, baseUrl);
    if (resolved && !isLikelyDecorativeOrAdImage(resolved, '')) images.push(resolved);
  }

  return [
    {
      name: pageTitle,
      description: '',
      images,
      ingredients,
      instructions,
      yieldText: '',
      prepTimeMinutes: null,
      cookTimeMinutes: null,
      totalTimeMinutes: null,
      category: '',
      cuisine: '',
      author: '',
      datePublished: '',
      language: '',
    },
  ];
}

function getMetaContent(html: string, key: string): string {
  const regex = new RegExp(
    `<meta\\b[^>]*(?:property|name)\\s*=\\s*["']${key}["'][^>]*content\\s*=\\s*["']([^"']*)["'][^>]*>|<meta\\b[^>]*content\\s*=\\s*["']([^"']*)["'][^>]*(?:property|name)\\s*=\\s*["']${key}["'][^>]*>`,
    'i'
  );
  const m = html.match(regex);
  const val = m?.[1] || m?.[2] || '';
  return decodeHtmlEntities(val).trim();
}

function isFacebookBoilerplateText(text: string): boolean {
  const lower = text.trim().toLowerCase();
  if (!lower) return true;
  return (
    lower.includes('log into facebook to start sharing') ||
    lower.includes('log in or sign up to view') ||
    lower.includes('see posts, photos and more on facebook') ||
    lower.includes('xem bài viết, ảnh và nội dung khác trên facebook') ||
    lower.includes('đăng nhập facebook để bắt đầu chia sẻ') ||
    lower.includes('bạn phải đăng nhập để tiếp tục') ||
    lower.includes('you must log in to continue')
  );
}

function detectAccessRestriction(
  html: string,
  url: string,
  extractedMainTextLength: number,
  publicMetaTextLength: number,
  jsonLdPaywalled: boolean,
  hasFullJsonLdRecipe: boolean
): { code: 'login_required' | 'captcha_or_blocked'; reason: string } | null {
  const lowerUrl = url.toLowerCase();
  const lowerHtml = html.toLowerCase();
  let pathname = '';
  let hostname = '';
  try {
    const u = new URL(lowerUrl);
    pathname = u.pathname;
    hostname = u.hostname;
  } catch {
    // ignore
  }

  if (
    lowerHtml.includes('cf-turnstile') ||
    lowerHtml.includes('cf-chl-bypass') ||
    lowerHtml.includes('checking your browser before accessing') ||
    lowerHtml.includes('attention required! | cloudflare') ||
    lowerHtml.includes('verify you are human')
  ) {
    return {
      code: 'captcha_or_blocked',
      reason:
        'Trang web yêu cầu xác minh CAPTCHA hoặc chặn truy cập tự động. Vui lòng sao chép công thức và dán vào mục Nhập từ văn bản.',
    };
  }

  if (
    extractedMainTextLength < 500 &&
    (lowerHtml.includes('g-recaptcha') || lowerHtml.includes('h-captcha'))
  ) {
    return {
      code: 'captcha_or_blocked',
      reason:
        'Trang web yêu cầu xác minh CAPTCHA để xem nội dung. Vui lòng sao chép công thức và dán vào mục Nhập từ văn bản.',
    };
  }

  if (jsonLdPaywalled && !hasFullJsonLdRecipe) {
    return {
      code: 'login_required',
      reason:
        'Trang web đánh dấu nội dung này thuộc gói trả phí (paywall). Ứng dụng không vượt qua tường phí; hãy sao chép công thức nếu bạn có quyền truy cập và dùng mục Nhập từ văn bản.',
    };
  }

  const hasPaywallMarkers =
    !hasFullJsonLdRecipe &&
    extractedMainTextLength < 800 &&
    (lowerHtml.includes('subscribe to read') ||
      lowerHtml.includes('subscribers only') ||
      lowerHtml.includes('already a subscriber') ||
      lowerHtml.includes('membership required') ||
      lowerHtml.includes('paywall-overlay') ||
      lowerHtml.includes('unlock this recipe'));

  if (hasPaywallMarkers) {
    return {
      code: 'login_required',
      reason:
        'Trang web yêu cầu đăng ký gói thành viên hoặc trả phí để xem đầy đủ công thức.',
    };
  }

  const hasPasswordLoginForm =
    /<input[^>]+type\s*=\s*["']password["']/i.test(html) &&
    (lowerHtml.includes('log in') ||
      lowerHtml.includes('sign in') ||
      lowerHtml.includes('đăng nhập') ||
      lowerHtml.includes('přihlásit'));

  if (
    (pathname.startsWith('/login') ||
      pathname.startsWith('/signin') ||
      (hasPasswordLoginForm && extractedMainTextLength < 800 && lowerHtml.length < 40_000)) &&
    !hasFullJsonLdRecipe
  ) {
    return {
      code: 'login_required',
      reason:
        'Trang web yêu cầu đăng nhập để xem nội dung. Ứng dụng không vượt qua rào cản đăng nhập; hãy sao chép nội dung và dùng mục Nhập từ văn bản.',
    };
  }

  const isOtherSocialHost = /(^|\.)(instagram\.com|tiktok\.com|youtube\.com|youtu\.be)$/i.test(
    hostname
  );
  if (isOtherSocialHost && publicMetaTextLength < 80 && extractedMainTextLength < 250) {
    return {
      code: 'captcha_or_blocked',
      reason:
        'Nền tảng mạng xã hội này hạn chế truy cập tự động hoặc chỉ hiển thị nội dung động. Hãy sao chép mô tả công thức và dùng mục Nhập từ văn bản.',
    };
  }

  return null;
}

const BOILERPLATE_CLASS_RE =
  /(?:^|[\s_-])(cookie-consent|cookie-banner|gdpr|advert(?:isement)?|ad-slot|ad-banner|promo-banner|sidebar|related-posts|related-recipes|recommended-recipes|comments-area|comment-list|social-share|newsletter|breadcrumb|site-header|site-footer)(?:$|[\s_-])/i;
const PROTECTED_CONTENT_CLASS_RE =
  /(?:recipe|article-body|post-content|entry-content|main-content)/i;

function stripBoilerplateBalanced(htmlChunk: string): string {
  const openTagRe = /<(div|section)\b([^>]*)>/gi;
  const removals: Array<[number, number]> = [];
  let searchPos = 0;

  while (searchPos < htmlChunk.length) {
    openTagRe.lastIndex = searchPos;
    const match = openTagRe.exec(htmlChunk);
    if (!match) break;

    const tagName = match[1].toLowerCase();
    const attrs = match[2];
    const attrClassMatch = attrs.match(/(?:class|id)\s*=\s*["']([^"']+)["']/i);
    const attrVal = attrClassMatch?.[1] || '';

    if (
      !attrVal ||
      !BOILERPLATE_CLASS_RE.test(attrVal) ||
      PROTECTED_CONTENT_CLASS_RE.test(attrVal)
    ) {
      searchPos = match.index + match[0].length;
      continue;
    }

    const tagScanRe = new RegExp(`<(\\/?)${tagName}\\b[^>]*>`, 'gi');
    tagScanRe.lastIndex = match.index;
    let depth = 0;
    let endIndex = -1;
    let tm: RegExpExecArray | null;
    while ((tm = tagScanRe.exec(htmlChunk)) !== null) {
      if (tm[1] !== '/') {
        depth += 1;
      } else {
        depth -= 1;
        if (depth <= 0) {
          endIndex = tm.index + tm[0].length;
          break;
        }
      }
    }

    if (endIndex > match.index) {
      removals.push([match.index, endIndex]);
      searchPos = endIndex;
    } else {
      searchPos = match.index + match[0].length;
    }
  }

  if (removals.length === 0) return htmlChunk;
  let result = '';
  let cursor = 0;
  for (const [start, end] of removals) {
    if (start > cursor) result += htmlChunk.slice(cursor, start);
    result += ' ';
    cursor = Math.max(cursor, end);
  }
  if (cursor < htmlChunk.length) result += htmlChunk.slice(cursor);
  return result;
}

function extractBalancedTagBlocks(html: string, tagName: 'main' | 'article'): string[] {
  const blocks: string[] = [];
  const openRe = new RegExp(`<${tagName}\\b[^>]*>`, 'gi');
  const tagScanRe = new RegExp(`<(\\/?)${tagName}\\b[^>]*>`, 'gi');

  let pos = 0;
  while (pos < html.length && blocks.length < 12) {
    openRe.lastIndex = pos;
    const openMatch = openRe.exec(html);
    if (!openMatch) break;

    tagScanRe.lastIndex = openMatch.index;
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

    if (endIdx > openMatch.index) {
      blocks.push(html.slice(openMatch.index + openMatch[0].length, endIdx - tagName.length - 3));
      pos = endIdx;
    } else {
      pos = openMatch.index + openMatch[0].length;
    }
  }
  return blocks;
}

function cleanHtmlFragmentToText(fragment: string): string {
  let cleaned = fragment
    .replace(/<nav\b[\s\S]*?<\/nav>/gi, ' ')
    .replace(/<header\b[\s\S]*?<\/header>/gi, ' ')
    .replace(/<footer\b[\s\S]*?<\/footer>/gi, ' ')
    .replace(/<aside\b[\s\S]*?<\/aside>/gi, ' ')
    .replace(/<form\b[\s\S]*?<\/form>/gi, ' ')
    .replace(/<iframe\b[\s\S]*?<\/iframe>/gi, ' ');

  cleaned = stripBoilerplateBalanced(cleaned);

  cleaned = cleaned
    .replace(/<\/(h[1-6]|p|div|section|li|tr|blockquote)>/gi, '\n')
    .replace(/<br\b(?:[^>"']|"[^"]*"|'[^']*')*\/?>/gi, '\n')
    .replace(/<li\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi, '\n- ')
    .replace(/<(?:[^>"']|"[^"]*"|'[^']*')*>/g, ' ');

  const lines = decodeHtmlEntities(cleaned)
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter((line) => line.length > 0);

  return lines.join('\n');
}

function scoreRecipeTextCandidate(text: string, source: 'main' | 'article' | 'body'): number {
  const len = Math.min(text.length, 15_000);
  if (len < 40) return 0;

  const lower = text.toLowerCase();
  let bonus = 0;
  if (
    /(ingredients|nguyên liệu|suroviny|ingredience|zloženie|postup|instructions|method|directions|cách làm|bước|příprava)/i.test(
      lower
    )
  ) {
    bonus += 1200;
  }
  const unitMatches = lower.match(
    /\b(\d+\s*(?:g|kg|ml|l|tbsp|tsp|cup|cups|oz|lb|thìa|muỗng|quả|phút|min|mins|°c|°f))\b/gi
  );
  if (unitMatches) {
    bonus += Math.min(unitMatches.length * 140, 2200);
  }
  if (source === 'main') bonus += 600;
  if (source === 'article') bonus += 300;
  return len + bonus;
}

function extractMainArticleText(html: string): { text: string; truncated: boolean } {
  const preStripped = html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<script\b[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript\b[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<template\b[\s\S]*?<\/template>/gi, ' ')
    .replace(/<svg\b[\s\S]*?<\/svg>/gi, ' ');

  const candidates: Array<{ text: string; score: number }> = [];

  for (const mainHtml of extractBalancedTagBlocks(preStripped, 'main')) {
    const txt = cleanHtmlFragmentToText(mainHtml);
    candidates.push({ text: txt, score: scoreRecipeTextCandidate(txt, 'main') });
  }

  for (const artHtml of extractBalancedTagBlocks(preStripped, 'article')) {
    const txt = cleanHtmlFragmentToText(artHtml);
    candidates.push({ text: txt, score: scoreRecipeTextCandidate(txt, 'article') });
  }

  const bodyMatch = preStripped.match(/<body\b[^>]*>([\s\S]*?)<\/body>/i);
  const bodyHtml = bodyMatch ? bodyMatch[1] : preStripped;
  const bodyText = cleanHtmlFragmentToText(bodyHtml);
  candidates.push({ text: bodyText, score: scoreRecipeTextCandidate(bodyText, 'body') });

  candidates.sort((a, b) => b.score - a.score);
  const chosen = candidates[0]?.text || '';

  if (chosen.length > MAX_EXTRACTED_TEXT_CHARS) {
    return {
      text: chosen.slice(0, MAX_EXTRACTED_TEXT_CHARS),
      truncated: true,
    };
  }
  return { text: chosen, truncated: false };
}

function buildReadableRecipeSummary(recipe: ExtractedJsonLdRecipe): string {
  const parts: string[] = [];
  if (recipe.name) parts.push(recipe.name);
  if (recipe.description) parts.push(recipe.description);
  if (recipe.yieldText) parts.push(`Khẩu phần: ${recipe.yieldText}`);
  if (recipe.ingredients.length > 0) {
    parts.push('Nguyên liệu:\n' + recipe.ingredients.map((i) => `- ${i}`).join('\n'));
  }
  if (recipe.instructions.length > 0) {
    parts.push(
      'Các bước thực hiện:\n' +
        recipe.instructions
          .map((s, idx) => `${idx + 1}. ${s.title ? `${s.title}: ` : ''}${s.text}`)
          .join('\n')
    );
  }
  return parts.join('\n\n').trim();
}

export function detectRecipeTextSignals(
  text: string,
  structuredRecipes: ExtractedJsonLdRecipe[]
): { ingredientsFound: boolean; instructionsFound: boolean } {
  const structuredIngs = structuredRecipes.some((r) => r.ingredients.length > 0);
  const structuredSteps = structuredRecipes.some((r) => r.instructions.length > 0);

  const lower = text.toLowerCase();
  const hasMeasurementLines =
    /(^|\n)\s*[-•*]?\s*(?:\d+(?:[.,/]\d+)?|\d+\s*-\s*\d+)\s*(?:g|kg|mg|ml|l|lít|cl|dl|tbsp|tsp|cup|cups|oz|lb|pcs|thìa|muỗng|củ|quả|trái|nhánh|tép|lát|miếng|gói|hộp|bó|lkg|dkg|pl|čl|ks|lžíce|lžičky|hrnek)\b/i.test(
      text
    ) || /\b(ingredients|nguyên liệu|suroviny|ingredience|zloženie)\b/i.test(lower);

  const hasInstructionSignals =
    /\b(instructions|method|directions|preparation|steps|postup|příprava|cách làm|cách nấu|thực hiện|bước\s*\d|step\s*\d)\b/i.test(
      lower
    ) ||
    /(^|\n)\s*\d{1,2}[.)]\s+\S{12,}/m.test(text) ||
    /\b(bake|simmer|boil|fry|sauté|chop|mix|stir|whisk|roast|marinate|đun|xào|chiên|nướng|luộc|trộn|ướp|vaříme|smažíme|pečeme)\b/i.test(
      lower
    );

  return {
    ingredientsFound: structuredIngs || hasMeasurementLines,
    instructionsFound: structuredSteps || hasInstructionSignals,
  };
}

function extractArticleCandidateImages(
  html: string,
  baseUrl: string,
  jsonLdImages: string[],
  ogImage: string
): Array<{ url: string; alt: string; source: 'json_ld' | 'og_meta' | 'article' }> {
  const seen = new Set<string>();
  const results: Array<{ url: string; alt: string; source: 'json_ld' | 'og_meta' | 'article' }> =
    [];

  for (const url of jsonLdImages) {
    if (!seen.has(url)) {
      seen.add(url);
      results.push({ url, alt: '', source: 'json_ld' });
    }
  }

  if (ogImage) {
    const resolvedOg = resolvePublicImageUrl(ogImage, baseUrl);
    if (resolvedOg && !seen.has(resolvedOg) && !isLikelyDecorativeOrAdImage(resolvedOg, '')) {
      seen.add(resolvedOg);
      results.push({ url: resolvedOg, alt: '', source: 'og_meta' });
    }
  }

  const preStripped = html
    .replace(/<nav\b[\s\S]*?<\/nav>/gi, ' ')
    .replace(/<footer\b[\s\S]*?<\/footer>/gi, ' ')
    .replace(/<aside\b[\s\S]*?<\/aside>/gi, ' ');

  const mains = extractBalancedTagBlocks(preStripped, 'main');
  const articles = extractBalancedTagBlocks(preStripped, 'article');
  const scopeHtml =
    mains.sort((a, b) => b.length - a.length)[0] ||
    articles.sort((a, b) => b.length - a.length)[0] ||
    preStripped;

  const imgRegex = /<img\b([^>]+)>/gi;
  let m: RegExpExecArray | null;
  while ((m = imgRegex.exec(scopeHtml)) !== null && results.length < 10) {
    const attrs = m[1];
    const srcMatch =
      attrs.match(/(?:data-lazy-src|data-src|src)\s*=\s*["']([^"']+)["']/i) ||
      attrs.match(/(?:data-lazy-src|data-src|src)\s*=\s*([^\s>]+)/i);
    if (!srcMatch) continue;

    const widthMatch = attrs.match(/\bwidth\s*=\s*["']?(\d+)/i);
    const heightMatch = attrs.match(/\bheight\s*=\s*["']?(\d+)/i);
    const w = widthMatch ? Number.parseInt(widthMatch[1], 10) : null;
    const h = heightMatch ? Number.parseInt(heightMatch[1], 10) : null;
    if ((w !== null && w < 120) || (h !== null && h < 120)) continue;

    const altMatch = attrs.match(/\balt\s*=\s*["']([^"']*)["']/i);
    const alt = altMatch ? decodeHtmlEntities(altMatch[1]).trim() : '';

    const resolved = resolvePublicImageUrl(srcMatch[1], baseUrl);
    if (!resolved || seen.has(resolved)) continue;
    if (isLikelyDecorativeOrAdImage(resolved, alt)) continue;

    seen.add(resolved);
    results.push({ url: resolved, alt, source: 'article' });
  }

  return results;
}

export function extractWebpageContent(html: string, finalUrl: string): WebpageExtractionResult {
  const htmlLangMatch = html.match(/<html\b[^>]*\blang\s*=\s*["']([^"']+)["']/i);
  const htmlLang = htmlLangMatch ? htmlLangMatch[1].trim() : '';

  const titleTagMatch = html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
  const ogTitle = getMetaContent(html, 'og:title');
  const ogDescription = getMetaContent(html, 'og:description');
  const metaDescription = getMetaContent(html, 'description');
  const pageTitle = ogTitle || (titleTagMatch ? stripTagsAndCollapse(titleTagMatch[1]) : '');
  const metaAuthor = getMetaContent(html, 'author');
  const ogImage = getMetaContent(html, 'og:image');

  const rawMetaDesc = ogDescription || metaDescription;
  const usablePublicMeta =
    rawMetaDesc && !isFacebookBoilerplateText(rawMetaDesc) ? rawMetaDesc.trim() : '';

  const { recipes: jsonLdFromScripts, paywalled: jsonLdPaywalled } = extractJsonLdRecipes(
    html,
    finalUrl
  );
  const microdataRecipes =
    jsonLdFromScripts.length === 0
      ? extractMicrodataRecipes(html, pageTitle, finalUrl, ogImage)
      : [];
  const jsonLdRecipes = jsonLdFromScripts.length > 0 ? jsonLdFromScripts : microdataRecipes;

  const { text: extractedMainText, truncated: mainTextTruncated } = extractMainArticleText(html);

  let mainText = extractedMainText;
  if (
    usablePublicMeta &&
    !mainText.includes(usablePublicMeta.slice(0, Math.min(40, usablePublicMeta.length)))
  ) {
    const metaBlock = [pageTitle, usablePublicMeta].filter(Boolean).join('\n\n');
    mainText = mainText ? `${metaBlock}\n\n${mainText}` : metaBlock;
  }

  if (jsonLdRecipes.length > 0) {
    const primary = jsonLdRecipes[0];
    const structuredSummary = buildReadableRecipeSummary(primary);
    const firstIngSnippet = primary.ingredients[0]?.slice(0, 20) || '';
    if (structuredSummary && (!firstIngSnippet || !mainText.includes(firstIngSnippet))) {
      mainText = mainText ? `${structuredSummary}\n\n---\n\n${mainText}` : structuredSummary;
    }
  }

  if (mainText.length > MAX_EXTRACTED_TEXT_CHARS) {
    mainText = mainText.slice(0, MAX_EXTRACTED_TEXT_CHARS);
  }

  const hasFullJsonLdRecipe = jsonLdRecipes.some(
    (r) => r.ingredients.length > 0 && r.instructions.length > 0
  );
  const restriction = detectAccessRestriction(
    html,
    finalUrl,
    extractedMainText.trim().length,
    usablePublicMeta.length,
    jsonLdPaywalled,
    hasFullJsonLdRecipe
  );

  const warnings: string[] = [];
  if (mainTextTruncated) {
    warnings.push(
      'Nội dung bài viết khá dài nên hệ thống đã rút gọn phần văn bản chính để phân tích.'
    );
  }

  const allJsonLdImages = jsonLdRecipes.flatMap((r) => r.images);
  const candidateImages = extractArticleCandidateImages(
    html,
    finalUrl,
    allJsonLdImages,
    ogImage
  );

  const signals = detectRecipeTextSignals(mainText, jsonLdRecipes);
  const method: ExtractionDiagnostics['method'] =
    jsonLdFromScripts.length > 0
      ? 'json_ld'
      : microdataRecipes.length > 0
        ? 'microdata'
        : extractedMainText.trim().length >= 80
          ? 'article_html'
          : usablePublicMeta.length > 0
            ? 'og_meta'
            : 'none';

  return {
    url: finalUrl,
    htmlLang,
    pageTitle,
    author: jsonLdRecipes[0]?.author || metaAuthor,
    accessRestriction: restriction ? restriction.code : null,
    restrictionReason: restriction ? restriction.reason : null,
    jsonLdRecipes,
    mainText,
    mainTextTruncated,
    candidateImages,
    warnings,
    extractionDiagnostics: {
      method,
      extractedTextLength: mainText.trim().length,
      ingredientsFound: signals.ingredientsFound,
      instructionsFound: signals.instructionsFound,
    },
  };
}

const KNOWN_UNIT_ALIASES: Record<string, string> = {
  g: 'g',
  gr: 'g',
  gram: 'g',
  grams: 'g',
  kg: 'kg',
  kilogram: 'kg',
  mg: 'mg',
  ml: 'ml',
  l: 'l',
  liter: 'l',
  liters: 'l',
  litre: 'l',
  litres: 'l',
  lít: 'l',
  dl: 'dl',
  cl: 'cl',
  tsp: 'tsp',
  teaspoon: 'tsp',
  teaspoons: 'tsp',
  tbsp: 'tbsp',
  tablespoon: 'tbsp',
  tablespoons: 'tbsp',
  cup: 'cup',
  cups: 'cup',
  oz: 'oz',
  ounce: 'oz',
  ounces: 'oz',
  lb: 'lb',
  lbs: 'lb',
  pound: 'lb',
  pounds: 'lb',
  thìa: 'thìa',
  muỗng: 'muỗng',
  quả: 'quả',
  củ: 'củ',
  tép: 'tép',
  nhánh: 'nhánh',
  lát: 'lát',
  miếng: 'miếng',
  gói: 'gói',
  hộp: 'hộp',
  bó: 'bó',
  pcs: 'pcs',
  piece: 'pcs',
  pieces: 'pcs',
  ks: 'ks',
  lžíce: 'lžíce',
  lžičky: 'lžičky',
  hrnek: 'hrnek',
};

function expandUnicodeFractions(input: string): string {
  return input
    .replace(/½/g, ' 1/2')
    .replace(/⅓/g, ' 1/3')
    .replace(/⅔/g, ' 2/3')
    .replace(/¼/g, ' 1/4')
    .replace(/¾/g, ' 3/4')
    .replace(/⅕/g, ' 1/5')
    .replace(/⅛/g, ' 1/8')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseIngredientLineDeterministic(rawLine: string) {
  const clean = rawLine.replace(/\s+/g, ' ').trim();
  const optional = /\((optional|tùy chọn|volitelné)\)|\boptional\b/i.test(clean);
  const expanded = expandUnicodeFractions(clean);

  const qtyRegex =
    /^(\d+(?:[.,]\d+)?(?:\s+\d+\/\d+)?|\d+\/\d+)(?:\s*(?:-|–|to|đến)\s*(\d+(?:[.,]\d+)?(?:\s+\d+\/\d+)?|\d+\/\d+))?\s+(.+)$/i;
  const qtyMatch = qtyRegex.exec(expanded);

  let quantity = '';
  let unit = '';
  let remainder = clean;

  if (qtyMatch) {
    const left = qtyMatch[1].trim();
    const right = qtyMatch[2]?.trim();
    quantity = right ? `${left}-${right}` : left;
    remainder = qtyMatch[3].trim();

    const firstToken = remainder.split(/\s+/)[0]?.replace(/[.,;:]+$/, '') || '';
    const canonicalUnit = KNOWN_UNIT_ALIASES[firstToken.toLowerCase()];
    if (canonicalUnit) {
      unit = canonicalUnit;
      remainder = remainder.slice(firstToken.length).trim().replace(/^of\s+/i, '');
    }
  }

  let namePart = remainder;
  let preparationNote = '';
  const commaIdx = remainder.indexOf(',');
  if (commaIdx > 2 && commaIdx < remainder.length - 2) {
    namePart = remainder.slice(0, commaIdx).trim();
    preparationNote = remainder.slice(commaIdx + 1).trim();
  }

  return {
    originalName: clean,
    nameVi: namePart || clean,
    nameCs: '',
    quantity,
    unit,
    preparationNote,
    groupKey: null,
    optional,
    isApproximateTranslation: false,
    confidence: 'high' as const,
    uncertaintyReason: null,
  };
}

function inferDeterministicMainCategory(jsonLd: ExtractedJsonLdRecipe): MainCategory {
  const haystack = `${jsonLd.category} ${jsonLd.name}`.toLowerCase();
  if (
    /\b(drink|drinks|beverage|cocktail|smoothie|tea|coffee|juice|lemonade|sinh tố|nước ép|trà|cà phê|nápoj)\b/.test(
      haystack
    )
  ) {
    return 'beverage';
  }
  if (
    /\b(sauce|dressing|dip|marinade|salsa|gravy|nước chấm|nước sốt|sốt|omáčka)\b/.test(
      haystack
    )
  ) {
    return 'sauce';
  }
  return 'food';
}

const DEFAULT_SUBCATEGORY_BY_MAIN: Record<MainCategory, string> = {
  food: 'cat_food_main',
  beverage: 'cat_bev_tea',
  sauce: 'cat_sauce_dip',
};

export function buildDeterministicExtractionResult(
  webpage: WebpageExtractionResult
): RecipeExtractionResult | null {
  if (webpage.jsonLdRecipes.length > 1) {
    return {
      status: 'multiple_recipes',
      candidates: webpage.jsonLdRecipes.map((r) => ({
        title: r.name || 'Công thức không tiêu đề',
        summary: r.description || `${r.ingredients.length} nguyên liệu`,
      })),
      recipe: null,
    };
  }

  const primary = webpage.jsonLdRecipes[0];
  if (!primary || primary.ingredients.length === 0 || primary.instructions.length === 0) {
    return null;
  }

  const mainCategory = inferDeterministicMainCategory(primary);
  const subCategoryId = DEFAULT_SUBCATEGORY_BY_MAIN[mainCategory];

  let yieldValue: number | null = null;
  let yieldUnit = mainCategory === 'food' ? 'servings' : 'ml';
  const yieldLabel = primary.yieldText.trim();
  if (yieldLabel) {
    const numMatch = yieldLabel.match(/(\d+(?:[.,]\d+)?)/);
    if (numMatch) {
      const parsedVal = Number.parseFloat(numMatch[1].replace(',', '.'));
      if (Number.isFinite(parsedVal) && parsedVal > 0) {
        yieldValue = parsedVal;
      }
    }
    if (/\b(ml|milliliter)\b/i.test(yieldLabel)) yieldUnit = 'ml';
    else if (/\b(l|liter|litre|lít)\b/i.test(yieldLabel)) yieldUnit = 'l';
    else if (/\b(g|gram)\b/i.test(yieldLabel)) yieldUnit = 'g';
  }

  const prepTime = primary.prepTimeMinutes;
  const cookTime = primary.cookTimeMinutes;
  const totalTime =
    primary.totalTimeMinutes ??
    (prepTime !== null || cookTime !== null ? (prepTime ?? 0) + (cookTime ?? 0) : null);

  return {
    status: 'single_recipe',
    candidates: [],
    recipe: {
      vietnameseName: primary.name.trim() || webpage.pageTitle.trim(),
      originalName: primary.name.trim(),
      description: primary.description.trim(),
      sourceLanguage: (primary.language || webpage.htmlLang || '').trim(),
      cuisineOrigin: primary.cuisine.trim(),
      mainCategory,
      subCategoryId,
      categoryConfidence: 'medium',
      yieldValue,
      yieldUnit,
      yieldLabel,
      yieldConfidence: yieldLabel ? 'high' : 'low',
      preparationTime: prepTime,
      cookingTime: cookTime,
      totalTime,
      sourceAuthor: (primary.author || webpage.author || '').trim(),
      originalTitle: (primary.name || webpage.pageTitle || '').trim(),
      tips: '',
      cookingNotes: '',
      ingredientGroups: [],
      ingredients: primary.ingredients.map(parseIngredientLineDeterministic),
      steps: primary.instructions.map((st) => ({
        title: st.title || st.sectionName || '',
        description: st.text.trim(),
        duration: null,
        temperature: null,
        temperatureUnit: 'C',
        note: '',
        confidence: 'high',
      })),
    },
  };
}
