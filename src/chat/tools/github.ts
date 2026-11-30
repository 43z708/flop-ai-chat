// github_search (GitHub public information; searches without a key are limited to 10 per minute per IP).
import { tool } from 'ai';
import { z } from './schema';
import { getJSON } from './http';
import { MAX_RESULTS, SNIPPET_CHARS } from './limits';
import { clip, plainText, safeUrl } from './text';
import type { ToolContext } from './types';

export async function githubSearch(
  query: string,
  kind: 'repositories' | 'issues',
  fetchImpl: typeof fetch,
  signal?: AbortSignal,
) {
  const q = new URLSearchParams({ q: query, per_page: String(MAX_RESULTS) });
  const b = await getJSON<{
    items?: Array<{
      full_name?: string;
      title?: string;
      html_url?: string;
      description?: string | null;
      stargazers_count?: number;
      state?: string;
      updated_at?: string;
    }>;
  }>(`https://api.github.com/search/${kind}?${q}`, fetchImpl, signal);
  return (b.items ?? []).flatMap((x) => {
    const url = safeUrl(x.html_url);
    if (!url) return [];
    const title = clip(plainText(x.full_name ?? x.title ?? ''), 120);
    const meta = kind === 'repositories' ? `★${x.stargazers_count ?? 0}` : (x.state ?? '');
    return [
      {
        title,
        url,
        snippet: clip(`${meta} ${plainText(x.description ?? '')} (updated ${x.updated_at ?? '?'})`, SNIPPET_CHARS),
      },
    ];
  });
}

export const githubSearchTool = (ctx: ToolContext) =>
  tool({
    description:
      'Search public GitHub repositories or issues (for example "flop-labs" or "repo:flop-labs/network enrollment").',
    inputSchema: z.object({ query: z.string().min(1).max(200), kind: z.enum(['repositories', 'issues']).optional() }),
    execute: async ({ query, kind }, { toolCallId }) =>
      ctx.traced(toolCallId, 'github_search', query, async () => {
        const results = await githubSearch(query, kind ?? 'repositories', ctx.fetchImpl, ctx.signal);
        return { value: { results }, hits: results.map((r) => ({ title: r.title, url: r.url })) };
      }),
  });
