// Public site information (author, source). UI text lives in src/i18n/ (en.ts, ja.ts).
export const REPO_URL = 'https://github.com/43z708/flop-ai-chat';
export const SITE_NAME = 'FLOP AI Chat';

/** The commit embedded at build time: the short form (7 characters) and a link to that commit (no link for 'dev') */
export function commitInfo(sha: string = __COMMIT_SHA__): { short: string; url: string | undefined } {
  const full = sha.trim();
  if (!/^[0-9a-f]{7,40}$/i.test(full)) return { short: 'dev', url: undefined };
  return { short: full.slice(0, 7), url: `${REPO_URL}/commit/${full}` };
}

/** Fired by the chat when a choice in the sidebar should close the phone drawer (scripts/app-shell.ts listens). */
export const CLOSE_SIDE_EVENT = 'flop-ai-chat:close-side';
