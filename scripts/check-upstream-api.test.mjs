// Unit tests for check-upstream-api.mjs (fixtures only; nothing is fetched). Run: node --test scripts/*.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { diff, extract, fetchSpec, main, normalizeSchema, report } from './check-upstream-api.mjs';

/** A small spec shaped like FLOP's: refs, an enum of codes, a oneOf with a const, a response by reference */
const spec = () => ({
  info: { version: '2.0.0' },
  paths: {
    '/chat/completions': {
      post: {
        requestBody: { content: { 'application/json': { schema: { $ref: '#/components/schemas/Req' } } } },
        responses: {
          200: { description: 'ok' },
          400: { $ref: '#/components/responses/BadRequest' },
          429: { description: 'Overloaded; includes Retry-After' },
        },
      },
    },
    '/keys/me': { get: { responses: { 200: { description: 'quota' }, 401: { description: 'bad credential' } } } },
    '/connect/options': { get: { responses: { 200: { description: 'not used by the site' } } } },
  },
  components: {
    responses: {
      BadRequest: {
        description: 'Invalid request',
        content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } },
      },
    },
    schemas: {
      Req: {
        type: 'object',
        required: ['model', 'messages'],
        properties: { model: { type: 'string' }, messages: { type: 'array', items: { type: 'object' } } },
      },
      ErrorResponse: {
        type: 'object',
        required: ['error', 'message'],
        properties: { error: { type: 'string' }, message: { type: 'string' } },
      },
      ChatCompletionStreamError: {
        type: 'object',
        required: ['error'],
        properties: {
          error: {
            oneOf: [
              { type: 'object', properties: { code: { type: 'string' } } },
              { type: 'string', const: 'ephemeral_session_expired' },
            ],
          },
          retry_after: { type: 'integer' },
        },
      },
      CredentialReceiptError: {
        type: 'object',
        properties: { error: { type: 'string', enum: ['invalid_api_key', 'api_key_expired'] } },
      },
      Loop: { type: 'object', properties: { next: { $ref: '#/components/schemas/Loop' } } },
    },
  },
});

test('extract keeps only the paths the site uses, resolves references, and lists the error codes', () => {
  const e = extract(spec());
  assert.equal(e.info.version, '2.0.0');
  assert.deepEqual(e.paths, ['/chat/completions', '/connect/options', '/keys/me']);
  assert.deepEqual(Object.keys(e.operations), ['POST /chat/completions', 'GET /keys/me']);
  const r = e.operations['POST /chat/completions'].responses;
  assert.equal(r['429'].description, 'Overloaded; includes Retry-After');
  assert.equal(r['400'].description, 'Invalid request');
  assert.deepEqual(r['400'].schema.required, ['error', 'message']);
  assert.deepEqual(e.operations['POST /chat/completions'].request.required, ['messages', 'model']);
  assert.deepEqual(e.errors.codes, ['api_key_expired', 'ephemeral_session_expired', 'invalid_api_key']);
});

test('a reference that loops is cut, not followed forever', () => {
  const s = spec();
  const n = normalizeSchema(s, { $ref: '#/components/schemas/Loop' });
  assert.deepEqual(n.properties.next, { $ref: 'Loop' });
});

test('the same spec gives no difference, whatever the order of keys, codes or required', () => {
  const a = spec();
  const b = spec();
  b.components.schemas.Req.required = ['messages', 'model'];
  b.components.schemas.CredentialReceiptError.properties.error.enum.reverse();
  assert.equal(diff(extract(a), extract(b)).same, true);
});

test('a changed description, a new status and a removed code are reported as changed, added and removed', () => {
  const before = extract(spec());
  const s = spec();
  s.paths['/chat/completions'].post.responses[429].description = 'Rate limited';
  s.paths['/chat/completions'].post.responses[504] = { description: 'Gateway timeout' };
  s.components.schemas.CredentialReceiptError.properties.error.enum = ['invalid_api_key'];
  const d = diff(before, extract(s));
  assert.equal(d.same, false);
  assert.ok(d.changed.some((l) => l.includes('POST /chat/completions.responses.429.description')));
  assert.ok(d.added.some((l) => l.includes('responses.504.description')));
  assert.ok(d.changed.some((l) => l.includes('errors.types.CredentialReceiptError') && l.includes('api_key_expired')));
  assert.ok(d.changed.some((l) => l.startsWith('errors.codes')));
  const text = report(d);
  assert.match(text, /Added \(/);
  assert.match(text, /Changed \(/);
  assert.match(report(d, { markdown: true }), /^## /);
});

test('a new path is reported (the list of paths is part of the snapshot)', () => {
  const s = spec();
  s.paths['/models'] = { get: { responses: { 200: { description: 'list' } } } };
  const d = diff(extract(spec()), extract(s));
  assert.ok(d.added.some((l) => l.includes('GET /models')));
  assert.ok(d.changed.some((l) => l.startsWith('paths')));
});

test('fetchSpec says "unknown" for a failed request, a 5xx, a non-JSON body, and a body that is not a spec', async () => {
  const res = (status, body) => () => Promise.resolve(new Response(body, { status }));
  assert.ok('unknown' in (await fetchSpec('x', () => Promise.reject(new Error('offline')))));
  assert.ok('unknown' in (await fetchSpec('x', res(503, '{}'))));
  assert.ok('unknown' in (await fetchSpec('x', res(200, '<html>'))));
  assert.ok('unknown' in (await fetchSpec('x', res(200, '{"a":1}'))));
  assert.ok('spec' in (await fetchSpec('x', res(200, JSON.stringify(spec())))));
});

test('main: exit 0 with a warning when the spec cannot be read, 1 on a difference, 0 when equal, and --update writes the snapshot', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'upstream-api-'));
  try {
    const snap = join(dir, 'snap.json');
    const summary = join(dir, 'summary.md');
    const logs = [];
    const io = (fetch) => ({
      fetch,
      out: (s) => logs.push(s),
      warn: (s) => logs.push(s),
      now: () => new Date('2026-11-22T00:00:00Z'),
    });
    const ok = () => Promise.resolve(new Response(JSON.stringify(spec())));
    // Without a snapshot it fails and asks for --update
    assert.equal(await main(['--snapshot', snap], io(ok)), 1);
    assert.equal(await main(['--snapshot', snap, '--update'], io(ok)), 0);
    assert.equal(JSON.parse(readFileSync(snap, 'utf8')).checkedAt, '2026-11-22T00:00:00.000Z');
    assert.equal(await main(['--snapshot', snap], io(ok)), 0);
    // Upstream is down: unknown, not a failure
    const down = () => Promise.resolve(new Response('bad gateway', { status: 502 }));
    assert.equal(await main(['--snapshot', snap, '--summary', summary], io(down)), 0);
    assert.match(logs.join('\n'), /UNKNOWN/);
    assert.match(readFileSync(summary, 'utf8'), /unknown/);
    // A change: exit 1 and the report goes to the job summary
    const s = spec();
    s.paths['/chat/completions'].post.responses[429].description = 'Rate limited';
    const changed = () => Promise.resolve(new Response(JSON.stringify(s)));
    writeFileSync(summary, '');
    assert.equal(await main(['--snapshot', snap, '--summary', summary], io(changed)), 1);
    assert.match(readFileSync(summary, 'utf8'), /responses\.429\.description/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the committed snapshot has the parts the site relies on', () => {
  const snap = JSON.parse(readFileSync(new URL('../docs/flop/openapi-snapshot.json', import.meta.url), 'utf8'));
  assert.ok(snap.checkedAt);
  assert.ok(snap.spec.operations['POST /chat/completions'].responses['429']);
  assert.ok(snap.spec.errors.codes.includes('invalid_api_key'));
});
