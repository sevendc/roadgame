# Standalone Export (double-click play)

A single self-contained HTML that runs straight from the file system —
double-click it, no server needed. Status: **working, validated by
`test/debug-standalone.mjs` over `file://`** (boot, music from embedded data,
zero console errors). Created 2026-12-31.

## Why it exists

Browsers block ES-module loads between sibling files on `file://` (CORS,
origin `null`), so the plain sources (`index.html` + `js/**`) can only run
over http. The standalone solves double-click play **without changing the dev
architecture** (AGENTS.md: plain ES modules + importmap, no build step in the
dev loop — the standalone is an on-demand export, never committed).

## Build

```bash
node scripts/export-standalone.mjs   # → roadgame-standalone.html (gitignored)
```

Requires `node_modules` only if `npx serve`-style tooling is wanted — the
exporter itself has zero dependencies. Music/textures are embedded as base64
data: URLs (`window.__assetOverrides`, consumed by `js/core/assets.js`), so
the file is ~15 MB and fully playable: music, textures, autosave
(localStorage works on `file://`), share links.

## How it works (constraints that keep it safe)

- All local `js/**` modules are concatenated **in dependency order** into one
  inline `<script type="module">`: local imports are stripped (same-scope
  bindings), aliased imports (`import { height as heightField }`) become
  destructuring aliases, bare CDN imports (`three`, `three/addons/…`, `n8ao`)
  are hoisted once at the top (deduped) — jsdelivr sends CORS headers, so the
  importmap still resolves from `file://`.
- **Loud-failure rails** in the exporter: unknown import/export forms
  (default, re-export, `import *` of local files), import cycles, and
  top-level name collisions across modules all abort the build with a list.
  A paste of the final HTML is re-checked with `node --check` (post-assembly,
  catching e.g. the `String.replace` `$`-pattern trap — replacer functions are
  mandatory when splicing code into HTML).
- Adding new top-level declarations that collide, new export forms, or cycles
  will fail the export loudly — fix the source, re-export. The http dev path
  is unaffected.

## Validation

```bash
node test/debug-standalone.mjs   # playwright, loads the file over file://
```

Checks: game boots, first-gesture audio init, music track starts from the
embedded data, ⚙ dialog opens at the low default (40 % music), zero console
errors. Ad-hoc script, not part of `npm test`.
