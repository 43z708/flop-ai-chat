import { afterEach, describe, expect, it, vi } from 'vitest';
import { PasskeyError, registerPasskey } from '../src/lib/flop/passkey';
import { commitInfo, REPO_URL } from '../src/lib/site';

// The authenticator is fake. It records only the options passed to create / get (it never reaches IndexedDB: it returns no PRF result, so the flow stops midway)
function fakeCredential(enabled: boolean) {
  return {
    rawId: new Uint8Array([1, 2, 3]).buffer,
    getClientExtensionResults: () => ({ prf: { enabled } }),
  };
}

describe('passkey registration', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('the registered name is "FLOP AI Chat (unofficial)". Passes no rp.id / rpId to create / get (so it is not widened to kiyo-tech.com later)', async () => {
    const create = vi.fn(async () => fakeCredential(true));
    const get = vi.fn(async () => fakeCredential(true));
    vi.stubGlobal('PublicKeyCredential', class {});
    vi.stubGlobal('navigator', { credentials: { create, get } });

    await expect(registerPasskey(new Uint8Array(32).fill(1), 'FLOP AI Chat 5Abcd…wxyz')).rejects.toBeInstanceOf(
      PasskeyError,
    );

    expect(create).toHaveBeenCalledTimes(1);
    expect(get).toHaveBeenCalledTimes(1);
    const createOpts = (create.mock.calls[0] as unknown as [{ publicKey: { rp: Record<string, unknown> } }])[0]
      .publicKey;
    expect(createOpts.rp).toEqual({ name: 'FLOP AI Chat (unofficial)' });
    expect('id' in createOpts.rp).toBe(false);
    const getOpts = (get.mock.calls[0] as unknown as [{ publicKey: Record<string, unknown> }])[0].publicKey;
    expect('rpId' in getOpts).toBe(false);
  });
});

describe('footer commit', () => {
  it('the short form is 7 characters and links to that commit; dev and invalid values get no link', () => {
    const sha = '0123456789abcdef0123456789abcdef01234567';
    expect(commitInfo(sha)).toEqual({ short: '0123456', url: `${REPO_URL}/commit/${sha}` });
    expect(commitInfo('dev')).toEqual({ short: 'dev', url: undefined });
    expect(commitInfo('"><script>')).toEqual({ short: 'dev', url: undefined });
  });
});
