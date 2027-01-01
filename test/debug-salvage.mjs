// salvage attempt: the hand-copied state hash may have a bad char (checksum
// fails at the very end). Strip the gzip header, inflate raw with a lenient
// flush, and see how much JSON survives.
import zlib from 'node:zlib';
import { readFileSync } from 'node:fs';

const HASH = readFileSync(new URL('./debug-highway.mjs', import.meta.url), 'utf8')
  .match(/const HASH = '([^']+)'/)?.[1] ?? '';
if (!HASH) { console.error('no HASH found'); process.exit(1); }
// the save payload is 'z' + base64url(gzip) — strip the version prefix
const BODY = HASH.startsWith('z') ? HASH.slice(1) : HASH;
const b64 = BODY.replace(/-/g, '+').replace(/_/g, '/');
const bin = Buffer.from(b64, 'base64');
console.log(`payload bytes: ${bin.length}`);
try {
  const out = zlib.gunzipSync(bin);
  console.log('gunzip OK (transcription was perfect?)');
  console.log(out.slice(0, 200).toString());
} catch (e) {
  console.log(`gunzip failed: ${e.message} — trying lenient inflateRaw`);
  try {
    // gzip = 10-byte header + deflate + crc32 + isize; inflate from byte 10
    const out = zlib.inflateRawSync(bin.subarray(10), { finishFlush: zlib.constants.Z_SYNC_FLUSH });
    console.log(`recovered ${out.length} bytes`);
    const tail = out.slice(-120).toString();
    console.log(`...tail: ${tail}`);
    const parsed = JSON.parse(out.toString('utf8').trim());
    console.log(`JSON PARSED OK: seed=${parsed.seed} segments=${parsed.segments?.length} cars=${parsed.cars?.length}`);
  } catch (e2) {
    console.log(`lenient inflate failed: ${e2.message}`);
  }
}
