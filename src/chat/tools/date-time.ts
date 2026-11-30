// date_time (Intl only; no network).
import { tool } from 'ai';
import { z } from './schema';
import { ToolRefusal } from './errors';
import type { ToolContext } from './types';

export function dateTime(opts: { now: Date; timeZone?: string; addDays?: number; locale: 'en' | 'ja' }) {
  // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing -- an empty string must fall back to the local time zone too
  const timeZone = opts.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone;
  try {
    new Intl.DateTimeFormat('en', { timeZone });
  } catch {
    throw new ToolRefusal(
      `Unknown time zone "${timeZone}". Use an IANA name such as Asia/Tokyo or America/New_York.`,
      'bad_input',
    );
  }
  const d = new Date(opts.now.getTime() + (opts.addDays ?? 0) * 86_400_000);
  const fmt = (o: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat(opts.locale === 'ja' ? 'ja-JP' : 'en-US', { timeZone, ...o }).format(d);
  return {
    timeZone,
    date: fmt({ dateStyle: 'full' }),
    time: fmt({ timeStyle: 'short' }),
    iso: d.toISOString(),
    addDays: opts.addDays ?? 0,
  };
}

export const dateTimeTool = (ctx: ToolContext) =>
  tool({
    description:
      'Get the current date, weekday and time, optionally in another time zone or a number of days from now (negative for the past).',
    inputSchema: z.object({
      timezone: z
        .string()
        .max(60)
        .optional()
        .describe('IANA time zone such as Asia/Tokyo or America/New_York. Default: the user’s time zone'),
      add_days: z.number().int().min(-36500).max(36500).optional(),
    }),
    execute: async ({ timezone, add_days }, { toolCallId }) =>
      ctx.traced(
        toolCallId,
        'date_time',
        [timezone, add_days ? `${add_days > 0 ? '+' : ''}${add_days}d` : ''].filter(Boolean).join(' '),
        () =>
          Promise.resolve({
            value: dateTime({ now: ctx.now(), timeZone: timezone, addDays: add_days, locale: ctx.locale }),
          }),
      ),
  });
