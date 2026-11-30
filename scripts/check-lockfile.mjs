#!/usr/bin/env node
// Checks where package-lock.json fetches packages from (no dependencies).
//   - Every resolved starts with https://registry.npmjs.org/ (git+, file:, http: and the like are rejected)
//   - Every package (except the root) has resolved and a sha512 integrity
//   - There are no links (local links, workspaces)
//   - Root dependency specs contain no git, URL, file or link (for an `npm:name@range` alias, the range after the alias is checked too)
//   - The overrides in package.json are held to the same standard (when package.json exists)
//   - dependencies / devDependencies / optionalDependencies in package.json all pin exact versions
//     (`^`, `~`, ranges, `latest` and `*` are rejected; for an `npm:name@1.2.3` alias, the version after the alias is checked; peerDependencies are exempt)
// Usage: node scripts/check-lockfile.mjs [path to package-lock.json]
// On failure it exits 1 and prints one problem per line.
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';

const REGISTRY = 'https://registry.npmjs.org/';
const BAD_SPEC =
  /^(git(\+|:)|github:|gitlab:|bitbucket:|gist:|file:|link:|workspace:|https?:|ssh:|\.{1,2}\/|\/|~\/)|^[\w.-]+\/[\w.-]+(#.*)?$/;

// Whether the spec points anywhere other than the npm registry. For an `npm:name@range` alias, check the range after the `@`
export function isBadSpec(spec) {
  let s = String(spec).trim();
  while (s.startsWith('npm:')) {
    const rest = s.slice(4);
    const at = rest.indexOf('@', 1); // skip the leading `@` (scope)
    if (at === -1) return false; // `npm:name` (no range) is the registry
    s = rest.slice(at + 1);
  }
  return BAD_SPEC.test(s);
}

const EXACT = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

// Whether the version is pinned exactly. For an `npm:name@version` alias, check the version after the alias
export function isExactSpec(spec) {
  let s = String(spec).trim();
  while (s.startsWith('npm:')) {
    const rest = s.slice(4);
    const at = rest.indexOf('@', 1);
    if (at === -1) return false; // no version
    s = rest.slice(at + 1);
  }
  return EXACT.test(s);
}

// Check the sources of overrides (including nested ones). `$name` (a reference to a root dependency) is not checked
function checkOverrides(node, path, problems) {
  for (const [name, spec] of Object.entries(node ?? {})) {
    if (typeof spec === 'string') {
      if (!spec.startsWith('$') && isBadSpec(spec))
        problems.push(`overrides.${[...path, name].join('.')} points outside the npm registry: ${spec}`);
    } else if (spec && typeof spec === 'object') {
      checkOverrides(spec, [...path, name], problems);
    }
  }
}

export function checkLockfile(lock, pkgJson) {
  const problems = [];
  if (!lock || typeof lock !== 'object' || typeof lock.packages !== 'object' || lock.packages === null) {
    return ['no packages (needs a package-lock.json with lockfileVersion 2 or later)'];
  }
  for (const [key, pkg] of Object.entries(lock.packages)) {
    if (key === '') {
      for (const field of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) {
        for (const [name, spec] of Object.entries(pkg[field] ?? {})) {
          if (isBadSpec(spec)) problems.push(`root ${field}.${name} points outside the npm registry: ${spec}`);
        }
      }
      continue;
    }
    if (pkg.link) problems.push(`${key}: link (local link)`);
    if (typeof pkg.resolved !== 'string') {
      if (!pkg.link) problems.push(`${key}: no resolved`);
    } else if (!pkg.resolved.startsWith(REGISTRY)) {
      problems.push(`${key}: resolved does not start with ${REGISTRY}: ${pkg.resolved}`);
    }
    if (typeof pkg.integrity !== 'string' || !/^sha512-[A-Za-z0-9+/]+={0,2}$/.test(pkg.integrity)) {
      problems.push(`${key}: integrity (sha512) is missing or malformed`);
    }
  }
  if (pkgJson && typeof pkgJson === 'object') {
    checkOverrides(pkgJson.overrides, [], problems);
    for (const field of ['dependencies', 'devDependencies', 'optionalDependencies']) {
      for (const [name, spec] of Object.entries(pkgJson[field] ?? {})) {
        if (!isExactSpec(spec)) problems.push(`package.json ${field}.${name} does not pin an exact version: ${spec}`);
      }
    }
  }
  return problems;
}

// Runs only when executed directly (so that tests can import it)
if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('check-lockfile.mjs')) {
  const path = process.argv[2] ?? 'package-lock.json';
  let lock;
  try {
    lock = JSON.parse(readFileSync(path, 'utf8'));
  } catch (e) {
    console.error(`check-lockfile: cannot read ${path}: ${e.message}`);
    process.exit(1);
  }
  let pkgJson;
  const pkgPath = join(dirname(path), 'package.json');
  if (existsSync(pkgPath)) {
    try {
      pkgJson = JSON.parse(readFileSync(pkgPath, 'utf8'));
    } catch (e) {
      console.error(`check-lockfile: cannot read ${pkgPath}: ${e.message}`);
      process.exit(1);
    }
  }
  const problems = checkLockfile(lock, pkgJson);
  if (problems.length > 0) {
    for (const p of problems) console.error(`check-lockfile: ${p}`);
    console.error(`check-lockfile: NG (${problems.length} problems)`);
    process.exit(1);
  }
  console.log(`check-lockfile: OK (${Object.keys(lock.packages).length - 1} packages)`);
}
