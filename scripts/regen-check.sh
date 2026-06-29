#!/usr/bin/env bash
# regen-check.sh — one-command change-scoping sign-off gate for htim-full-paged.
# Regenerates the full course from the COMMITTED CANONICAL SOURCE (the approved master storyboard +
# asset catalog under _source/) into a temp tree, then diffs it against the committed course so a
# reviewer sees EXACTLY what changed. Exit 1 if substantive changes exist.
#
# The source is the MASTER (single source of truth: correct chapter order + framing, all from Engage).
# There is deliberately NO hand-specified chapter order here — it comes from the master — so the
# wrong-order/missing-framing mistake is structurally impossible to reproduce.
#
#   usage: regen-check.sh [<committed_course_dir>]
#   default: ../courses/htim-full-paged   (relative to course-engine/)
#
# Pass extra flags to regen-diff via REGEN_DIFF_ARGS, e.g. REGEN_DIFF_ARGS="--include-cosmetic".
set -euo pipefail
cd "$(dirname "$0")/.."   # course-engine/

COMMITTED="${1:-../courses/htim-full-paged}"
MASTER="$COMMITTED/_source/master-storyboard.json"
CATALOG="$COMMITTED/_source/asset-library.json"
TMP="$(mktemp -d /tmp/regen-check.XXXXXX)"
trap 'rm -rf "$TMP"' EXIT

[ -f "$MASTER" ] || { echo "missing canonical master: $MASTER" >&2; exit 2; }
ASSETS=(); [ -f "$CATALOG" ] && ASSETS=(--assets "$CATALOG") || echo "note: no asset catalog at $CATALOG — images won't resolve in the candidate" >&2

echo "regenerating candidate from master -> $TMP/candidate ..." >&2
node scripts/adapt-storyboard.mjs --master "$MASTER" "${ASSETS[@]}" "$TMP/candidate" htim-full-paged "Hospitality That Includes Me (full)" >/dev/null

echo "" >&2
python3 scripts/regen-diff.py ${REGEN_DIFF_ARGS:-} "$COMMITTED" "$TMP/candidate"
DIFF_RC=$?

# OL-P3: if the committed course carries overrides, flag any whose base changed in this regen.
if [ -f "$COMMITTED/overrides.json" ]; then
  echo "" >&2
  python3 scripts/check-override-conflicts.py "$TMP/candidate" "$COMMITTED/overrides.json"
  CONFLICT_RC=$?
else
  CONFLICT_RC=0
fi
[ "$DIFF_RC" -ne 0 ] && exit "$DIFF_RC"
exit "$CONFLICT_RC"
