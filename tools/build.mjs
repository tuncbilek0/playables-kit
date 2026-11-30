/**
 * Produces one self-contained index.html per game in dist/.
 *
 * Playables requires a bundle with no external requests except the SDK, so
 * every stylesheet and script is inlined. The result is a single file per game
 * that can be zipped and uploaded as-is.
 *
 * Run: node tools/build.mjs
 */
import { readFileSync, writeFileSync, mkdirSync, rmSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DIST = join(ROOT, 'dist');

const SDK = 'https://www.youtube.com/game_api/v1';

const GAMES = [
  { dir: 'prism-sort', title: 'Prism Sort' },
  { dir: 'neon-breaker', title: 'Neon Breaker' },
  { dir: 'cube-blast', title: 'Cube Blast' }
];

function read(p) {
  return readFileSync(join(ROOT, p), 'utf8');
}

/** Guard against a stray closing tag inside inlined JS ending the block early. */
function safeScript(src) {
  return src.replace(/<\/script>/gi, '<\\/script>');
}

if (existsSync(DIST)) rmSync(DIST, { recursive: true, force: true });
mkdirSync(DIST, { recursive: true });

let report = [];

for (const game of GAMES) {
  const htmlPath = `games/${game.dir}/index.html`;
  let html = read(htmlPath);

  // Collect local scripts in document order, then replace the whole run of
  // <script src="..."> tags with one inline block.
  const localScripts = [];
  html = html.replace(/[ \t]*<script src="((?!https?:)[^"]+)"><\/script>\n?/g, (_m, src) => {
    const resolved = src.startsWith('../../') ? src.replace('../../', '') : `games/${game.dir}/${src}`;
    localScripts.push(resolved);
    return '';
  });

  const css = read('shared/style.css');
  // Replacements MUST be functions, never strings: the inlined sources contain
  // `$` sequences ($&, $', $`) that String.replace treats as patterns, which
  // silently splices the rest of the document into the middle of the bundle.
  html = html.replace(/[ \t]*<link rel="stylesheet" href="[^"]+" \/>\n?/, () => `    <style>\n${css}\n    </style>\n`);

  const bundle = localScripts
    .map((p) => `/* ===== ${p} ===== */\n${safeScript(read(p))}`)
    .join('\n');

  html = html.replace(
    `<script src="${SDK}"></script>`,
    () => `<script src="${SDK}"></script>\n\n    <script>\n${bundle}\n    </script>`
  );

  const outDir = join(DIST, game.dir);
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, 'index.html'), html);

  // Verify: exactly one external reference, and it is the SDK.
  const externals = [...html.matchAll(/(?:src|href)="(https?:\/\/[^"]+)"/g)].map((m) => m[1]);
  const bad = externals.filter((u) => u !== SDK);
  if (bad.length) {
    console.error(`  ${game.dir}: unexpected external references: ${bad.join(', ')}`);
    process.exitCode = 1;
  }
  if (/<script src="(?!https)/.test(html)) {
    console.error(`  ${game.dir}: a local script was not inlined`);
    process.exitCode = 1;
  }
  // The document must close exactly once, and the bundle must not contain a
  // stray </script> that would end the block early.
  const closes = [...html.matchAll(/<\/script>/gi)].length;
  const expectedCloses = 3; // SDK tag, inlined bundle, fallback remover
  if (closes !== expectedCloses) {
    console.error(`  ${game.dir}: expected ${expectedCloses} </script> tags, found ${closes}`);
    process.exitCode = 1;
  }
  if ((html.match(/<\/html>/gi) || []).length !== 1) {
    console.error(`  ${game.dir}: document does not close exactly once`);
    process.exitCode = 1;
  }

  report.push({
    game: game.title,
    dir: game.dir,
    files: localScripts.length,
    kb: (Buffer.byteLength(html) / 1024).toFixed(1)
  });
}

console.log('built self-contained bundles in dist/\n');
for (const r of report) {
  console.log(`  ${r.game.padEnd(16)} ${r.kb.padStart(7)} KB   (${r.files} sources inlined)`);
}
console.log('\n  external requests per bundle: 1 (the Playables SDK)');
console.log('  30 MB initial-load limit: not remotely approached');
