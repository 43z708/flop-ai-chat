#!/usr/bin/env node
// Checks ESLint suppression comments without using ESLint (no dependencies).
// Why: a leading `/* eslint-disable */` or `/* eslint local/...: "off" */` can switch off ESLint's own checks.
// This script looks for the same thing from outside ESLint with a plain string scan. So that a `/*` inside a string cannot fool it,
// it picks up every place where a directive word follows an opening marker (it errs on the side of catching too much;
// a false positive can be avoided by rewording the comment).
//   1. Configuration comments (`/* eslint ... */`, `eslint-env`, `global(s)`, `exported`) are banned outright
//   2. `eslint-disable` needs rule names and ` -- reason`
//   3. A disable for a rule behind a safety promise (no-restricted-*, no-console, the no-eval family, local/*, astro/no-set-html-directive)
//      is allowed only if ALLOWED lists it (file, rule, reason)
// Usage: node scripts/check-suppressions.mjs [root]   Scope: src/ public/ e2e/ tests/ (including HTML comments in .astro)
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { classifyComment } from './eslint-local-plugin.mjs';

/** Rules behind a safety promise. A disable of these fails unless the allow list has it. */
export const SAFETY_RULE =
  /^(no-restricted-[\w-]+|no-console|no-eval|no-implied-eval|no-new-func|no-script-url|local\/.*|@typescript-eslint\/(no-restricted-[\w-]+|no-implied-eval)|astro\/no-set-html-directive|jsx-a11y[\w-]*\/.*)$/;

/**
 * Allow list: { file: path relative to the root (/ separated), rule: rule name, reason }.
 * Add an entry only when review has agreed on the reason. Currently empty.
 */
export const ALLOWED = [];

const OPENER = /(\/\*|\/\/|<!--)[ \t]*(eslint[\w-]*|exported|globals?)(?=[\s*]|-->|$)/g;
const EXT = /\.(?:[cm]?[jt]sx?|astro)$/;

/** Checks the text of one file and returns a list of problems (strings). */
export function checkSource(file, text, allowed = ALLOWED) {
  const problems = [];
  for (const m of text.matchAll(OPENER)) {
    const open = m[1];
    const start = m.index + open.length;
    const end =
      open === '/*'
        ? text.indexOf('*/', start)
        : open === '<!--'
          ? text.indexOf('-->', start)
          : text.indexOf('\n', start);
    const value = text.slice(start, end === -1 ? text.length : end);
    const c = classifyComment({ type: open === '//' ? 'Line' : 'Block', value });
    const line = text.slice(0, m.index).split('\n').length;
    const at = `${file}:${line}`;
    if (!c) continue;
    if (c.kind === 'config') {
      problems.push(`${at}: configuration comment (${c.directive}) is not allowed. Change eslint.config.mjs instead`);
    } else if (c.kind === 'disable') {
      if (!c.rules) problems.push(`${at}: eslint-disable has no rule name`);
      else if (!c.reason) problems.push(`${at}: eslint-disable has no reason (\` -- reason\`)`);
      for (const rule of c.rules
        .split(',')
        .map((r) => r.trim())
        .filter(Boolean)) {
        if (SAFETY_RULE.test(rule) && !allowed.some((a) => a.file === file && a.rule === rule && a.reason))
          problems.push(`${at}: rule ${rule} guards a safety promise and cannot be disabled (not in the allow list)`);
      }
    }
  }
  return problems;
}

function* walk(dir) {
  let names;
  try {
    names = readdirSync(dir);
  } catch {
    return;
  }
  for (const name of names) {
    if (name === 'node_modules' || name === 'dist' || name === '.astro' || name.startsWith('.git')) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) yield* walk(p);
    else if (EXT.test(name)) yield p;
  }
}

export function checkTree(root, allowed = ALLOWED) {
  const problems = [];
  for (const top of ['src', 'public', 'e2e', 'tests']) {
    for (const p of walk(join(root, top))) {
      const file = relative(root, p).split(sep).join('/');
      problems.push(...checkSource(file, readFileSync(p, 'utf8'), allowed));
    }
  }
  return problems;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const problems = checkTree(process.argv[2] ?? '.');
  for (const p of problems) console.error(p);
  if (problems.length) process.exit(1);
  console.log('check-suppressions: OK');
}
