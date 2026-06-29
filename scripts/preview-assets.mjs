// Production assets.json for the master-backed preview — G5 of preview-rebuild-CONVERGED-v1.md.
//
// The preview route must serve the SAME asset map the SCORM build bakes, or "preview = what ships"
// breaks for media. Both sides run the SHARED `buildAssetMap` (adapt-core.mjs) over the SAME catalog
// → input-parity by construction (win1's G5). This module wraps that into the assets.json envelope
// Engage's route serves, and adds the missing-asset DIAGNOSTIC win1 asked for: a master that
// references a logical asset id absent from the catalog surfaces a flag — never a silent broken image.
//
// Pure (no fs/network) so it's testable + reusable on either side. Engage supplies the catalog (its
// course-asset-library) + the master; this returns what to serve.

import { buildAssetMap } from './adapt-core.mjs';
import { contentHash } from './content-hash.mjs';

// Mirrors adapt-core.mjs resolveSrc resolution EXACTLY (lowercase, then ext-stripped fallback), so a
// src counts as "resolvable here" iff the runtime would resolve it from the map. Keep in lockstep with
// resolveSrc — if that changes, change this (the same parity discipline as the resolver/hash).
function resolvesInMap(src, amap) {
  if (!src) return true; // empty src isn't a missing-asset (nothing referenced)
  if (/^(https?:)?\/\//i.test(src) || /^data:/i.test(src)) return true; // already an absolute/data URL
  const s = src.toLowerCase();
  return (s in amap) || (s.replace(/\.[a-z0-9]+$/, '') in amap);
}

// Recursively collect every media src referenced by the master (string values under a `src` key).
// Matches what the runtime feeds through resolveSrc.
export function collectReferencedSrcs(master) {
  const out = new Set();
  (function walk(o) {
    if (Array.isArray(o)) return o.forEach(walk);
    if (o && typeof o === 'object') {
      for (const [k, v] of Object.entries(o)) {
        if (k === 'src' && typeof v === 'string') out.add(v);
        else walk(v);
      }
    }
  })(master);
  return [...out];
}

// catalog: the Engage course-asset-library JSON ({library:{assets:[...]}} or the bare library).
// master:  the course_master_storyboard content (same object the version stamp hashes).
// Returns the assets.json envelope to serve + a diagnostics block (missing ids).
export function buildPreviewAssets(catalog, master) {
  const assets = buildAssetMap(catalog || {});
  const referenced = master ? collectReferencedSrcs(master) : [];
  const missing = referenced.filter((src) => !resolvesInMap(src, assets));
  return {
    assets,
    version: master ? { masterHash: contentHash(master) } : null,
    diagnostics: {
      assetCount: Object.keys(assets).length,
      referencedCount: referenced.length,
      missing,                       // logical ids the master references but the catalog can't resolve
      ok: missing.length === 0,      // false → preview should show a diagnostic, not render broken silently
    },
  };
}
