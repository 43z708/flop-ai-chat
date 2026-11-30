// FLOP's published API says which failures a chat call can answer. Every one of them, and every failure seen in practice,
// must have a decided treatment that the code really applies and that the docs name (docs/flop/endpoints.md).
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  CHAT_STATUS_TREATMENT,
  OBSERVED_TREATMENT,
  SPEC_CHAT_STATUSES,
  SPEC_CODE_TREATMENT,
  SPEC_ERROR_CODES,
  type Treatment,
} from '../src/lib/flop/gateway/contract';
import { GatewayError } from '../src/lib/flop/gateway';
import { classifySendError } from '../src/chat/send-failure';
import { en } from '../src/i18n/en';
import { ja } from '../src/i18n/ja';

const docs = readFileSync('docs/flop/endpoints.md', 'utf8');
// The committed snapshot of the spec (scripts/check-upstream-api.mjs keeps it current, and fails daily when FLOP changes it)
const snapshot = JSON.parse(readFileSync('docs/flop/openapi-snapshot.json', 'utf8')) as {
  spec: {
    errors: { codes: string[] };
    operations: Record<string, { responses: Record<string, unknown> }>;
  };
};

const treatmentOf = (e: GatewayError): Treatment | 'other' => {
  const c = classifySendError(e, 0);
  return c === 'confirm' ? 'confirm' : (c.key as Treatment);
};

describe('the spec’s list is the list in the code', () => {
  it('the error codes are exactly those of the committed snapshot of openapi.json', () => {
    expect([...SPEC_ERROR_CODES].sort()).toEqual([...snapshot.spec.errors.codes].sort());
  });
  it('the documented chat statuses are exactly those of the last snapshot (besides 200)', () => {
    const fromSpec = Object.keys(snapshot.spec.operations['POST /chat/completions']!.responses).filter(
      (s) => s !== '200',
    );
    expect(Object.keys(SPEC_CHAT_STATUSES).sort()).toEqual(fromSpec.sort());
  });
});

describe('every spec code and status has a decided treatment, and the code applies it', () => {
  it.each(SPEC_ERROR_CODES)('code %s', (code) => {
    const row = SPEC_CODE_TREATMENT[code];
    expect(row.note.length).toBeGreaterThan(10);
    const got = treatmentOf(new GatewayError(row.status, code, 'x'));
    expect(got).toBe(row.treatment === 'unused' ? 'confirm' : row.treatment);
  });
  it.each(Object.keys(SPEC_CHAT_STATUSES))('status %s', (status) => {
    const n = Number(status) as keyof typeof SPEC_CHAT_STATUSES;
    const message = n === 429 ? 'Overloaded' : 'x';
    expect(treatmentOf(new GatewayError(n, `http_${n}`, message))).toBe(CHAT_STATUS_TREATMENT[n]);
  });
  it.each(OBSERVED_TREATMENT.map((r) => [r.code, r] as const))('seen in practice: %s', (_code, row) => {
    expect(treatmentOf(new GatewayError(row.status, row.code, row.message ?? ''))).toBe(row.treatment);
  });
});

describe('the docs name every row and every sentence used', () => {
  const rows = [
    ...SPEC_ERROR_CODES,
    ...Object.keys(SPEC_CHAT_STATUSES).map((s) => `| ${s} |`),
    ...OBSERVED_TREATMENT.map((r) => r.code),
  ];
  it.each(rows)('docs/flop/endpoints.md mentions %s', (name) => {
    expect(docs).toContain(name);
  });
  it('and every i18n key a treatment uses, in en and ja', () => {
    const keys = new Set<string>();
    for (const t of [
      ...Object.values(SPEC_CODE_TREATMENT).map((r) => r.treatment),
      ...Object.values(CHAT_STATUS_TREATMENT),
      ...OBSERVED_TREATMENT.map((r) => r.treatment),
    ])
      if (t.startsWith('chat.')) keys.add(t);
    for (const k of keys) {
      expect(docs, k).toContain(k);
      expect(k in en, `en ${k}`).toBe(true);
      expect(k in ja, `ja ${k}`).toBe(true);
    }
  });
});
