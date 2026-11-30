// Short display formats: abbreviated addresses and time of day (hours and minutes).
/** Abbreviate an SS58 address to the first 5 and last 4 characters */
export const shortAddress = (a: string) => `${a.slice(0, 5)}…${a.slice(-4)}`;

/** Format a time as the short form (hours and minutes) of the given locale */
export const shortTime = (locale: string, at: number) =>
  new Intl.DateTimeFormat(locale, { timeStyle: 'short' }).format(at);

/** A date and time in the given locale (for a moment that may be days ago) */
export const dateTime = (locale: string, at: number) =>
  new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(at);

/** How long ago, in the largest whole unit that fits: "3 days" or "5 hours" (minutes below an hour). Never negative. */
export function agoText(ms: number, locale: string): string {
  const fmt = (n: number, unit: 'day' | 'hour' | 'minute') =>
    new Intl.NumberFormat(locale, { style: 'unit', unit, unitDisplay: 'long' }).format(n);
  const min = Math.max(1, Math.floor(ms / 60_000));
  if (min >= 24 * 60) return fmt(Math.floor(min / (24 * 60)), 'day');
  if (min >= 60) return fmt(Math.floor(min / 60), 'hour');
  return fmt(min, 'minute');
}
