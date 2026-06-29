// Shared content/version stamp — G3 of preview-rebuild-CONVERGED-v1.md.
//
// The honest-Rebuild design needs ONE version key that both surfaces can compute:
//   • the master-backed PREVIEW route (Engage) stamps `version.hash` into master.json
//   • the SCORM DOWNLOAD zip stamps the same hash into its manifest
// so the UI can show "Preview: <a> · Download: <b> (rebuilding…)" — divergence becomes a
// visible label, never a silent stale-zip lie.
//
// ‼️ PARITY CONTRACT: stableJson + sha256 here MUST be byte-identical to Engage's
// `masterBackedPreview.ts` (sdi-engage-backend) `stableJson`/`contentHash`. Same input
// (the course_master_storyboard master content) → same hash, by construction. If you
// change the canonicalization, change BOTH (this is the resolver-parity lesson applied to
// the version stamp). A parity fixture lives in content-hash.test.mjs.
//
// Pure + dependency-light: uses node:crypto only. Importable by build-course.mjs (Node).

import { createHash } from 'node:crypto';

// Deterministic JSON: object keys sorted recursively; arrays preserve order. Mirrors
// Engage's stableJson EXACTLY (same recursion, same key sort, same JSON.stringify of leaves).
export function stableJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(',')}}`;
}

// sha256 hex of the stable serialization. This is the cross-surface version key.
export function contentHash(value) {
  return createHash('sha256').update(stableJson(value)).digest('hex');
}
