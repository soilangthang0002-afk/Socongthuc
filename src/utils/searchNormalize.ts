/**
 * Normalizes Vietnamese and Czech text for offline search without mutating stored data.
 * Handles NFC/NFD Unicode equivalence, case folding, whitespace collapsing,
 * Vietnamese đ/Đ + tone/diacritic marks, and Czech diacritics (č, ř, ž, š, ě, ů, ý, á, í, é, ú, ň, ť, ď).
 */
export function normalizeForSearch(input: string): string {
  if (!input) return '';
  return input
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'd')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

export function matchesSearchQuery(haystackParts: Array<string | undefined | null>, query: string): boolean {
  const normalizedQuery = normalizeForSearch(query);
  if (!normalizedQuery) return true;

  const tokens = normalizedQuery.split(' ').filter(Boolean);
  if (tokens.length === 0) return true;

  const combined = normalizeForSearch(haystackParts.filter(Boolean).join(' '));
  return tokens.every((token) => combined.includes(token));
}
