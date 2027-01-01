#!/usr/bin/env node
// export-standalone.mjs — build roadgame-standalone.html: the whole game in one
// file that works when double-clicked from the file system (file://), where
// browsers block ES-module fetches between sibling files (CORS, origin null).
//
// How: all local js/**.js modules are concatenated in dependency order into a
// single inline <script type="module"> (local imports dropped, `export`
// prefixes stripped, bare CDN imports like 'three' kept — jsdelivr sends CORS
// headers, so the importmap still resolves from file://). css/ui.css is
// inlined, and every runtime asset (music, sfx, textures, playlist.json) is
// inlined as a data: URL into window.__assetOverrides, which js/core/assets.js
// consults (a no-op when served over http).
//
// Safety rails (loud failures, never silent breakage):
//   - unknown import/export forms (default, re-export, star-of-local) → error
//   - import cycles → error (with the cycle path)
//   - top-level declaration name collisions across modules → error (list)
//   - output re-checked with node --check before writing
//
// Usage: node scripts/export-standalone.mjs [--out roadgame-standalone.html]
// Dev workflow is unchanged: plain ES modules + `npx serve .` (see AGENTS.md).

import { readFileSync, writeFileSync, readdirSync, statSync, mkdtempSync, existsSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const die = (m) => { console.error('[export] ERROR:', m); process.exit(1); };
const log = (...a) => console.log('[export]', ...a);

// ---- collect modules -----------------------------------------------------------
function listFiles(dir) {
  const out = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...listFiles(p));
    else if (e.name.endsWith('.js')) out.push(p);
  }
  return out;
}
const FILES = listFiles(path.join(ROOT, 'js'));
FILES.push(path.join(ROOT, 'js', 'main.js'));
const rel = (p) => path.relative(ROOT, p).replaceAll('\\', '/');

// ---- import scanning ------------------------------------------------------------
// Returns [{ spec, raw }] where raw is the exact source text of the statement
// (handles multi-line `import {\n a,\n b\n} from './x.js';`).
function scanImports(src, file) {
  const lines = src.split('\n');
  const imports = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!/^import\b/.test(line.trim())) continue;
    let stmt = line;
    while (!/['"][^'"]+['"]\s*;?\s*$/.test(stmt) || !/from\s+['"]/.test(stmt) && !/^\s*import\s+['"]/.test(stmt)) {
      if (!/;\s*$/.test(stmt) && i + 1 < lines.length) { stmt += '\n' + lines[++i]; continue; }
      break;
    }
    const m = stmt.match(/from\s+['"]([^'"]+)['"]/) ?? stmt.match(/^import\s+['"]([^'"]+)['"]/);
    if (!m) die(`${file}: unparseable import statement:\n${stmt}`);
    imports.push({ spec: m[1], raw: stmt });
  }
  return imports;
}

function resolveSpec(spec, fromFile) {
  if (!spec.startsWith('.')) return null; // bare (CDN importmap) — kept as-is
  const target = path.resolve(path.dirname(fromFile), spec);
  if (!FILES.some((f) => path.resolve(f) === path.resolve(target))) die(`${rel(fromFile)} imports missing module '${spec}'`);
  return rel(target);
}

const graph = new Map(); // relFile -> { src, imports: [{ spec, raw, dep }] }
const aliasNames = new Map(); // file -> [local alias names] (collision check)
for (const f of FILES) {
  // normalize CRLF/LF up front: the bare-import dedupe compares raw statement
  // strings across modules, and a mixed-ending repo would emit duplicates
  const src = readFileSync(f, 'utf8').replace(/\r\n/g, '\n');
  const imports = scanImports(src, rel(f)).map((im) => ({ ...im, dep: resolveSpec(im.spec, f) }));
  graph.set(rel(f), { src, imports });
  const aliases = [];
  for (const im of imports) {
    if (im.dep === null) continue;
    const clause = im.raw.match(/import\s*\{([\s\S]*?)\}\s*from/);
    if (!clause) continue; // unsupported forms are caught later by transform
    for (const item of clause[1].split(',').map((s) => s.trim()).filter(Boolean)) {
      if (/\s+as\s+/.test(item)) aliases.push(item.split(/\s+as\s+/)[1].trim());
    }
  }
  aliasNames.set(rel(f), aliases);
}

// ---- topo sort (cycle detection) --------------------------------------------------
const order = [];
const seen = new Set();
function visit(node, stack) {
  if (seen.has(node)) return;
  if (stack.includes(node)) die(`import cycle: ${[...stack, node].join(' -> ')}`);
  for (const { dep } of graph.get(node).imports) if (dep) visit(dep, [...stack, node]);
  seen.add(node);
  order.push(node);
}
visit('js/main.js', []);

// ---- declaration-name collision check --------------------------------------------
const declRe = /^(?:export\s+)?(?:async\s+)?(?:function\s*\*?|class|const|let|var)\s+([A-Za-z_$][\w$]*)/gm;
const owners = new Map(); // name -> [files]
for (const node of order) {
  const names = new Set();
  for (const m of graph.get(node).src.matchAll(declRe)) names.add(m[1]);
  // multi declarators: const a = 1, b = 2
  for (const m of graph.get(node).src.matchAll(/^(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*(?:\s*,\s*[A-Za-z_$][\w$]*)+?)\s*=/gm)) {
    for (const part of m[1].split(',')) names.add(part.trim().split(/[=:\s]/)[0]);
  }
  for (const n of names) {
    if (!owners.has(n)) owners.set(n, []);
    owners.get(n).push(node);
  }
  // import aliases become top-level bindings too (const { height: h } = …)
  for (const n of [...(aliasNames.get(node) ?? [])]) {
    if (!owners.has(n)) owners.set(n, []);
    if (!owners.get(n).includes(node)) owners.get(n).push(node);
  }
}
const collisions = [...owners].filter(([, fs]) => fs.length > 1);
if (collisions.length) die(`top-level name collisions between modules (concat would break) — rename in source:\n${collisions.map(([n, fs]) => `  ${n}: ${fs.join(', ')}`).join('\n')}`);

// ---- transform --------------------------------------------------------------------
// Local imports share the single concat scope: unaliased named imports can be
// dropped outright (the dep's top-level declaration IS the binding — all local
// exports are plain `export <decl>`). Aliased ones (import { height as X })
// need a destructuring alias, which keeps topo-order evaluation correct.
// Bare (importmap/CDN) imports are hoisted once at the top — several modules
// import `three`, and duplicate import declarations are a SyntaxError.
const bareImports = []; // raw statements, deduped

function transform(src, file, imports) {
  const aliases = [];
  let out = src;
  for (const im of imports) {
    if (!out.includes(im.raw)) die(`${file}: import statement not found verbatim:\n${im.raw}`);
    if (im.dep === null) { // bare/CDN — stripped here, re-emitted at top
      out = out.replace(im.raw, '');
      continue;
    }
    const clause = im.raw.match(/import\s*\{([\s\S]*?)\}\s*from/);
    if (!clause) {
      if (/^import\s*['"]/.test(im.raw.trim())) { // side-effect-only local import
        out = out.replace(im.raw, ''); // dep is already evaluated (topo order)
        continue;
      }
      die(`${file}: unsupported local import form (namespace/default?) — concat bundler handles named imports only:\n${im.raw}`);
    }
    const items = clause[1].split(',').map((s) => s.trim()).filter(Boolean);
    const aliased = items.filter((i) => /\s+as\s+/.test(i));
    for (const a of aliased) aliases.push(a.split(/\s+as\s+/)[1].trim());
    // unaliased only: the dep's top-level binding is already in scope — drop it
    if (aliased.length === 0) { out = out.replace(im.raw, ''); continue; }
    // `import { height as h, x }` → `const { height: h } = { height };` —
    // ONLY the aliased names bind here; unaliased ones already exist in scope
    const replacement = `const { ${aliased.map((i) => i.replace(/\s+as\s+/, ': ')).join(', ')} } = { ${aliased.map((i) => i.split(/\s+as\s+/)[0]).join(', ')} };`;
    out = out.replace(im.raw, replacement);
  }
  // strip export prefixes on top-level declarations; error on unsupported forms
  out = out.split('\n').map((line) => {
    if (/^export\s+\{/.test(line) || /^export\s+default/.test(line) || /^export\s+\*/.test(line)) {
      die(`${file}: unsupported export form — concat bundler only handles 'export <decl>':\n  ${line}`);
    }
    return line.replace(/^export\s+((?:async\s+)?(?:function|class|const|let|var)\b)/, '$1');
  }).join('\n');
  return out;
}

for (const node of order) {
  for (const im of graph.get(node).imports) {
    if (im.dep === null && !bareImports.includes(im.raw)) bareImports.push(im.raw);
  }
}

const parts = [
  ...bareImports.map((raw) => `${raw}\n`),
  ...order.map((node) => `// ==== ${node} ${'='.repeat(Math.max(4, 74 - node.length))}\n${transform(graph.get(node).src, node, graph.get(node).imports)}`),
];
const MODULE_SRC = `// AUTO-GENERATED by scripts/export-standalone.mjs — do not edit; edit js/** instead.\n${parts.join('\n\n')}`;

// ---- runtime assets -> data: URLs ---------------------------------------------------
function dataURL(file, mime) {
  return `data:${mime};base64,${readFileSync(path.join(ROOT, file)).toString('base64')}`;
}
const overrides = {};
overrides['assets/music/playlist.json'] = dataURL('assets/music/playlist.json', 'application/json');
overrides['package.json'] = dataURL('package.json', 'application/json');
const playlist = JSON.parse(readFileSync(path.join(ROOT, 'assets/music/playlist.json'), 'utf8'));
for (const t of playlist) overrides[t.file] = dataURL(t.file, 'audio/ogg');
for (const f of existsSync(path.join(ROOT, 'assets/sfx')) ? readdirSync(path.join(ROOT, 'assets/sfx')) : []) {
  if (f.endsWith('.ogg')) overrides[`assets/sfx/${f}`] = dataURL(`assets/sfx/${f}`, 'audio/ogg');
}
// textures are procedural now (noisetex.md P3) — no bitmap texture assets
// remain; the export only embeds audio + playlist + package.json data.
const usedTex = new Set();
for (const m of MODULE_SRC.matchAll(/assets\/textures\/([A-Za-z0-9_./-]+?\.(?:png|jpg))/g)) usedTex.add(m[1]);
for (const m of MODULE_SRC.matchAll(/['"]([A-Za-z0-9_.-]+\.(?:png|jpg))['"]/g)) usedTex.add(m[1]);
for (const name of usedTex) {
  const file = name.startsWith('assets/') ? name : `assets/textures/${name}`;
  if (!statSync(path.join(ROOT, file), { throwIfNoEntry: false })) continue; // not a texture (some other png string)
  overrides[file] = dataURL(file, 'image/png');
}

// ---- assemble HTML ------------------------------------------------------------------
let html = readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const css = readFileSync(path.join(ROOT, 'css', 'ui.css'), 'utf8');
// NOTE: replacer functions, not string replacements — the module source
// contains '$' sequences (e.g. the money-bubble glyph) that String.replace
// would otherwise treat as special ($&, $', …) and corrupt the output.
html = html.replace('<link rel="stylesheet" href="css/ui.css" />', () => `<style>\n${css}\n</style>`);
html = html.replace('<script type="module" src="js/main.js"></script>', () =>
  `<script>window.__assetOverrides = ${JSON.stringify(overrides, null, 0)};</script>\n` +
  `<script type="module">\n${MODULE_SRC}\n</script>`);
if (html.includes('href="css/ui.css"') || html.includes('src="js/main.js"')) die('index.html replacement failed — structure changed?');

// ---- sanity: node --check the module ------------------------------------------------
const tmp = mkdtempSync(path.join(os.tmpdir(), 'standalone-'));
const tmpFile = path.join(tmp, 'check.mjs');
writeFileSync(tmpFile, MODULE_SRC);
const chk = spawnSync('node', ['--check', tmpFile], { encoding: 'utf8' });
if (chk.status !== 0) die(`bundled module failed syntax check:\n${chk.stderr}`);
// and again on exactly what ended up inside the HTML (guards against any
// post-processing corruption, e.g. special $ patterns in String.replace)
const marker = '<script type="module">';
const inHtml = html.slice(html.indexOf(marker) + marker.length, html.indexOf('</script>', html.indexOf(marker)));
writeFileSync(tmpFile, inHtml);
const chk2 = spawnSync('node', ['--check', tmpFile], { encoding: 'utf8' });
if (chk2.status !== 0) die(`inlined module corrupted during HTML assembly:\n${chk2.stderr}`);
rmSync(tmp, { recursive: true, force: true });

const outName = process.argv.includes('--out') ? process.argv[process.argv.indexOf('--out') + 1] : 'roadgame-standalone.html';
const outPath = path.join(ROOT, outName);
writeFileSync(outPath, html);
const mb = (statSync(outPath).size / 1048576).toFixed(1);
log(`${outName} — ${mb} MB — ${order.length} modules inlined, ${Object.keys(overrides).length} assets embedded`);
log('double-click it, or open file://… in a browser (music + saves all work; textures are generated at boot)');
