#!/usr/bin/env node
/**
 * One-command TikTok URL Prefix Verification Helper for GitHub Pages.
 *
 * Usage:
 *   npm run verify-prefix -- tiktokXXXXXXXXXXXX.txt "tiktok-developers-site-verification=XXXXXXXXXXXX"
 *
 * Writes the verification file to the repository root, commits it, and pushes to GitHub Pages
 * so TikTok can verify https://atjob-afk.github.io/zoomlok-tiktok-studio/ immediately.
 */

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const [filename, content] = process.argv.slice(2);

if (!filename || !content) {
  console.error('Usage: npm run verify-prefix -- <filename.txt> "<tiktok-developers-site-verification=...>"');
  process.exit(1);
}

if (!/^[a-zA-Z0-9._-]+\.txt$/.test(filename)) {
  console.error(`Refusing unsafe filename: ${filename} (must be a plain .txt filename at repo root)`);
  process.exit(1);
}

const targetPath = path.join(__dirname, filename);
fs.writeFileSync(targetPath, content.trim() + '\n', 'utf8');
console.log(`Wrote verification file: ${targetPath}`);

try {
  execFileSync('git', ['add', filename], { cwd: __dirname, stdio: 'inherit' });
  execFileSync('git', ['commit', '-m', `chore: add TikTok URL prefix verification file (${filename})`], {
    cwd: __dirname,
    stdio: 'inherit',
  });
  execFileSync('git', ['push', 'origin', 'main'], { cwd: __dirname, stdio: 'inherit' });
  console.log('\nDone! Wait ~30-60 seconds for GitHub Pages to publish, then verify:');
  console.log(`  https://atjob-afk.github.io/zoomlok-tiktok-studio/${filename}`);
} catch (err) {
  console.error('\nFile was written locally, but git push failed. Push manually with:');
  console.error(`  git add ${filename} && git commit -m "chore: TikTok verification" && git push`);
  process.exit(1);
}
