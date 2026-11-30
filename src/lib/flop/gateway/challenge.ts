// Before signing an enroll message, check that it is a message that may be signed (a defense against signing arbitrary strings).
// Do not rewrite the signing and verification lines, even in a refactor. If you change them, add a known-vector test (tests/).
import { GENESIS } from '../chain';

// The fixed sentence and Action name the devnet gateway's enrollment (docs/flop/endpoints.md). A gateway on another
// network has not published its text yet: until it is checked and added here, its messages are refused, as is any
// message whose Genesis is not the active network's (docs/flop/testnet.md).
const CHALLENGE_HEAD = 'api.flop.network wants you to enroll a FLOP devnet gateway key with your account:';
const CHALLENGE_KEYS = ['Action', 'Purpose', 'Genesis', 'Nonce', 'Issued At', 'Expiration Time'] as const;
const CHALLENGE_TTL_MAX_MS = 10 * 60 * 1000;
/** Tolerated clock skew of the device */
const CLOCK_SKEW_MS = 15 * 60 * 1000;

/**
 * Whether this is an enroll message that may be signed. A defense against signing arbitrary strings returned by the gateway.
 * Strictly check the shape (the real sample in docs/flop/endpoints.md):
 *   line 1 is a fixed sentence, line 2 is our own address, line 3 is blank, then known keys as `Key: value`, each exactly once.
 *   Action is flop-devnet-enroll, Genesis is devnet, Purpose is the one we requested, Nonce is the nonce of the response,
 *   Expiration Time is in the future within 10 minutes (up to 15 minutes of device clock skew is tolerated).
 */
export function isSafeChallenge(
  message: string,
  expect: { address: string; purpose?: string; nonce?: string; now?: number },
): boolean {
  if (message.length > 1024) return false;
  const lines = message.split('\n');
  if (lines[0] !== CHALLENGE_HEAD || lines[1] !== expect.address || lines[2] !== '') return false;
  const fields = new Map<string, string>();
  for (const line of lines.slice(3)) {
    const m = /^([A-Za-z ]+): (\S.*)$/.exec(line);
    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion -- capture groups 1 and 2 always exist when the regex matches (signing check: not rewritten in the refactor)
    if (!m || !(CHALLENGE_KEYS as readonly string[]).includes(m[1]!) || fields.has(m[1]!)) return false;
    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion -- same as above
    fields.set(m[1]!, m[2]!);
  }
  if (!/^flop-devnet-enroll\/v\d+$/.test(fields.get('Action') ?? '')) return false;
  // Do not sign a message for a chain other than devnet (different genesis)
  if (fields.get('Genesis') !== GENESIS) return false;
  if ((fields.get('Purpose') ?? undefined) !== expect.purpose) return false;
  const nonce = fields.get('Nonce') ?? '';
  if (!/^[0-9a-f]{64}$/.test(nonce) || (expect.nonce !== undefined && nonce !== expect.nonce)) return false;
  const now = expect.now ?? Date.now();
  const exp = Date.parse(fields.get('Expiration Time') ?? '');
  return Number.isFinite(exp) && exp > now - CLOCK_SKEW_MS && exp - now <= CHALLENGE_TTL_MAX_MS + CLOCK_SKEW_MS;
}
