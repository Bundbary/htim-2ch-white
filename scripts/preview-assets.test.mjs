// Test for the master-backed preview assets.json (preview-assets.mjs) — G5.
// Run: node preview-assets.test.mjs   (exit 0 = pass, 1 = fail). No deps.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildAssetMap } from './adapt-core.mjs';
import { buildPreviewAssets, collectReferencedSrcs } from './preview-assets.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
let fails = 0;
const ok = (cond, msg) => { if (!cond) { console.error('  ✗ ' + msg); fails++; } else { console.log('  ✓ ' + msg); } };

const catalog = { library: { assets: [
  { assetId: 'hero_a.jpeg', url: 'https://cdn/x/hero_a.jpeg' },
  { assetId: 'scene_b', url: 'https://cdn/x/scene_b.png' },
] } };
const master = { screens: [
  { id: 's1', media: { src: 'hero_a.jpeg' } },                 // resolves (full id)
  { id: 's2', media: { src: 'hero_a' } },                      // resolves (bare-name alias)
  { id: 's3', media: { src: 'scene_b' } },                     // resolves
  { id: 's4', media: { src: 'https://external/img.png' } },    // external URL → not missing
  { id: 's5', media: { src: 'ghost_missing_scene' } },         // MISSING (not in catalog)
] };

console.log('Synthetic fixture');
const r = buildPreviewAssets(catalog, master);
ok(JSON.stringify(r.assets) === JSON.stringify(buildAssetMap(catalog)), 'served map === build-baked map (input-parity)');
ok(r.diagnostics.referencedCount === 5, 'referenced count');
ok(r.diagnostics.missing.length === 1 && r.diagnostics.missing[0] === 'ghost_missing_scene', 'detects the one missing id, ignores external URL + bare-name');
ok(r.diagnostics.ok === false, 'ok=false when something is missing');
ok(r.version.masterHash && r.version.masterHash.length === 64, 'version.masterHash present (sha256)');

console.log('Clean fixture (nothing missing)');
const clean = buildPreviewAssets(catalog, { screens: [{ media: { src: 'scene_b' } }] });
ok(clean.diagnostics.ok === true && clean.diagnostics.missing.length === 0, 'ok=true when all resolve');

console.log('Edge cases');
ok(collectReferencedSrcs({ a: { b: [{ src: 'x' }, { src: 'y' }] } }).sort().join() === 'x,y', 'recursive src collection');
const empty = buildPreviewAssets(null, null);
ok(empty.diagnostics.assetCount === 0 && empty.version === null, 'null catalog/master → empty, no crash');

console.log('Real-world vector: htim catalog + master');
const CAT = path.join(HERE, '..', '..', 'courses', 'htim-full-paged', '_source', 'asset-library.json');
const MAS = path.join(HERE, '..', '..', 'courses', 'htim-full-paged', '_source', 'master-storyboard.json');
if (fs.existsSync(CAT) && fs.existsSync(MAS)) {
  const cat = JSON.parse(fs.readFileSync(CAT, 'utf8'));
  const mraw = JSON.parse(fs.readFileSync(MAS, 'utf8'));
  const m = (mraw.content && mraw.content.screens) ? mraw.content : mraw;
  const rr = buildPreviewAssets(cat, m);
  ok(JSON.stringify(rr.assets) === JSON.stringify(buildAssetMap(cat)), 'htim: served map === build-baked map');
  ok(rr.version.masterHash.startsWith('5d5d6b217443'), 'htim: version stamp consistent with G3');
  ok(typeof rr.diagnostics.ok === 'boolean', `htim: diagnostic runs (missing=${rr.diagnostics.missing.length}/${rr.diagnostics.referencedCount})`);
} else {
  console.log('  ⚠ htim source not present — skipping real-world vector');
}

console.log(fails ? `\nFAIL (${fails})` : '\nPASS');
process.exit(fails ? 1 : 0);
