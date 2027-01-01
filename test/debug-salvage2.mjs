// Extract the intact parts of the salvaged save (seed, segments, districts…)
// by bracket-matching top-level arrays/objects before the corruption point.
import zlib from 'node:zlib';
import { readFileSync, writeFileSync } from 'node:fs';

const HASH = readFileSync(new URL('./debug-highway.mjs', import.meta.url), 'utf8')
  .match(/const HASH = '([^']+)'/)?.[1] ?? '';
const BODY = HASH.startsWith('z') ? HASH.slice(1) : HASH;
const bin = Buffer.from(BODY.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
let out;
try { out = zlib.gunzipSync(bin); } catch { out = zlib.inflateRawSync(bin.subarray(10), { finishFlush: zlib.constants.Z_SYNC_FLUSH }); }
const json = out.toString('utf8');
console.log(`recovered ${json.length} chars`);

// the JSON is one line: "key":value pairs at depth 1. Bracket-match each.
function extractKey(key) {
  const m = json.match(new RegExp(`"${key}":`));
  if (!m) return null;
  let i = m.index + m[0].length;
  while (json[i] === ' ') i++;
  const open = json[i];
  if (open !== '[' && open !== '{') {
    const v = json.slice(i).match(/^-?[\d.]+|true|false|null|"[^"]*"/)?.[0];
    return JSON.parse(v);
  }
  const close = open === '[' ? ']' : '}';
  let depth = 0, inStr = false, esc = false;
  for (let j = i; j < json.length; j++) {
    const ch = json[j];
    if (esc) { esc = false; continue; }
    if (ch === '\\') { esc = true; continue; }
    if (ch === '"') inStr = !inStr;
    if (inStr) continue;
    if (ch === open) depth++;
    else if (ch === close) { depth--; if (depth === 0) return JSON.parse(json.slice(i, j + 1)); }
  }
  return { TRUNCATED: true, raw: json.slice(i, Math.min(i + 400)) };
}

for (const key of ['seed', 'segments', 'districts', 'econ', 'cars', 'dem', 'service', 't']) {
  const v = extractKey(key);
  if (v == null) { console.log(`${key}: <absent>`); continue; }
  if (v.TRUNCATED) {
    console.log(`${key}: TRUNCATED at corruption point, starts: ${v.raw.slice(0, 120)}...`);
  } else {
    const n = Array.isArray(v) ? v.length : Object.keys(v).length;
    console.log(`${key}: parsed OK (${n} entries)`);
    writeFileSync(`test/salvage-${key}.json`, JSON.stringify(v));
  }
}
