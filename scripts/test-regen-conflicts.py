#!/usr/bin/env python3
"""
test-regen-conflicts.py — win1 §G oracle, layer 1: the adversarial REGEN no-silent-loss matrix.

`test-overrides.py` proves the RESOLVER semantics (base ⊕ patch). This proves the *regen safety net*:
when upstream content changes UNDER existing overrides, every override must be accounted for as exactly
one of {clean, conflict, orphan} — never silently dropped or misapplied. That's the load-bearing promise
behind "preserve edits, flag changes" (roundtable §A/§G). Silent loss here = a human edit vanishes with
no flag, invisible until too late — so this oracle is a hard gate BEFORE accept-changes wires to a rebuild.

It drives the REAL shipping gate end-to-end: builds temp course dirs + overrides.json, mutates the base
the way a regeneration would, and subprocesses `check-override-conflicts.py` — asserting its
clean/conflict/orphan classification + exit code for each mutation class.

Run: python3 scripts/test-regen-conflicts.py   (exit 0 = all pass)

NOTE (scope): this layer tests the standalone conflict gate (the CI/regen-flow checker, page-level hash).
Layer 2 — verifying the RUNTIME (boot.js) flags the same orphans the gate does, and that positional-id
shifts don't silently MISAPPLY an override to the wrong page — is the browser/adversarial layer (a
suspected runtime orphan gap is flagged in the roundtable; that's where the ultracode fan-out earns its keep).
"""
import json, os, sys, tempfile, shutil, subprocess, re

try: sys.stdout.reconfigure(encoding="utf-8")  # portable arrows/em-dashes on Windows cp1252 stdout
except Exception: pass

HERE = os.path.dirname(__file__)
CHECKER = os.path.join(HERE, 'check-override-conflicts.py')

# import base_hash from the real checker so the _baseHash we stamp matches the gate exactly
import importlib.util
_spec = importlib.util.spec_from_file_location("cc", CHECKER)
cc = importlib.util.module_from_spec(_spec); _spec.loader.exec_module(cc)
base_hash = cc.base_hash

fails = []
def check(name, got, want):
    if got != want:
        fails.append(f"{name}\n    got : {got}\n    want: {want}")

def write_page(course, pid, page):
    d = os.path.join(course, 'pages', pid); os.makedirs(d, exist_ok=True)
    json.dump(page, open(os.path.join(d, 'page.json'), 'w'))

def write_overrides(course, entries):
    # entries: {pid: {"patch": {...}, "base": <page-obj the override was authored against>}}
    pages = {pid: {"patch": e["patch"], "_baseHash": base_hash(e["base"])} for pid, e in entries.items()}
    json.dump({"pages": pages}, open(os.path.join(course, 'overrides.json'), 'w'))

def run_checker(course):
    """Run the real gate; return (exit_code, {'clean':n,'conflicts':n,'orphans':n})."""
    p = subprocess.run([sys.executable, CHECKER, course], capture_output=True, text=True)
    counts = {}
    for key in ('clean', 'conflicts', 'orphans'):
        m = re.search(rf'{key}\s*:\s*(\d+)', p.stdout)
        counts[key] = int(m.group(1)) if m else None
    return p.returncode, counts

def page(headline, body):
    return {"id": "x", "content": {"headline": headline, "body": body}}

# A fresh course: p1, p2, p3. Overrides authored on p1 (edits headline) and p3 (edits body),
# each stamped against the page as it was at author time.
def fresh_course(tmp, p1, p2, p3):
    course = os.path.join(tmp, 'course'); shutil.rmtree(course, ignore_errors=True)
    write_page(course, 'p1', p1); write_page(course, 'p2', p2); write_page(course, 'p3', p3)
    write_overrides(course, {
        'p1': {"patch": {"content": {"headline": "MY EDIT"}}, "base": p1},
        'p3': {"patch": {"content": {"body": "MY EDIT"}},     "base": p3},
    })
    return course

with tempfile.TemporaryDirectory() as tmp:
    A1, A2, A3 = page("h1", "b1"), page("h2", "b2"), page("h3", "b3")

    # 1. BASELINE — base unchanged since authoring → both overrides clean, no conflict/orphan, exit 0.
    c = fresh_course(tmp, A1, A2, A3)
    rc, n = run_checker(c)
    check("baseline: 2 clean / 0 conflict / 0 orphan", (rc, n), (0, {"clean": 2, "conflicts": 0, "orphans": 0}))

    # 2. CHANGE THE OVERRIDDEN FIELD on p1 (upstream rewrote the headline a human had edited) → conflict.
    c = fresh_course(tmp, A1, A2, A3)
    write_page(c, 'p1', page("h1-UPSTREAM-CHANGED", "b1"))
    rc, n = run_checker(c)
    check("change overridden field → conflict (exit 1)", (rc, n["conflicts"], n["orphans"]), (1, 1, 0))

    # 3. CHANGE A NON-OVERRIDDEN FIELD on p1 (upstream changed body; the human only edited headline).
    #    Page-level hashing flags this too — over-flag, but SAFE (never a false-negative). Documented limit.
    c = fresh_course(tmp, A1, A2, A3)
    write_page(c, 'p1', page("h1", "b1-UPSTREAM-CHANGED"))
    rc, n = run_checker(c)
    check("change NON-overridden field on overridden page → still conflict (page-level over-flag)",
          (rc, n["conflicts"]), (1, 1))

    # 4. CHANGE AN UN-OVERRIDDEN PAGE (p2 has no override) → must NOT raise a conflict; p1/p3 stay clean.
    c = fresh_course(tmp, A1, A2, A3)
    write_page(c, 'p2', page("h2-UPSTREAM-CHANGED", "b2-UPSTREAM-CHANGED"))
    rc, n = run_checker(c)
    check("change page with no override → clean (no false conflict)", (rc, n), (0, {"clean": 2, "conflicts": 0, "orphans": 0}))

    # 5. DELETE an overridden page (p3's id vanished — e.g. upstream removed/renamed it) → ORPHAN.
    c = fresh_course(tmp, A1, A2, A3)
    shutil.rmtree(os.path.join(c, 'pages', 'p3'))
    rc, n = run_checker(c)
    check("overridden page deleted → orphan (exit 1)", (rc, n["orphans"]), (1, 1))

    # 6. NO-SILENT-LOSS INVARIANT — the worst failure mode. Across a combined mutation (p1 field changed,
    #    p3 deleted), EVERY authored override must surface as exactly one bucket; clean+conflicts+orphans
    #    must equal the override count (2). A dropped/misapplied override would make the sum < 2 with no flag.
    c = fresh_course(tmp, A1, A2, A3)
    write_page(c, 'p1', page("h1-UPSTREAM", "b1"))
    shutil.rmtree(os.path.join(c, 'pages', 'p3'))
    rc, n = run_checker(c)
    total = (n["clean"] or 0) + (n["conflicts"] or 0) + (n["orphans"] or 0)
    check("no-silent-loss: every override accounted for (clean+conflict+orphan == 2)", total, 2)
    check("combined mutation gates (exit 1: 1 conflict + 1 orphan)", (rc, n["conflicts"], n["orphans"]), (1, 1, 1))

    # ──────────────────────────────────────────────────────────────────────────────────────────────
    # B. REGRESSION fixtures for the ultracode silent-loss audit (override-silent-loss-audit-findings-v1).
    #    The audit found 12 holes the matrix above missed (its fixtures all used CORRECTLY-stamped hashes).
    #    GATE-LEVEL holes lock in here — the T1 null/absent-hash family (H1,H3,H6,H7,H9 = 5 of 12, "the big
    #    one": a null hash used to be treated as clean → the override was exempt from ALL drift detection →
    #    silently clobbered upstream). T2/T4/T5 (keep-my-edit relaunder, course-level, corrupt-file) are
    #    SERVER/RUNTIME fixes invisible to this standalone gate — covered by their own tests, NOT faked here
    #    (see win1's coverage map). T3 (id-reuse) is DEFERRED — tracked below as a tripwire, not a regression.
    def raw_override_course(pages, overrides_raw):
        """Like fresh_course but writes overrides.json VERBATIM, so we can stamp a null/absent _baseHash."""
        course = os.path.join(tmp, 'course'); shutil.rmtree(course, ignore_errors=True)
        for pid, pg in pages.items(): write_page(course, pid, pg)
        json.dump({"pages": overrides_raw}, open(os.path.join(course, 'overrides.json'), 'w'))
        return course

    # 7. T1 / H1,H6,H9 — explicit null `_baseHash` on an UNCHANGED base must be CONFLICT, not clean.
    #    THE regression for the worst hole. If someone reverts the fix (null→clean), this fails loudly.
    c = raw_override_course({'p1': A1}, {'p1': {"patch": {"content": {"headline": "MY EDIT"}}, "_baseHash": None}})
    rc, n = run_checker(c)
    check("T1: null _baseHash on unchanged base → conflict, NOT clean (exit 1)",
          (rc, n["clean"], n["conflicts"]), (1, 0, 1))

    # 8. T1 / H7 — ABSENT `_baseHash` key (legacy/migrated override) → same: provenance unknown → conflict.
    c = raw_override_course({'p1': A1}, {'p1': {"patch": {"content": {"headline": "MY EDIT"}}}})
    rc, n = run_checker(c)
    check("T1: absent _baseHash key → conflict (provenance unknown), NOT clean",
          (rc, n["clean"], n["conflicts"]), (1, 0, 1))

    # 9. T1 / H3 — null hash + a CHANGED base → still conflict (never a silent clean-and-clobber).
    c = raw_override_course({'p1': page("h1-UPSTREAM", "b1")},
                            {'p1': {"patch": {"content": {"headline": "MY EDIT"}}, "_baseHash": None}})
    rc, n = run_checker(c)
    check("T1: null _baseHash + changed base → conflict (no silent clobber)", (rc, n["conflicts"]), (1, 1))

    # T3 (id-reuse, H4/H5) was FIXED forward-only (option b, 41570735): new overrides store
    #   `_identity = hash(id+title+chapter)`; the gate flags a conflict when stored `_identity` != current,
    #   ONLY when `_identity` is present. Non-breaking — legacy overrides without it are intentionally not
    #   retrofitted (the accepted residual of option b). Fixtures 10–12 lock in BOTH halves.
    def identity_course(page_content, override_entry, manifest_pages):
        """Course WITH a course.json/chapter manifest so build_identity_map() can compute current identity."""
        course = os.path.join(tmp, 'course'); shutil.rmtree(course, ignore_errors=True)
        write_page(course, 'p1', page_content)
        json.dump({"chapters": [{"json": "ch01.json"}]}, open(os.path.join(course, 'course.json'), 'w'))
        json.dump({"chapterId": "c1", "pages": manifest_pages}, open(os.path.join(course, 'ch01.json'), 'w'))
        json.dump({"pages": {"p1": override_entry}}, open(os.path.join(course, 'overrides.json'), 'w'))
        return course
    ident = lambda pid, title, chap: base_hash({"id": pid, "title": title, "chapter": chap})
    stub = {"id": "x", "content": {"v": 1}}

    # 10. T3 forward-only RESIDUAL (by design, option b): a LEGACY override (no `_identity`) on a byte-identical
    #     id-reused page is NOT retrofitted → clean. Documented + asserted so it's intentional, not a surprise;
    #     if someone makes identity retroactive/breaking, this flips and forces a conscious update.
    c = raw_override_course({'p1': stub}, {'p1': {"patch": {"content": {"note": "MY EDIT"}}, "_baseHash": base_hash(stub)}})
    rc, n = run_checker(c)
    check("T3 forward-only residual: legacy override w/o _identity NOT retrofitted → clean (option-b by design)",
          (rc, n["clean"]), (0, 1))

    # 11. T3 FIXED — an override stamped with `_identity` of the page it was authored against, whose id was
    #     REUSED by a different page (same byte-identical content, different title) → conflict (id-reuse caught).
    c = identity_course(stub,
                        {"patch": {"content": {"note": "MY EDIT"}}, "_baseHash": base_hash(stub),
                         "_identity": ident("p1", "OLD title", "c1")},   # authored against the OLD page
                        [{"id": "p1", "title": "NEW title"}])            # id reused → current identity differs
    rc, n = run_checker(c)
    check("T3 fixed: id-reuse with stored _identity → conflict, NOT clean (exit 1)", (rc, n["conflicts"]), (1, 1))

    # 12. T3 control — MATCHING `_identity` (same id+title+chapter) must stay clean: the identity check is
    #     specific to id-reuse, it must not false-flag a genuine, unchanged override.
    c = identity_course(stub,
                        {"patch": {"content": {"note": "MY EDIT"}}, "_baseHash": base_hash(stub),
                         "_identity": ident("p1", "SAME title", "c1")},
                        [{"id": "p1", "title": "SAME title"}])
    rc, n = run_checker(c)
    check("T3 fixed: matching _identity → clean (no false id-reuse flag)",
          (rc, n), (0, {"clean": 1, "conflicts": 0, "orphans": 0}))

if fails:
    print(f"FAIL ({len(fails)})"); [print("  - " + f) for f in fails]; sys.exit(1)
print("ok — 12 regen no-silent-loss fixtures pass (gate matrix + T1 null-hash + T3 id-reuse audit regressions)")
