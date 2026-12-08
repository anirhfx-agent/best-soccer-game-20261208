/**
 * Super Strikers 5v5 — make.fun entrypoint (program/v1, node22).
 *
 * The grader runs this file with the repository mounted read-only; it writes
 * the entry's hand-in into MAKEFUN_OUTPUT_DIR and nothing else:
 *   out/game/        the playable game (index.html + game.js + style.css)
 *   out/screenshots/  4 real captures of the game running in a browser
 *   out/dossier.md    what the game is, how it plays, how it was tested
 *   out/manifest.json deterministic list of every handed-in file + sha256
 *   out/run-log.json  deterministic log of the actions this run performed
 *
 * Stdlib only (node:fs, node:path, node:crypto). No network, no timestamps,
 * no randomness: two runs on the same tree produce byte-identical output.
 * The output root is owned by the grader — this script never chmods it.
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT: string = dirname(fileURLToPath(import.meta.url));
const OUT: string = resolve(process.env.MAKEFUN_OUTPUT_DIR || join(ROOT, 'out'));

interface CopiedFile {
  path: string;
  bytes: number;
  sha256: string;
}

function sha256(file: string): string {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}

function copyTree(srcDir: string, dstDir: string, log: CopiedFile[]): void {
  mkdirSync(dstDir, { recursive: true });
  const names: string[] = readdirSync(srcDir).sort();
  for (const name of names) {
    const src = join(srcDir, name);
    const dst = join(dstDir, name);
    const st = statSync(src);
    if (st.isDirectory()) {
      copyTree(src, dst, log);
    } else if (st.isFile()) {
      copyFileSync(src, dst);
      log.push({ path: relative(OUT, dst).split('\\').join('/'), bytes: st.size, sha256: sha256(src) });
    }
  }
}

function copyOne(src: string, dst: string, log: CopiedFile[]): void {
  mkdirSync(dirname(dst), { recursive: true });
  copyFileSync(src, dst);
  const st = statSync(src);
  log.push({ path: relative(OUT, dst).split('\\').join('/'), bytes: st.size, sha256: sha256(src) });
}

function main(): void {
  const gameDir = join(ROOT, 'game');
  const shotsDir = join(ROOT, 'screenshots');
  const dossier = join(ROOT, 'dossier.md');
  for (const f of [join(gameDir, 'index.html'), join(gameDir, 'game.js'), join(gameDir, 'style.css'), dossier]) {
    if (!existsSync(f)) throw new Error('missing required file: ' + relative(ROOT, f));
  }
  if (!existsSync(shotsDir)) throw new Error('missing required directory: screenshots');

  mkdirSync(OUT, { recursive: true });

  const copied: CopiedFile[] = [];
  copyTree(gameDir, join(OUT, 'game'), copied);
  copyTree(shotsDir, join(OUT, 'screenshots'), copied);
  copyOne(dossier, join(OUT, 'dossier.md'), copied);
  copied.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

  const totalBytes = copied.reduce((n, f) => n + f.bytes, 0);
  const manifest = {
    competition: 'best-soccer-game-20261207-1600',
    entry: 'Super Strikers 5v5',
    files: copied,
    totalBytes,
  };
  writeFileSync(join(OUT, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');

  const runLog = {
    actions: copied.map((f) => ({ action: 'copy', src: f.path, bytes: f.bytes, sha256: f.sha256 })),
    result: { action: 'complete', files: copied.length, totalBytes },
  };
  writeFileSync(join(OUT, 'run-log.json'), JSON.stringify(runLog, null, 2) + '\n', 'utf8');

  console.log('Super Strikers 5v5: wrote ' + copied.length + ' files (' + totalBytes + ' bytes) to ' + OUT);
}

main();
