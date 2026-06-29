#!/usr/bin/env bash
# Build the SDI Engage drop-in bundle from our course-engine source.
# Produces a single course.js (our renderers + mount adapter) + course.css (core+richpage+skin)
# that REPLACE Engage's courseware-runtime/components/course.{js,css} — the packager inlines them,
# so every Engage seam (co-review client-preview / assembled-preview / SCORM index.html) renders
# through our engine. Re-run after changing richpage.js / engage-mount.js / core.css / a skin.
#   usage: scripts/build-engage-bundle.sh [skin] [outdir]   (default skin=beacon, outdir=dist/engage)
set -eu
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SKIN="${1:-beacon}"; OUT="${2:-$HERE/dist/engage}"
mkdir -p "$OUT"
{ echo "/* SDI Engage drop-in: LH course engine (richpage.js + engage-mount.js). Exposes window.Course.mount. */"
  echo "window.LH_SKIN_BUNDLED=true;"
  cat "$HERE/runtime/richpage.js"; echo; cat "$HERE/runtime/engage-mount.js"
} > "$OUT/course.js"
{ cat "$HERE/styles/core.css"; echo; cat "$HERE/styles/richpage.css"; echo; cat "$HERE/skins/$SKIN.css"; } > "$OUT/course.css"
echo "built $OUT/course.js ($(wc -c < "$OUT/course.js") bytes) + course.css ($(wc -c < "$OUT/course.css") bytes) [skin=$SKIN]"
echo "deploy: scp $OUT/course.{js,css} -> sdi-engage-backend/courseware-runtime/components/"
