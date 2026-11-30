// Entry point for UI text. The text itself lives in en.ts and ja.ts (keys must match; the type and tests/i18n.test.ts check this).
import { en, type UiKey } from './en';
import { ja } from './ja';

export type { UiKey };
export const locales = ['en', 'ja'] as const;
export type Locale = (typeof locales)[number];
export const defaultLocale: Locale = 'en';

/** {netname} and {Netname} are replaced with the value of the key net.name (the network name). To switch to testnet, change only net.name */
function withNetName(dict: Record<UiKey, string>): Record<UiKey, string> {
  const name = dict['net.name'];
  const cap = name.charAt(0).toUpperCase() + name.slice(1);
  return Object.fromEntries(
    Object.entries(dict).map(([k, v]) => [k, v.replaceAll('{netname}', name).replaceAll('{Netname}', cap)]),
  ) as Record<UiKey, string>;
}

export const ui: Record<Locale, Record<UiKey, string>> = { en: withNetName(en), ja: withNetName(ja) };

export function t(locale: Locale, key: UiKey): string {
  return ui[locale][key];
}

/** Text passed to client JS (id.* / acct.* / chat.* / faucet.* / net.* / copied) */
export function clientStrings(locale: Locale): Record<string, string> {
  return Object.fromEntries(
    Object.entries(ui[locale]).filter(([k]) => /^(id|acct|chat|faucet|net)\.|^copied$/.test(k)),
  );
}

export function localePath(locale: Locale, path = '/'): string {
  return locale === defaultLocale ? path : `/${locale}${path}`;
}
