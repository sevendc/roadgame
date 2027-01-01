// Extract ALL intact top-level keys of the salvaged save (the fleet/dem are
// corrupt; the network, districts, econ and stations survived).
import zlib from 'node:zlib';
import { readFileSync, writeFileSync } from 'node:fs';

const HASH = readFileSync(new URL('./debug-highway.mjs', import.meta.url), 'utf8')
  .match(/const HASH = '([^']+)'/)?.[1] ?? '';
const BODY = HASH.startsWith('z') ? HASH.slice(1) : HASH;
const bin = Buffer.from(BODY.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
let out;
try { out = zlib.gunzipSync(bin); } catch { out = zlib.inflateRawSync(bin.subarray(10), { finishFlush: zlib.constants.Z_SYNC_FLUSH }); }
const json = out.toString('utf8');

// enumerate depth-1 keys: scan for `"key":` at brace depth 1
const keys = [];
let depth = 0, inStr = false, esc = false, cur = '';
for (let i = 0; i < json.length; i++) {
  const ch = json[i];
  if (esc) { esc = false; continue; }
  if (ch === '\\') { esc = true; continue; }
  if (ch === '"') { inStr = !inStr; continue; }
  if (inStr) { if (depth === 1) cur += ch; continue; }
  if (ch === '{' || ch === '[') { depth++; if (depth === 1) cur = ''; continue; }
  if (ch === '}' || ch === ']') { depth--; continue; }
  if (ch === ':' && depth === 1) { if (cur && !keys.includes(cur)) keys.push(cur); cur = ''; }
  if (ch === ',' && depth === 1) cur = '';
}
console.log('top-level keys:', keys.join(', '));

function extractKey(key) {
  const m = json.match(new RegExp(`"${key}":`));
  if (!m) return null;
  let i = m.index + m[0].length;
  while (json[i] === ' ') i++;
  const open = json[i];
  if (open !== '[' && open !== '{') {
    return JSON.parse(json.slice(i).match(/^-?[\d.]+|true|false|null|"[^"]*"/)?.[0]);
  }
  const close = open === '[' ? ']' : '}';
  let depth2 = 0, inStr2 = false, esc2 = false;
  for (let j = i; j < json.length; j++) {
    const ch = json[j];
    if (esc2) { esc2 = false; continue; }
    if (ch === '\\') { esc2 = true; continue; }
    if (ch === '"') inStr2 = !inStr2;
    if (inStr2) continue;
    if (ch === open) depth2++;
    else if (ch === close) { depth2--; if (depth2 === 0) return JSON.parse(json.slice(i, j + 1)); }
  }
  return { TRUNCATED: true };
}

const save = {};
for (const key of keys) {
  const v = extractKey(key);
  if (v && !v.TRUNCATED) { save[key] = v; writeFileSync(`test/salvage-${key}.json`, JSON.stringify(v)); }
  else console.log(`${key}: truncated — dropped`);
}
writeFileSync('test/salvage-save.json', JSON.stringify(save));
console.log(`salvaged keys: ${Object.keys(save).join(', ')}`);
console.log(`save.v = ${save.v} seed = ${save.seed} segments = ${save.segments?.length}`);
