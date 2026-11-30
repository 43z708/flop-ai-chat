// Helpers for treating external text as a string (strip tags, truncate, let only https URLs through).

/** Strip tags and restore only the common entity references (the result is treated as a string and never rendered as HTML) */
export function plainText(s: string): string {
  return s
    .replace(/<[^>]*>/g, '')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

export const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
/** Let only https URLs through (to show them as links) */
export const safeUrl = (u: unknown): string | undefined => {
  if (typeof u !== 'string') return;
  try {
    const x = new URL(u);
    return x.protocol === 'https:' ? x.toString() : undefined;
  } catch {
    return;
  }
};
