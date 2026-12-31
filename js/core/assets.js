// assets.js — runtime asset URL resolution. doc/standalone.md: the single-file
// standalone export (scripts/export-standalone.mjs) sets window.__assetOverrides
// to map 'assets/...' paths to data: URLs, since fetch()/TextureLoader from a
// file:// page cannot load sibling files (CORS, origin null). When served over
// http(s) — the normal dev path — the override is absent and this is a no-op.
// Pure helper: no three.js, safe for Node tests.

export function assetURL(path) {
  if (typeof window !== 'undefined' && window.__assetOverrides?.[path]) {
    return window.__assetOverrides[path];
  }
  return path;
}
