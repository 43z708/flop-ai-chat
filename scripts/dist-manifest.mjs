#!/usr/bin/env node
// Prints the SHA-256 of every file in dist/ to standard output as deterministic text in path (byte) order (no dependencies).
// The format is the same as `sha256sum` (`<64 hex digits>  <path relative to dist>`), so it can be passed to `sha256sum -c` inside dist.
//   node scripts/dist-manifest.mjs [path to dist] > manifest.txt
//   (cd dist && sha256sum -c ../manifest.txt)
//
// Reproducibility (experiment of 2026-11-21): with the same tree, Node, lockfile, commit-identifier environment variable
// (WORKERS_CI_COMMIT_SHA, or GITHUB_SHA if unset) and SITE_URL, dist/ matched in every file across two builds, a different directory
// and a different time zone. No files are excluded. Changing the commit identifier changes only 4 HTML files (chat and guide, en and ja),
// because the identifier is embedded in the footer; the hashed JS, CSS and font names do not change.
// When checking for a match, use the same identifier.
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

export function listFiles(root) {
  const out = [];
  const walk = (dir) => {
    for (const ent of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, ent.name);
      if (ent.isDirectory()) walk(p);
      else if (ent.isFile()) out.push(relative(root, p).split(sep).join('/'));
      else throw new Error(`neither a regular file nor a directory: ${p}`);
    }
  };
  walk(root);
  // Byte order (independent of locale)
  return out.sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
}

export function manifest(root) {
  const files = listFiles(root);
  if (files.length === 0) throw new Error(`no files in ${root} (build first)`);
  return (
    files
      .map((f) => {
        // sha256sum uses a different format for names containing a newline or backslash, so they are not supported
        if (/[\n\r\\]/.test(f)) throw new Error(`unsupported file name: ${JSON.stringify(f)}`);
        return `${createHash('sha256')
          .update(readFileSync(join(root, f)))
          .digest('hex')}  ${f}`;
      })
      .join('\n') + '\n'
  );
}

if (process.argv[1]?.endsWith('dist-manifest.mjs')) {
  const root = process.argv[2] ?? 'dist';
  try {
    if (!statSync(root).isDirectory()) throw new Error('not a directory');
    process.stdout.write(manifest(root));
  } catch (e) {
    console.error(`dist-manifest: ${root}: ${e.message}`);
    process.exit(1);
  }
}
