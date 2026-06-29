#!/usr/bin/env python3
"""
regen-diff.py — change-scoping sign-off gate for the course pipeline.

Compares two generated course trees (a BASELINE vs a CANDIDATE) and reports a precise,
field-level changeset, categorized by kind:
    content   — content.* (wording the learner sees)
    treatment — templateId / template / layout / settings / advance (how a block renders/gates)
    media     — images / content.figure (which photo)
    structural— id / source / seq / objectiveId, and pages added/removed (the dangerous churn)
    cosmetic  — updatedAt and friends (editor-save noise; hidden unless --include-cosmetic)

Use it to confirm a regeneration changed ONLY what review requested. Exit code is 1 when there
are SUBSTANTIVE (non-cosmetic) changes, else 0 — so it doubles as a CI/sign-off gate.

  usage: regen-diff.py [--json] [--include-cosmetic] [--quiet] [--max-val N] <baseline_dir> <candidate_dir>

Typical: regenerate the candidate with adapt-storyboard.py, then diff vs the committed course
(see the companion regen-check.sh for the one-command full-course gate).
"""
import json, sys, os

COSMETIC_PATHS = {'updatedAt'}
# kinds that don't count as a substantive change and are hidden unless --include-cosmetic.
# 'debug' = _debug.source, which only mirrors the storyboard block (redundant with content.*).
NONSUBSTANTIVE = {'cosmetic', 'debug'}

def load_pages(course_dir):
    pages = {}
    pdir = os.path.join(course_dir, 'pages')
    if not os.path.isdir(pdir):
        return pages
    for pid in sorted(os.listdir(pdir)):
        f = os.path.join(pdir, pid, 'page.json')
        if os.path.isfile(f):
            try:
                pages[pid] = json.load(open(f))
            except Exception as e:
                pages[pid] = {'_loaderror': str(e)}
    return pages

def load_json(path):
    try:
        return json.load(open(path))
    except Exception:
        return None

def flatten(obj, prefix=''):
    """JSON -> {dotted.path: leaf}. Lists compared as a whole (order matters) to keep diffs legible."""
    out = {}
    if isinstance(obj, dict):
        for k, v in obj.items():
            out.update(flatten(v, f'{prefix}.{k}' if prefix else k))
    elif isinstance(obj, list):
        out[prefix] = json.dumps(obj, ensure_ascii=False)
    else:
        out[prefix] = obj
    return out

def classify(path):
    if path in COSMETIC_PATHS:
        return 'cosmetic'
    top = path.split('.')[0]
    if top == '_debug':
        return 'debug'  # raw source echo — hidden by default (mirrors content.*)
    if path.startswith('content.figure') or top == 'images':
        return 'media'
    if top in ('templateId', 'template', 'layout', 'settings', 'advance',
               'defaultStyle', 'theme', 'skin', 'panel'):  # last 4 = course-level styling
        return 'treatment'
    if top in ('id', 'source', 'seq', 'objectiveId', 'navigation', 'chapters'):
        return 'structural'
    if top == 'content' or path == 'title':  # title is user-facing (derived from headline)
        return 'content'
    return 'other'

def diff_obj(a, b):
    fa, fb = flatten(a or {}), flatten(b or {})
    changes = []
    for k in sorted(set(fa) | set(fb)):
        va, vb = fa.get(k, '<absent>'), fb.get(k, '<absent>')
        if va != vb:
            changes.append({'path': k, 'old': va, 'new': vb, 'kind': classify(k)})
    return changes

def trunc(v, n):
    s = v if isinstance(v, str) else json.dumps(v, ensure_ascii=False)
    return s if len(s) <= n else s[:n - 1] + '…'

def main():
    args = sys.argv[1:]
    as_json = '--json' in args;          args = [a for a in args if a != '--json']
    inc_cos = '--include-cosmetic' in args; args = [a for a in args if a != '--include-cosmetic']
    quiet = '--quiet' in args;           args = [a for a in args if a != '--quiet']
    maxval = 70
    if '--max-val' in args:
        i = args.index('--max-val'); maxval = int(args[i + 1]); del args[i:i + 2]
    if len(args) != 2:
        print(__doc__); sys.exit(2)
    base_dir, cand_dir = args

    base, cand = load_pages(base_dir), load_pages(cand_dir)
    base_ids, cand_ids = set(base), set(cand)
    added = sorted(cand_ids - base_ids)
    removed = sorted(base_ids - cand_ids)
    common = sorted(base_ids & cand_ids)

    page_changes = {}          # pid -> [changes]
    for pid in common:
        ch = diff_obj(base[pid], cand[pid])
        if ch:
            page_changes[pid] = ch
    course_changes = diff_obj(load_json(os.path.join(base_dir, 'course.json')),
                              load_json(os.path.join(cand_dir, 'course.json')))

    # tallies (substantive = everything except cosmetic)
    kind_tally = {}
    substantive_pages = set()
    for pid, ch in page_changes.items():
        for c in ch:
            kind_tally[c['kind']] = kind_tally.get(c['kind'], 0) + 1
            if c['kind'] not in NONSUBSTANTIVE:
                substantive_pages.add(pid)
    for c in course_changes:
        kind_tally[c['kind']] = kind_tally.get(c['kind'], 0) + 1

    cosmetic_only_pages = [pid for pid, ch in page_changes.items()
                           if all(c['kind'] in NONSUBSTANTIVE for c in ch)]
    substantive = bool(added or removed or substantive_pages
                       or any(c['kind'] not in NONSUBSTANTIVE for c in course_changes))

    if as_json:
        print(json.dumps({
            'baseline': base_dir, 'candidate': cand_dir,
            'added': added, 'removed': removed,
            'pageChanges': page_changes, 'courseChanges': course_changes,
            'kindTally': kind_tally, 'substantive': substantive,
        }, indent=2, ensure_ascii=False))
        sys.exit(1 if substantive else 0)

    print(f"REGEN-DIFF")
    print(f"  baseline : {base_dir}  ({len(base)} pages)")
    print(f"  candidate: {cand_dir}  ({len(cand)} pages)")
    shown_changed = [p for p in page_changes if p not in cosmetic_only_pages or inc_cos]
    print(f"  + added   : {len(added)}")
    print(f"  - removed : {len(removed)}")
    print(f"  ~ changed : {len(shown_changed)}" +
          (f"   (+{len(cosmetic_only_pages)} noise-only, hidden — use --include-cosmetic)"
           if cosmetic_only_pages and not inc_cos else ""))
    if kind_tally:
        print("  by kind  : " + ", ".join(f"{k}={v}" for k, v in sorted(kind_tally.items())))

    if not quiet:
        for pid in added:
            print(f"\n+ {pid}  [ADDED]")
        for pid in removed:
            print(f"\n- {pid}  [REMOVED]")
        for pid in sorted(page_changes):
            shown = [c for c in page_changes[pid] if c['kind'] not in NONSUBSTANTIVE or inc_cos]
            if not shown:
                continue
            kinds = ",".join(sorted({c['kind'] for c in shown}))
            print(f"\n~ {pid}  [{kinds}]")
            for c in shown:
                print(f"    {c['path']}:  {trunc(c['old'], maxval)}  ->  {trunc(c['new'], maxval)}")
        shown_course = [c for c in course_changes if c['kind'] not in NONSUBSTANTIVE or inc_cos]
        if shown_course:
            print(f"\ncourse.json:")
            for c in shown_course:
                print(f"    {c['path']}:  {trunc(c['old'], maxval)}  ->  {trunc(c['new'], maxval)}  [{c['kind']}]")

    course_subst = sum(1 for c in course_changes if c['kind'] not in NONSUBSTANTIVE)
    verdict = "SUBSTANTIVE CHANGES present" if substantive else "no substantive changes (noise only)"
    print(f"\nSUMMARY: {len(added)} added, {len(removed)} removed, {len(substantive_pages)} pages "
          f"substantively changed, {course_subst} course-level. {verdict}.")
    sys.exit(1 if substantive else 0)

if __name__ == '__main__':
    main()
