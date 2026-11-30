#!/usr/bin/env node
// Compares FLOP's published API (openapi.json) with the committed snapshot, for the parts this site uses (no dependencies, GET only).
//   - info.version and the list of paths
//   - the operations of /chat/completions, /enroll/wallet*, /keys/me* and /models*: parameters, request body, every response
//     code with its description, and the response bodies (schemas written out, $ref resolved)
//   - the error types (ErrorResponse, ChatCompletionStreamError, CredentialReceiptError) and the error codes they list
// A difference is printed in a form a person can read (added / removed / changed) and exits 1.
// If the spec cannot be fetched (network failure, 5xx, not JSON) it says "unknown", warns, and exits 0: an outage upstream must
// not turn a CI run red. It is NOT part of ./scripts/verify.sh for the same reason: an unrelated pull request must not fail
// because FLOP changed something. It runs daily in .github/workflows/upstream-api.yml and by hand before touching the gateway code.
// Usage:
//   node scripts/check-upstream-api.mjs                 compare with docs/flop/openapi-snapshot.json
//   node scripts/check-upstream-api.mjs --update        rewrite the snapshot (then update docs/flop/endpoints.md, "Failed inference calls")
//   --summary <file>   also append the report as Markdown to <file> (the job summary of GitHub Actions)
//   --snapshot <file>  use another snapshot file   --url <url>   read another spec
import { readFileSync, writeFileSync, appendFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// The active network's gateway (testnet since 2026-11-26; its spec matched devnet's snapshot that day)
export const SPEC_URL = 'https://gateway.testnet.flop.network/openapi.json';
export const SNAPSHOT_PATH = 'docs/flop/openapi-snapshot.json';
const TIMEOUT_MS = 20_000;

/** The paths this site uses (or may soon use): enroll, credits, models and the chat call */
const USED_PATH = /^\/(chat\/completions|enroll\/wallet(\/.*)?|keys\/me(\/.*)?|models(\/.*)?)$/;
const ERROR_SCHEMAS = ['ErrorResponse', 'ChatCompletionStreamError', 'CredentialReceiptError'];
const METHODS = ['get', 'post', 'put', 'patch', 'delete'];

const isObject = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Follow a local `#/components/...` reference. Returns undefined for anything else. */
function deref(spec, ref) {
  if (typeof ref !== 'string' || !ref.startsWith('#/')) return undefined;
  let node = spec;
  for (const part of ref.slice(2).split('/')) {
    if (!isObject(node)) return undefined;
    node = node[part.replace(/~1/g, '/').replace(/~0/g, '~')];
  }
  return node;
}

/**
 * A schema written out with its references resolved, and without prose (descriptions change often and say nothing about the
 * shape). A reference that leads back to itself is kept as `{ $ref: name }`.
 */
export function normalizeSchema(spec, node, seen = []) {
  if (!isObject(node)) return node;
  if (typeof node.$ref === 'string') {
    if (seen.includes(node.$ref)) return { $ref: node.$ref.split('/').at(-1) };
    return normalizeSchema(spec, deref(spec, node.$ref), [...seen, node.$ref]);
  }
  const out = {};
  for (const key of [
    'type',
    'format',
    'pattern',
    'const',
    'minimum',
    'maximum',
    'minLength',
    'maxLength',
    'nullable',
    'additionalProperties',
  ]) {
    if (node[key] !== undefined) out[key] = isObject(node[key]) ? normalizeSchema(spec, node[key], seen) : node[key];
  }
  if (Array.isArray(node.enum)) out.enum = [...node.enum].map(String).sort();
  if (Array.isArray(node.required)) out.required = [...node.required].sort();
  if (isObject(node.properties)) {
    out.properties = {};
    for (const k of Object.keys(node.properties).sort())
      out.properties[k] = normalizeSchema(spec, node.properties[k], seen);
  }
  if (node.items !== undefined) out.items = normalizeSchema(spec, node.items, seen);
  for (const key of ['oneOf', 'anyOf', 'allOf']) {
    if (Array.isArray(node[key])) out[key] = node[key].map((n) => normalizeSchema(spec, n, seen));
  }
  if (isObject(node.dependentRequired)) out.dependentRequired = node.dependentRequired;
  return out;
}

const jsonSchemaOf = (spec, content) => {
  const media = isObject(content) ? (content['application/json'] ?? Object.values(content)[0]) : undefined;
  return isObject(media) && media.schema !== undefined ? normalizeSchema(spec, media.schema) : undefined;
};

/** What this site needs from the spec, as plain sorted data (so a diff of two of them is a diff of meaning) */
export function extract(spec) {
  const paths = isObject(spec.paths) ? Object.keys(spec.paths).sort() : [];
  const operations = {};
  for (const path of paths) {
    if (!USED_PATH.test(path)) continue;
    for (const method of METHODS) {
      const op = spec.paths[path]?.[method];
      if (!isObject(op)) continue;
      const responses = {};
      for (const [code, raw] of Object.entries(isObject(op.responses) ? op.responses : {}).sort(([a], [b]) =>
        a.localeCompare(b),
      )) {
        const r = typeof raw?.$ref === 'string' ? (deref(spec, raw.$ref) ?? {}) : raw;
        const entry = { description: typeof r?.description === 'string' ? r.description.trim() : null };
        const schema = jsonSchemaOf(spec, r?.content);
        if (schema !== undefined) entry.schema = schema;
        if (typeof raw?.$ref === 'string') entry.ref = raw.$ref.split('/').at(-1);
        responses[code] = entry;
      }
      const parameters = (Array.isArray(op.parameters) ? op.parameters : [])
        .map((p) => (typeof p.$ref === 'string' ? (deref(spec, p.$ref) ?? p) : p))
        .map((p) => ({
          name: p.name,
          in: p.in,
          required: p.required === true,
          schema: normalizeSchema(spec, p.schema),
        }))
        .sort((a, b) => `${a.in}:${a.name}`.localeCompare(`${b.in}:${b.name}`));
      const request = jsonSchemaOf(spec, op.requestBody?.content);
      operations[`${method.toUpperCase()} ${path}`] = {
        ...(parameters.length > 0 ? { parameters } : {}),
        ...(request !== undefined ? { request } : {}),
        responses,
      };
    }
  }
  const schemas = spec.components?.schemas ?? {};
  const errorTypes = {};
  for (const name of ERROR_SCHEMAS)
    if (schemas[name] !== undefined) errorTypes[name] = normalizeSchema(spec, schemas[name]);
  // The `error` codes that the spec lists, wherever it lists them
  const codes = new Set();
  for (const schema of Object.values(errorTypes)) {
    const e = schema?.properties?.error;
    for (const v of e?.enum ?? []) codes.add(v);
    for (const v of e?.oneOf ?? []) if (typeof v?.const === 'string') codes.add(v.const);
  }
  return {
    info: { version: spec.info?.version ?? null },
    paths,
    operations,
    errors: { types: errorTypes, codes: [...codes].sort() },
  };
}

/** Every leaf of a value as `path -> text`, in a form where order does not matter for primitives lists */
export function flatten(value, prefix = '', out = {}) {
  if (Array.isArray(value)) {
    if (value.every((v) => !isObject(v) && !Array.isArray(v))) out[prefix] = JSON.stringify(value);
    else value.forEach((v, i) => flatten(v, `${prefix}[${i}]`, out));
  } else if (isObject(value)) {
    const keys = Object.keys(value);
    if (keys.length === 0) out[prefix] = '{}';
    for (const k of keys) flatten(value[k], prefix === '' ? k : `${prefix}.${k}`, out);
  } else out[prefix] = JSON.stringify(value);
  return out;
}

/** What was added, removed or changed between two extracted specs */
export function diff(before, after) {
  const a = flatten(before);
  const b = flatten(after);
  const added = [];
  const removed = [];
  const changed = [];
  for (const k of Object.keys(b)) {
    if (!(k in a)) added.push(`${k} = ${b[k]}`);
    else if (a[k] !== b[k]) changed.push(`${k}: ${a[k]} -> ${b[k]}`);
  }
  for (const k of Object.keys(a)) if (!(k in b)) removed.push(`${k} = ${a[k]}`);
  return { added, removed, changed, same: added.length + removed.length + changed.length === 0 };
}

/** The report as text (or Markdown for a job summary) */
export function report(d, { markdown = false, snapshotAt = null } = {}) {
  const lines = [];
  const title = "FLOP's API spec differs from the committed snapshot";
  lines.push(markdown ? `## ${title}` : title);
  if (snapshotAt) lines.push(markdown ? `Snapshot taken: ${snapshotAt}` : `(snapshot taken ${snapshotAt})`);
  for (const [label, items] of [
    ['Added', d.added],
    ['Removed', d.removed],
    ['Changed', d.changed],
  ]) {
    if (items.length === 0) continue;
    lines.push('', markdown ? `### ${label} (${items.length})` : `${label} (${items.length}):`);
    for (const item of items) lines.push(markdown ? `- \`${item.replace(/`/g, "'")}\`` : `  ${item}`);
  }
  lines.push(
    '',
    'Next: read the new description at https://api.flop.network/docs, update the table "Failed inference calls" in docs/flop/endpoints.md and src/lib/flop/gateway/contract.ts, then run `node scripts/check-upstream-api.mjs --update`.',
  );
  return lines.join('\n');
}

/** Fetch and parse the spec. { spec } or { unknown: reason } (never throws) */
export async function fetchSpec(url, fetchImpl = fetch) {
  try {
    const res = await fetchImpl(url, {
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { accept: 'application/json' },
    });
    if (!res.ok) return { unknown: `HTTP ${res.status}` };
    const spec = JSON.parse(await res.text());
    if (!isObject(spec) || !isObject(spec.paths)) return { unknown: 'the body is not an OpenAPI document' };
    return { spec };
  } catch (e) {
    return { unknown: e instanceof Error ? e.message : String(e) };
  }
}

function parseArgs(argv) {
  const o = { update: false, summary: null, snapshot: SNAPSHOT_PATH, url: SPEC_URL };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--update') o.update = true;
    else if (a === '--summary') o.summary = argv[++i];
    else if (a === '--snapshot') o.snapshot = argv[++i];
    else if (a === '--url') o.url = argv[++i];
    else throw new Error(`unknown argument: ${a}`);
  }
  return o;
}

/** The whole command. Returns the exit code. `io` is for tests. */
export async function main(argv, io = {}) {
  const out = io.out ?? ((s) => console.log(s));
  const warn = io.warn ?? ((s) => console.error(s));
  const o = parseArgs(argv);
  const got = await fetchSpec(o.url, io.fetch);
  if ('unknown' in got) {
    warn(
      `warning: could not read ${o.url} (${got.unknown}). The state of the spec is UNKNOWN; nothing was compared. Not a failure.`,
    );
    if (o.summary)
      appendFileSync(
        o.summary,
        `## FLOP API spec: unknown\nCould not read the spec (${got.unknown}). Nothing was compared.\n`,
      );
    return 0;
  }
  const now = extract(got.spec);
  if (o.update) {
    const snap = { checkedAt: (io.now ?? (() => new Date()))().toISOString(), source: o.url, spec: now };
    writeFileSync(o.snapshot, `${JSON.stringify(snap, null, 2)}\n`);
    out(`snapshot written: ${o.snapshot} (version ${now.info.version}, ${now.paths.length} paths)`);
    return 0;
  }
  if (!existsSync(o.snapshot)) {
    warn(`error: no snapshot at ${o.snapshot}. Create it with --update.`);
    return 1;
  }
  const snap = JSON.parse(readFileSync(o.snapshot, 'utf8'));
  const d = diff(snap.spec, now);
  if (d.same) {
    out(`FLOP API spec: no change (version ${now.info.version}, snapshot taken ${snap.checkedAt})`);
    return 0;
  }
  out(report(d, { snapshotAt: snap.checkedAt }));
  if (o.summary) appendFileSync(o.summary, `${report(d, { markdown: true, snapshotAt: snap.checkedAt })}\n`);
  return 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2)).catch((e) => {
    console.error(`error: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  });
}
