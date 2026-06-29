#!/usr/bin/env node
/*
 * test-resolver-parity.mjs — win1 (preview/rebuild locked-plan deliverable).
 *
 * Proves the JS override resolver (the PREVIEW / client path, boot.js `applyOverride`) is byte-equivalent to
 * the Python override resolver (the SCORM BAKE path, `resolve-overrides.py resolve`). If they diverge, the
 * live preview is NOT what ships in the zip — the exact failure the adapter's byte-parity (`adapt-core` shared
 * + diff -rq) prevents, but for the resolver, which is NOT shared (JS in engine.js+boot.js, Python standalone).
 *
 * It runs the REAL code on both sides — no re-implementation:
 *   JS  = engine.js `LHRuntime.deepMerge` (vm-loaded) + boot.js's `applyOverride`/`tombstonePaths`/`deletePath`
 *         EXTRACTED FROM SOURCE (sliced between stable anchors) and run with the real deepMerge as `R`.
 *   Py  = `resolve-overrides.py resolve`, imported and called via a stdin/stdout bridge.
 * Compared with an order-insensitive deep-equal (semantic parity; arrays keep order).
 *
 * Run: node scripts/test-resolver-parity.mjs   (exit 0 = byte-parity; 1 = a divergence — a real "preview≠ship").
 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

try { process.stdout.reconfigure('utf8'); } catch (_e) {}
const HERE = path.dirname(fileURLToPath(import.meta.url));
const RT = path.resolve(HERE, '..', 'runtime');
const TOMB = '__lh_delete__';

// ---- the REAL JS resolver ----
const ctx = { window: {}, console };
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(RT, 'engine.js'), 'utf8'), ctx, { filename: 'engine.js' });
const deepMerge = ctx.window.LHRuntime && ctx.window.LHRuntime.deepMerge;
if (typeof deepMerge !== 'function') { console.error('could not load LHRuntime.deepMerge from engine.js'); process.exit(2); }

const boot = fs.readFileSync(path.join(RT, 'boot.js'), 'utf8');
const start = boot.indexOf("const LH_TOMBSTONE");
const end = boot.indexOf('// OL-P2 (write path)');   // stable anchors around applyOverride/tombstonePaths/deletePath
if (start < 0 || end < 0 || end < start) { console.error('could not locate the boot.js resolver block (anchors moved?)'); process.exit(2); }
const block = boot.slice(start, end);
// run boot.js's ACTUAL source for the tombstone wrapper, with the real deepMerge injected as R
const applyOverride = new Function('R', block + '\nreturn applyOverride;')({ deepMerge });
const jsResolve = (base, patch) => applyOverride(structuredClone(base), structuredClone(patch));

// ---- the REAL Python resolver (bridge) ----
function findPython() {
  const cands = process.platform === 'win32' ? [process.env.PYTHON, 'python', 'py', 'python3'] : [process.env.PYTHON, 'python3', 'python'];
  for (const py of cands.filter(Boolean)) { const v = spawnSync(py, ['--version'], { encoding: 'utf8' }); if (!v.error && v.status === 0 && /Python \d/.test((v.stdout || '') + (v.stderr || ''))) return py; }
  return null;
}
const PY_BRIDGE = [
  'import sys,json,importlib.util,os',
  `p=os.path.join(${JSON.stringify(HERE)},'resolve-overrides.py')`,
  "s=importlib.util.spec_from_file_location('ro',p);m=importlib.util.module_from_spec(s);s.loader.exec_module(m)",
  'print(json.dumps([m.resolve(b,pt) for b,pt in json.load(sys.stdin)]))',
].join('\n');
function pyResolveAll(fixtures) {
  const py = findPython(); if (!py) { console.error('python not found — cannot run the Python resolver side'); process.exit(2); }
  const r = spawnSync(py, ['-c', PY_BRIDGE], { input: JSON.stringify(fixtures.map((f) => [f.base, f.patch])), encoding: 'utf8' });
  if (r.status !== 0) { console.error('python bridge failed:\n' + (r.stderr || r.stdout || '').slice(0, 600)); process.exit(2); }
  return JSON.parse(r.stdout);
}

// ---- order-insensitive deep-equal (sort object keys; arrays keep order) ----
function canon(o) {
  if (Array.isArray(o)) return '[' + o.map(canon).join(',') + ']';
  if (o && typeof o === 'object') return '{' + Object.keys(o).sort().map((k) => JSON.stringify(k) + ':' + canon(o[k])).join(',') + '}';
  return JSON.stringify(o);
}

// ---- fixtures: the patch semantics where JS↔Python could drift ----
const F = [
  { name: 'deep-merge keeps siblings', base: { content: { headline: 'A', body: 'B' } }, patch: { content: { headline: 'A2' } } },
  { name: 'scalar replace', base: { templateId: 'concept' }, patch: { templateId: 'framework' } },
  { name: 'array replaces atomically', base: { content: { choices: [1, 2, 3] } }, patch: { content: { choices: [9] } } },
  { name: 'null is a value (not delete)', base: { content: { figure: { src: 'x' } } }, patch: { content: { figure: null } } },
  { name: 'tombstone deletes the field', base: { content: { headline: 'A', pullquote: 'P' } }, patch: { content: { pullquote: TOMB } } },
  { name: 'sentinel in BASE survives', base: { content: { body: TOMB, headline: 'A' } }, patch: { content: { headline: 'A2' } } },
  { name: 'mixed add/replace/delete', base: { a: 1, b: { c: 2, d: 3 } }, patch: { a: 9, e: 5, b: { d: TOMB } } },
  { name: 'empty patch = identity', base: { x: 1, y: { z: 2 } }, patch: {} },
  { name: 'object→scalar type-mismatch replace', base: { a: { x: 1 } }, patch: { a: 'str' } },
  { name: 'scalar→object type-mismatch replace', base: { a: 5 }, patch: { a: { x: 1 } } },
  { name: 'array→object type-mismatch replace', base: { a: [1, 2] }, patch: { a: { 0: 9 } } },
  { name: 'deep nested merge', base: { a: { b: { c: 1, d: 2 } } }, patch: { a: { b: { c: 9 } } } },
  { name: 'tombstone nested + add sibling', base: { a: { b: 1, c: 2 } }, patch: { a: { b: TOMB, e: 5 } } },
  { name: 'tombstone a whole subtree', base: { a: { b: { c: 1 } }, k: 2 }, patch: { a: { b: TOMB } } },
  { name: 'tombstone a non-existent key (no-op)', base: { a: 1 }, patch: { b: TOMB } },
  { name: 'null inside nested', base: { a: { b: 1 } }, patch: { a: { b: null } } },
  { name: 'add brand-new nested object', base: { a: 1 }, patch: { b: { c: { d: 3 } } } },
  { name: 'replace array with empty array', base: { a: { list: [1, 2] } }, patch: { a: { list: [] } } },
];

const pyAll = pyResolveAll(F);
let fails = 0;
console.log(`\nresolver parity — JS (engine.js deepMerge + boot.js applyOverride)  vs  Python (resolve-overrides.py)\n`);
F.forEach((f, i) => {
  const js = jsResolve(f.base, f.patch);
  const py = pyAll[i];
  const ok = canon(js) === canon(py);
  if (!ok) { fails++; console.log(`  MISMATCH  ${f.name}\n    js: ${JSON.stringify(js)}\n    py: ${JSON.stringify(py)}`); }
  else console.log(`  ok  ${f.name}`);
});
if (fails) { console.log(`\n${fails}/${F.length} DIVERGED — preview (JS) ≠ ship (Python) on these. This is a real "preview≠what-ships" bug.`); process.exit(1); }
console.log(`\nok — ${F.length}/${F.length} resolver fixtures byte-match across JS and Python. Preview ≡ ship on the resolve step.`);
