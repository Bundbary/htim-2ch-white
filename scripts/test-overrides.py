#!/usr/bin/env python3
"""
test-overrides.py — fixture tests for the OL-P1 override resolver (consensus v5 guardrail #3).

Exercises every patch semantic + the sentinel-collision guard. The runtime (boot.js) implements the
same logic; keep them in lock-step. Run: python3 scripts/test-overrides.py  (exit 0 = all pass).
"""
import sys, os
sys.path.insert(0, os.path.dirname(__file__))
import importlib.util
spec = importlib.util.spec_from_file_location("ro", os.path.join(os.path.dirname(__file__), "resolve-overrides.py"))
ro = importlib.util.module_from_spec(spec); spec.loader.exec_module(ro)
resolve, TOMB = ro.resolve, ro.TOMBSTONE

fails = []
def check(name, got, want):
    if got != want:
        fails.append(f"{name}\n    got : {got}\n    want: {want}")

# 1. object deep-merge (untouched siblings survive)
check("deep-merge keeps siblings",
      resolve({"content": {"headline": "A", "body": "B"}}, {"content": {"headline": "A2"}}),
      {"content": {"headline": "A2", "body": "B"}})

# 2. scalar replace
check("scalar replace", resolve({"templateId": "concept"}, {"templateId": "framework"}),
      {"templateId": "framework"})

# 3. array replace (atomic — not merged)
check("array replaces atomically",
      resolve({"content": {"choices": [1, 2, 3]}}, {"content": {"choices": [9]}}),
      {"content": {"choices": [9]}})

# 4. null is a VALUE (not a delete)
check("null is a value", resolve({"content": {"figure": {"src": "x"}}}, {"content": {"figure": None}}),
      {"content": {"figure": None}})

# 5. tombstone deletes the targeted field
check("tombstone deletes field",
      resolve({"content": {"headline": "A", "pullquote": "P"}}, {"content": {"pullquote": TOMB}}),
      {"content": {"headline": "A"}})

# 6. deletion is SCOPED to the patch — base content equal to the sentinel string SURVIVES
check("sentinel in base content is not falsely deleted",
      resolve({"content": {"body": TOMB, "headline": "A"}}, {"content": {"headline": "A2"}}),
      {"content": {"body": TOMB, "headline": "A2"}})

# 7. deleting a deep + a shallow field together; new field added
check("mixed add/replace/delete",
      resolve({"a": 1, "b": {"c": 2, "d": 3}}, {"a": 9, "e": 5, "b": {"d": TOMB}}),
      {"a": 9, "e": 5, "b": {"c": 2}})

# 8. empty patch = identity
check("empty patch identity", resolve({"x": 1}, {}), {"x": 1})

# 9–10. base-hash regression guard (must stay in lock-step with boot.js hashStr; cross-lang parity).
ccspec = importlib.util.spec_from_file_location("cc", os.path.join(os.path.dirname(__file__), "check-override-conflicts.py"))
cc = importlib.util.module_from_spec(ccspec); ccspec.loader.exec_module(cc)
check("hash ascii fixture",  cc.base_hash({"a": 1, "b": "x"}), "acc4fd15")  # == boot.js hashStr (verified in-browser)
check("hash unicode fixture", cc.base_hash({"t": "a—b"}),       "fae868c")  # em dash → UTF-8 bytes; JS parity confirmed

if fails:
    print(f"FAIL ({len(fails)})"); [print("  -", f) for f in fails]; sys.exit(1)
print("ok — 10 override fixtures pass (resolver + hash parity)")
