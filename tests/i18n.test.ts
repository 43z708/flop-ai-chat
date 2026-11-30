import { describe, expect, it } from 'vitest';
import { ui } from '../src/i18n/ui';

describe('i18n', () => {
  it('en and ja keys match and no text is empty', () => {
    expect(Object.keys(ui.ja).sort()).toEqual(Object.keys(ui.en).sort());
    for (const [locale, dict] of Object.entries(ui)) {
      for (const [k, v] of Object.entries(dict)) expect(v.trim(), `${locale}:${k}`).not.toBe('');
    }
  });

  it('the tagline keeps the unofficial wording beside it and never claims to be official', () => {
    expect(ui.en['chat.tagline']).toBe('Built for the FLOP ecosystem');
    expect(ui.ja['chat.tagline']).toBe('Built for the FLOP ecosystem');
    expect(ui.en['bench.unofficial']).toMatch(/Unofficial/);
    expect(ui.ja['bench.unofficial']).toMatch(/非公式/);
    expect(ui.en['chat.taglineLine']).toMatch(/unofficial/);
    expect(ui.ja['chat.taglineLine']).toMatch(/非公式/);
    expect(ui.en['brand.tag']).toBe('unofficial, by kiyocrypt');
  });

  // The wording must match what the code does (docs/security-model.md): the browser keeps a non-extractable login key,
  // never the secret key in a readable form; a passkey adds an encrypted copy; some data stays after logout.
  it('the login step names the login key, not the secret key, as what stays in the browser', () => {
    expect(ui.en['chat.keyStep.done']).toMatch(/login key/);
    expect(ui.en['chat.keyStep.done']).not.toMatch(/secret key/);
    expect(ui.ja['chat.keyStep.done']).toBe(
      'ログイン済みです。ログインの鍵はこのブラウザの中だけにあり、取り出せません。',
    );
  });

  it('the key promises state "never stored readable" unconditionally, with the passkey copy as an addition', () => {
    for (const k of ['guide.keys.1', 'acct.promise'] as const) {
      expect(ui.en[k], k).toMatch(/never stores it in a readable form/);
      expect(ui.en[k], k).toMatch(
        /If you set up a passkey, it also keeps an encrypted copy that only that passkey can open/,
      );
      expect(ui.en[k], k).not.toMatch(/Otherwise/);
      expect(ui.ja[k], k).toMatch(/読める形では保存しません。パスキーを設定した場合は/);
    }
  });

  it('the footer lists what stays after logout in both languages and says how to erase it', () => {
    expect(ui.en['footer.privacy']).toMatch(/passkey-encrypted key stay after you log out/);
    expect(ui.en['footer.privacy']).toMatch(/clear this site’s data/);
    expect(ui.ja['footer.privacy']).toMatch(/パスキーで暗号化した秘密鍵は、ログアウトしても残ります/);
    expect(ui.ja['footer.privacy']).toMatch(/このサイトのデータを削除/);
  });

  it('the memory-only login step says the secret key is held in this tab and when it goes, in both languages', () => {
    expect(ui.en['chat.keyStep.doneMemory']).toMatch(/only in this tab’s memory/);
    expect(ui.en['chat.keyStep.doneMemory']).toMatch(/log out, close the tab, or reload/);
    expect(ui.ja['chat.keyStep.doneMemory']).toMatch(/このタブのメモリにだけ持っています/);
    expect(ui.ja['chat.keyStep.doneMemory']).toMatch(/タブを閉じる・再読み込み/);
  });

  it('every text that promises a login key that can’t be exported says what a browser without that support does', () => {
    expect(ui.en['acct.promiseLogin']).toMatch(/tab’s memory/);
    expect(ui.ja['acct.promiseLogin']).toMatch(/タブのメモリ/);
    expect(ui.en['guide.keys.3']).toMatch(/tab’s memory/);
    expect(ui.ja['guide.keys.3']).toMatch(/タブのメモリ/);
    expect(ui.en['footer.privacy']).toMatch(/tab’s memory/);
    expect(ui.ja['footer.privacy']).toMatch(/タブのメモリ/);
  });

  it('the enroll uncertainty texts name what the 24-hour limit is about and when it started', () => {
    for (const k of ['chat.errSetupTimeout', 'chat.errSetupUnknown'] as const) {
      expect(ui.en[k], k).toMatch(/The 24-hour limit on your credits started when they were first issued\./);
      expect(ui.en[k], k).not.toMatch(/the first one/);
      expect(ui.ja[k], k).toMatch(/クレジットの 24 時間の期限は、最初に受け取った時点から数えています。/);
    }
  });
});
