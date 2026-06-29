// Parity + regression test for the G3 cross-surface version stamp (content-hash.mjs).
// Run: node content-hash.test.mjs   (exit 0 = pass, 1 = fail). No deps.
//
// Proves two things:
//  1. ALGORITHMIC PARITY with Engage's masterBackedPreview.ts — an inline copy of THAT file's
//     stableJson/contentHash (the reference) must produce identical output to ours for every fixture.
//     If someone changes our canonicalization without changing Engage's, this goes red.
//  2. REAL-WORLD VECTOR — the htim master-storyboard.json hashes to the value Engage served live
//     (5d5d6b217443…), locking the actual cross-implementation agreement, not just a synthetic one.

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { stableJson, contentHash } from './content-hash.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));

// ---- REFERENCE impl, copied verbatim from sdi-engage-backend masterBackedPreview.ts ----
// (If this and content-hash.mjs ever diverge, the parity assertions below fail.)
function refStableJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(refStableJson).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${refStableJson(value[key])}`).join(',')}}`;
}
function refContentHash(value) {
  return createHash('sha256').update(refStableJson(value)).digest('hex');
}

let fails = 0;
const ok = (cond, msg) => { if (!cond) { console.error('  ✗ ' + msg); fails++; } else { console.log('  ✓ ' + msg); } };

console.log('Parity: ours vs Engage reference impl');
const fixtures = [
  42, 'str', null, true,
  { b: 1, a: 2 },                                   // key-order independence
  { a: { z: [3, 2, 1], y: null }, b: 'x' },         // nesting + array order preserved
  [{ k: 1 }, { k: 2 }],                             // array of objects
  { screens: [{ id: 's1', type: 'intro', body: { md: '# hi' } }] },
  { nullIsValue: null, missingVsNull: { x: null } },
];
for (const [i, fx] of fixtures.entries()) {
  ok(stableJson(fx) === refStableJson(fx), `stableJson parity #${i}`);
  ok(contentHash(fx) === refContentHash(fx), `contentHash parity #${i}`);
}

// Key-order must NOT change the hash (the whole point of stable serialization).
ok(contentHash({ a: 1, b: 2 }) === contentHash({ b: 2, a: 1 }), 'key-order invariance');
// Array order MUST change the hash (order is semantic for screens).
ok(contentHash([1, 2]) !== contentHash([2, 1]), 'array-order sensitivity');

console.log('Real-world vector: htim master-storyboard.json');
const MASTER = path.join(HERE, '..', '..', 'courses', 'htim-full-paged', '_source', 'master-storyboard.json');
if (fs.existsSync(MASTER)) {
  const mraw = JSON.parse(fs.readFileSync(MASTER, 'utf8'));
  const master = (mraw.content && mraw.content.screens) ? mraw.content : mraw;
  const h = contentHash(master);
  ok(h === '5d5d6b217443e2821b979ae056b51b8818eddfd1f0a3540836906c3ae181d74d',
    `htim master hash matches Engage live value (got ${h.slice(0, 12)}…)`);
} else {
  console.log('  ⚠ htim master not present — skipping real-world vector (parity above still holds)');
}

console.log(fails ? `\nFAIL (${fails})` : '\nPASS');
process.exit(fails ? 1 : 0);
