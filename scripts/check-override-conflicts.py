#!/usr/bin/env python3
"""
check-override-conflicts.py — OL-P3 conflict detection (consensus v4 §6c).

An override entry records the `_baseHash` of the clean base it was authored against. After a
regeneration the base may change; if a page's CURRENT base hash no longer matches its override's
`_baseHash`, the storyboard changed UNDER the edit and the override needs human review (it may be
stale, or now imply a different treatment). Also flags ORPHANS (override targets a page that no
longer exists — e.g. a positional-id shift).

The hash MUST match the runtime/editor (boot.js): djb2 over the UTF-8 bytes of the canonical
stable-JSON (sorted keys). Exit 1 if any conflict/orphan, so the regen flow can gate on it.

  usage: check-override-conflicts.py <course_dir> [overrides.json]
"""
import json, sys, os

def canonical(o):
    """Canonical stable-JSON identical to boot.js stableStringify: sorted keys, JSON value form, no spaces."""
    if isinstance(o, list):
        return '[' + ','.join(canonical(x) for x in o) + ']'
    if isinstance(o, dict):
        return '{' + ','.join(json.dumps(k, ensure_ascii=False) + ':' + canonical(o[k]) for k in sorted(o.keys())) + '}'
    return json.dumps(o, ensure_ascii=False)

def base_hash(obj):
    h = 5381
    for byte in canonical(obj).encode('utf-8'):
        h = ((h << 5) + h + byte) & 0xFFFFFFFF   # djb2; matches boot.js hashStr over UTF-8 bytes
    return format(h, 'x')

def build_identity_map(course):
    """pageId -> base_hash({id,title,chapter}), parity with boot.js identityHashOf (manifest id+title+chapter)."""
    idmap = {}
    try:
        cj = json.load(open(os.path.join(course, 'course.json')))
        for ch in cj.get('chapters', []):
            chf = os.path.join(course, ch.get('json', '') if isinstance(ch, dict) else '')
            if not os.path.isfile(chf):
                continue
            chd = json.load(open(chf))
            cid = chd.get('chapterId', '')
            for p in chd.get('pages', []):
                pid = p.get('id')
                if pid:
                    idmap[pid] = base_hash({'id': pid, 'title': p.get('title') or '', 'chapter': cid})
    except Exception:
        pass
    return idmap

def main():
    if len(sys.argv) < 2:
        print(__doc__); sys.exit(2)
    course = sys.argv[1]
    ovp = sys.argv[2] if len(sys.argv) > 2 else os.path.join(course, 'overrides.json')
    if not os.path.isfile(ovp):
        print("no overrides.json — nothing to check"); sys.exit(0)
    pages = (json.load(open(ovp)) or {}).get('pages', {})
    idmap = build_identity_map(course)  # T3: pageId -> identity hash (id+title+chapter), parity with boot.js identityHashOf
    clean, conflicts, orphans = [], [], []
    for pid, entry in pages.items():
        pf = os.path.join(course, 'pages', pid, 'page.json')
        if not os.path.isfile(pf):
            orphans.append(pid); continue
        cur = base_hash(json.load(open(pf)))
        stored = entry.get('_baseHash')
        sid = entry.get('_identity')
        if stored is None:
            conflicts.append((pid, '(none)', cur))  # no _baseHash = provenance unknown → flag for review, NOT clean (was a silent-loss hole: a null hash exempted the override from all drift detection)
        elif stored == cur:
            # base content matches — but T3: if the stored identity differs, this page-id was REUSED for a
            # different page with byte-identical content (the base hash can't see it; the identity can).
            if sid and idmap.get(pid) and sid != idmap[pid]:
                conflicts.append((pid, 'id-reuse', idmap.get(pid)))
            else:
                clean.append(pid)
        else:
            conflicts.append((pid, stored, cur))
    print(f"OVERRIDE CONFLICTS  ({len(pages)} override(s) in {ovp})")
    print(f"  clean     : {len(clean)}")
    print(f"  conflicts : {len(conflicts)}  (base changed under the edit — needs review)")
    print(f"  orphans   : {len(orphans)}  (override targets a page that no longer exists)")
    for pid, s, c in conflicts:
        print(f"    ⚠ {pid}  stored={s} current={c}")
    for pid in orphans:
        print(f"    ⚠ {pid}  [orphan]")
    sys.exit(1 if (conflicts or orphans) else 0)

if __name__ == '__main__':
    main()
