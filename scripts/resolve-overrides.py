#!/usr/bin/env python3
"""
resolve-overrides.py — OL-P1 build/CLI resolver: materialize a RESOLVED course tree (base ⊕ overrides).

The course is compiled from two sources (consensus v4 §4): the clean adapter BASE and a sparse
human-edited OVERRIDE layer. This applies the overrides onto the base and writes a resolved tree —
the thing the learner/package consumes. The runtime applies the SAME logic at load for preview
(boot.js); this CLI is the build-side and the test oracle (the two must match).

Patch semantics (consensus v4 §6b.2): objects deep-merge; scalars + arrays REPLACE; `null` is a value.
Deletion uses an explicit TOMBSTONE sentinel (since null is a value). Arrays replace atomically.

  usage: resolve-overrides.py <base_course_dir> <out_resolved_dir> [overrides.json]
         (default overrides path: <base_course_dir>/overrides.json; absent → resolved == base)
"""
import json, sys, os, shutil

TOMBSTONE = "__lh_delete__"

def deep_merge(base, patch):
    """objects merge; scalars/arrays/type-mismatch replace; null is a value (ratified rule)."""
    if not isinstance(patch, dict) or not isinstance(base, dict):
        return patch
    out = dict(base)
    for k, v in patch.items():
        if isinstance(v, dict) and isinstance(out.get(k), dict):
            out[k] = deep_merge(out[k], v)
        else:
            out[k] = v
    return out

def tombstone_paths(patch, prefix=()):
    """Paths (tuples) the PATCH marks for deletion. Scoped to the patch — NOT a global sweep — so
    real base content that legitimately contains the sentinel string is never falsely deleted
    (Hermes v5 guardrail: protect against literal sentinel collisions)."""
    out = []
    if isinstance(patch, dict):
        for k, v in patch.items():
            if v == TOMBSTONE:
                out.append(prefix + (k,))
            elif isinstance(v, dict):
                out += tombstone_paths(v, prefix + (k,))
    return out

def delete_path(obj, path):
    for k in path[:-1]:
        if not isinstance(obj, dict) or k not in obj:
            return
        obj = obj[k]
    if isinstance(obj, dict):
        obj.pop(path[-1], None)

def resolve(base, patch):
    """base ⊕ patch: deep-merge, then delete exactly the paths the patch tombstoned (wraps merge)."""
    merged = deep_merge(base, patch)
    for p in tombstone_paths(patch):
        delete_path(merged, p)
    return merged

def main():
    if len(sys.argv) < 3:
        print(__doc__); sys.exit(2)
    base_dir, out_dir = sys.argv[1], sys.argv[2]
    ov_path = sys.argv[3] if len(sys.argv) > 3 else os.path.join(base_dir, 'overrides.json')

    overrides = {}
    if os.path.isfile(ov_path):
        doc = json.load(open(ov_path))
        overrides = (doc or {}).get('pages', {})

    if os.path.exists(out_dir):
        shutil.rmtree(out_dir)
    shutil.copytree(base_dir, out_dir, ignore=shutil.ignore_patterns('overrides.json', 'overrides.sample.json'))

    resolved_titles = {}   # pageId -> resolved title, to propagate into manifests
    applied = 0
    for pid, ov in overrides.items():
        page_file = os.path.join(out_dir, 'pages', pid, 'page.json')
        if not os.path.isfile(page_file):
            print(f"  warn: override targets unknown page '{pid}' (skipped)", file=sys.stderr)
            continue
        base_page = json.load(open(os.path.join(base_dir, 'pages', pid, 'page.json')))
        resolved = resolve(base_page, ov.get('patch', {}))
        json.dump(resolved, open(page_file, 'w'), indent=2)
        resolved_titles[pid] = resolved.get('title')
        applied += 1

    # propagate resolved titles into chapter manifests so the menu label tracks an overridden headline
    course = json.load(open(os.path.join(out_dir, 'course.json')))
    for ch in course.get('chapters', []):
        mpath = os.path.join(out_dir, ch['json'])
        man = json.load(open(mpath))
        changed = False
        for entry in man.get('pages', []):
            if entry['id'] in resolved_titles and resolved_titles[entry['id']] not in (None, entry.get('title')):
                entry['title'] = resolved_titles[entry['id']]; changed = True
        if changed:
            json.dump(man, open(mpath, 'w'), indent=2)

    print(f"resolved {applied} override(s) -> {out_dir}" if applied
          else f"no overrides applied (resolved == base) -> {out_dir}")

if __name__ == '__main__':
    main()
