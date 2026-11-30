// URLs that appear in the conversation. Used by tools/read-url.ts (URLs read_url may read) and components/Messages.tsx (whether a link in an answer may be made clickable).
// ChatApp imports this, so it must not load heavy libraries (the AI SDK and the like).

/** https URLs in the user's messages (never send to URLs the model picked on its own; prevents exfiltration) */
export function userUrls(texts: string[]): Set<string> {
  const out = new Set<string>();
  // Pick up only ASCII characters valid in a URL (stop at following Japanese text or full-width punctuation). Parentheses are kept (e.g. Wikipedia's "Python_(programming_language)").
  // Strip trailing punctuation and an unmatched closing parenthesis (the outer one in "(https://…)")
  for (const t of texts)
    for (const m of t.matchAll(/https:\/\/[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]+/g)) {
      let u = m[0];
      for (;;) {
        const before = u;
        u = u.replace(/[.,;:!?']+$/, '');
        if (u.endsWith(')') && (u.match(/\(/g)?.length ?? 0) < (u.match(/\)/g)?.length ?? 0)) u = u.slice(0, -1);
        if (u === before) break;
      }
      out.add(normalizeUrl(u) ?? u);
    }
  return out;
}

/** Normalization for comparison (undefined if unparseable) */
export function normalizeUrl(u: string): string | undefined {
  try {
    return new URL(u).toString();
  } catch {
    return undefined;
  }
}

/**
 * URLs that may become clickable links in an answer with tools: URLs the user wrote in the conversation, and URLs in the results the tools returned for that answer.
 * Any other link may have been built by the model from an instruction hidden in a tool result (to send conversation content out in the query), so it is shown as plain text
 */
export function trustedLinks(userTexts: string[], hits: string[]): Set<string> {
  const out = new Set<string>();
  for (const u of [...userUrls(userTexts), ...hits]) {
    const n = normalizeUrl(u);
    if (n) out.add(n);
  }
  return out;
}
