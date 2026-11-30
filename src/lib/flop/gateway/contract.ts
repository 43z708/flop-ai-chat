// What FLOP's published API (openapi.json, version 2.0.0, read 2026-11-22) says a failed inference call can answer, next to what
// was actually seen, and how this site treats each. One place: tests/contract.test.ts checks that every entry has a treatment,
// that the treatment is what the code does, and that docs/flop/endpoints.md lists every entry.

/** The `error` codes the spec lists (CredentialReceiptError). It is the whole list: no other code is documented. */
export const SPEC_ERROR_CODES = [
  'api_key_required',
  'invalid_api_key',
  'api_key_expired',
  'api_key_revoked',
  'ephemeral_token_revoked',
  'ephemeral_session_expired',
  'invalid_request_id',
  'receipt_not_found',
] as const;
export type SpecErrorCode = (typeof SPEC_ERROR_CODES)[number];

/** The statuses `POST /chat/completions` documents besides 200, with the spec's own words */
export const SPEC_CHAT_STATUSES = {
  400: 'Invalid request (no description)',
  402: 'Payment required (no description)',
  404: 'Exact model slug is not advertised',
  429: 'Overloaded; includes Retry-After',
  503: 'Broker unavailable; includes Retry-After',
} as const;

/**
 * How a failure is treated:
 *  - 'confirm'   the credentials may be the problem: read /keys/me before saying anything about them (chat.errEnded, errKeyLost)
 *  - a key       the i18n key of the sentence shown
 *  - 'unused'    on a path this site does not call, so it cannot be an answer to a chat; it still falls to the default treatment
 */
export type Treatment = 'confirm' | 'unused' | `chat.${string}`;

export interface SpecCodeRow {
  /** The status the spec gives it, or the one the code is sent with in tests */
  status: number;
  treatment: Treatment;
  /** What the code is and why it is treated so */
  note: string;
}

export const SPEC_CODE_TREATMENT: Record<SpecErrorCode, SpecCodeRow> = {
  api_key_required: {
    status: 401,
    treatment: 'confirm',
    note: 'No credential was sent. This site always sends one, so credentials are checked.',
  },
  invalid_api_key: {
    status: 401,
    treatment: 'confirm',
    note: 'The gateway does not know the key: checked against /keys/me (errKeyLost if it is refused there too).',
  },
  api_key_expired: {
    status: 401,
    treatment: 'confirm',
    note: 'Expired credits: confirmed with /keys/me, then shown as ended (expired).',
  },
  api_key_revoked: {
    status: 401,
    treatment: 'confirm',
    note: 'Revoked credits: confirmed with /keys/me, then shown as ended.',
  },
  ephemeral_token_revoked: {
    status: 401,
    treatment: 'confirm',
    note: 'Child credentials are not used by this site; a stray one is handled as any credential problem.',
  },
  ephemeral_session_expired: {
    status: 401,
    treatment: 'confirm',
    note: 'Child credentials are not used by this site; a stray one is handled as any credential problem.',
  },
  invalid_request_id: {
    status: 400,
    treatment: 'chat.errBadRequest',
    note: 'Receipts are not read by this site. As a 400 on a chat it is the generic invalid-request sentence.',
  },
  receipt_not_found: {
    status: 404,
    treatment: 'chat.errNotListed',
    note: 'Receipts are not read by this site. As a 404 on a chat it is read as the model-not-advertised answer.',
  },
};

export interface ObservedRow {
  code: string;
  status: number;
  /** A message fragment that identifies it when the code is generic */
  message?: string;
  /** Where and when it was seen */
  source: string;
  treatment: Treatment;
}

/** Answers seen in practice that the spec does not list. They may disappear or change; the site matches on code and message text only. */
export const OBSERVED_TREATMENT: readonly ObservedRow[] = [
  {
    code: 'provider_error',
    status: 503,
    message: 'no valid miner-signed standing offer for consented channel opening',
    source: 'issue #395, 2026-11-20',
    treatment: 'chat.errRejected',
  },
  {
    code: 'overloaded',
    status: 503,
    message: 'BrokerOverloadedError: gateway channel pool is full',
    source: 'reported 2026-11-22',
    treatment: 'chat.errRejected',
  },
  {
    code: 'model_feed_unavailable',
    status: 503,
    message: 'TimeoutError: The operation was aborted due to timeout',
    source: 'issue #294, 2026-11-17',
    treatment: 'chat.errRejected',
  },
  {
    code: 'http_503',
    status: 503,
    message: "no admitted miner for model 'x' and budget",
    source: '2026-11-13 and 2026-11-20 (docs/flop/endpoints.md)',
    treatment: 'chat.errNoMiner',
  },
];

/** The treatment of each documented status when the body says nothing more specific (see classifySendError) */
export const CHAT_STATUS_TREATMENT: Record<keyof typeof SPEC_CHAT_STATUSES, Treatment> = {
  400: 'chat.errBadRequest',
  402: 'confirm',
  404: 'chat.errNotListed',
  429: 'chat.errOverloaded',
  503: 'chat.errRejected',
};
