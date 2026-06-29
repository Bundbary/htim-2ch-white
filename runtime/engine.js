/*
 * LH course runtime engine (yoga2) — the course-level machinery that sits on top of
 * the existing single-page renderer (render.js) and the existing tracking seam.
 * Pure logic: vocabulary normalization, manifest loading, gating, and sticky progression.
 * No DOM/CSS here (boot.js does the wiring). Browser global: window.LHRuntime.
 */
(function () {
  const LHRuntime = (window.LHRuntime = window.LHRuntime || {});

  // --- Canonical vocabulary (adopted in contract v4: htim-* themes, semantic layout IDs) ---
  // Authored JSON uses canonical IDs; legacy mockup/editor names are accepted as aliases but
  // never saved. The renderer's CSS still uses layout-<x> classes, so toRenderLayout() maps
  // canonical IDs to the class token the current render.js expects (an implementation detail).
  const LAYOUT_ALIASES = {
    lowerleft: 'lower-left-editorial',
    'atmos-lowerleft': 'lower-left-editorial',
    'layout-lowerleft': 'lower-left-editorial',
    'lower-left': 'lower-left-editorial',
    'atmos-split': 'split', 'layout-split': 'split',
    'atmos-card': 'card', 'layout-card': 'card',
    'atmos-band': 'band', 'layout-band': 'band',
    'atmos-minimal': 'minimal', 'layout-minimal': 'minimal',
    'atmos-centered': 'centered', 'layout-centered': 'centered'
  };
  const CANONICAL_LAYOUTS = ['centered', 'lower-left-editorial', 'split', 'card', 'band', 'minimal'];
  // render.js's CSS class tokens (it has not yet adopted the long name).
  const RENDER_LAYOUT = { 'lower-left-editorial': 'lowerleft' };

  function normalizeTheme(input) {
    if (input === 'brand' || input === 'midnight' || input === 'dusk' || input === 'lakeside') return 'htim-primary';
    if (input === 'daybreak') return 'htim-paper';
    return input || 'htim-primary';
  }
  function normalizeLayout(input) {
    if (!input) return 'centered';
    if (CANONICAL_LAYOUTS.includes(input)) return input;
    return LAYOUT_ALIASES[input] || 'centered';
  }
  // Canonical layout id -> the class token render.js currently keys on.
  function toRenderLayout(canonical) {
    return RENDER_LAYOUT[canonical] || canonical;
  }

  LHRuntime.normalizeTheme = normalizeTheme;
  LHRuntime.normalizeLayout = normalizeLayout;
  LHRuntime.toRenderLayout = toRenderLayout;

  // --- Loader: course -> chapter -> page. Manifests are static (this slice); pages come
  // from the existing content API (Hermes's course-content-api, mounted at /api/course-content). ---
  async function fetchJson(url) {
    const res = await fetch(url, { cache: 'no-cache' });
    if (!res.ok) throw new Error(`fetch ${url} -> ${res.status}`);
    return res.json();
  }
  async function loadCourse(courseUrl = 'course.json') {
    // Baked bundle (offline / double-click): the build emits window.LH_COURSE + window.LH_CHAPTERS,
    // so we boot with NO fetch (file:// blocks fetch of local files).
    if (typeof window !== 'undefined' && window.LH_COURSE) {
      const course = LHRuntime.clone(window.LH_COURSE);
      const chapters = (course.chapters || []).map((ch) => LHRuntime.clone((window.LH_CHAPTERS || {})[ch.json]));
      return { course, chapters };
    }
    const course = await fetchJson(courseUrl);
    // Resolve each chapter manifest RELATIVE to the course.json URL, so a per-course content base
    // (e.g. /course-content/<course>/course.json) pulls its chapters from the same folder.
    const base = (typeof document !== 'undefined') ? new URL(courseUrl, document.baseURI) : null;
    const chapters = [];
    for (const ch of course.chapters || []) {
      chapters.push(await fetchJson(base ? new URL(ch.json, base).href : ch.json));
    }
    return { course, chapters };
  }
  async function loadPage(courseId, pageId) {
    // Baked-in content (offline/learner bundle): the build emits window.LH_CONTENT.
    if (typeof window !== 'undefined' && window.LH_CONTENT && window.LH_CONTENT[pageId]) {
      return LHRuntime.clone(window.LH_CONTENT[pageId]);
    }
    const data = await fetchJson(`/api/course-content/${encodeURIComponent(courseId)}/pages/${encodeURIComponent(pageId)}`);
    return data.page;
  }
  LHRuntime.loadCourse = loadCourse;
  LHRuntime.loadPage = loadPage;

  // --- Progression: sticky, monotonic "unlocked" set. Once unlocked, always unlocked.
  // Internally a Set of page indices; serialized as a compact bitmask (the SCORM suspend_data
  // form, v5 §2). This slice persists to localStorage; the SCORM/xAPI resume store wires in later. ---
  function Progression(key, pageCount) {
    let unlocked = new Set();
    function restore() {
      try {
        const raw = localStorage.getItem(key);
        if (raw == null) return;
        let mask = BigInt(raw);
        for (let i = 0; i < pageCount; i++) { if (mask & 1n) unlocked.add(i); mask >>= 1n; }
      } catch (_e) { /* fresh start */ }
    }
    function bitmask() {
      let mask = 0n;
      unlocked.forEach((i) => { mask |= (1n << BigInt(i)); });
      return mask.toString();
    }
    function persist() { try { localStorage.setItem(key, bitmask()); } catch (_e) {} }
    return {
      isUnlocked: (i) => unlocked.has(i),
      unlock: (i) => { if (i >= 0 && i < pageCount && !unlocked.has(i)) { unlocked.add(i); persist(); return true; } return false; },
      unlockedCount: () => unlocked.size,
      bitmask, restore,
      reset: () => { unlocked = new Set(); persist(); }
    };
  }
  LHRuntime.Progression = Progression;

  // --- Gating / navigation. Precedence page > chapter > course for the nav-choice subset. ---
  function effective(field, page, chapter, course, fallback) {
    const p = page && page.navigation; const c = chapter && chapter.navigation; const co = course && course.navigation;
    if (p && p[field] !== undefined) return p[field];
    if (c && c[field] !== undefined) return c[field];
    if (co && co[field] !== undefined) return co[field];
    return fallback;
  }
  // advance.requires: "visit" satisfied on view; "interaction"/"all-interactions" need the page
  // to report completion (tracked in `interactionsDone`). chapter-open uses "visit".
  function advanceSatisfied(page, state) {
    const req = (page.advance && page.advance.requires) || 'visit';
    if (req === 'visit') return !!state.viewed;
    if (req === 'interaction' || req === 'all-interactions') return !!state.interactionsDone;
    return !!state.viewed;
  }
  function initialUnlockedPageIndexes(pages, linear) {
    if (!Array.isArray(pages) || pages.length === 0) return [];
    if (!linear) return pages.map((_page, index) => index);
    const unlocked = new Set([0]);
    pages.forEach((page, index) => {
      if (page && page.lockedAtStart === false) unlocked.add(index);
    });
    return Array.from(unlocked).sort((a, b) => a - b);
  }

  LHRuntime.effectiveNav = effective;
  LHRuntime.advanceSatisfied = advanceSatisfied;
  LHRuntime.initialUnlockedPageIndexes = initialUnlockedPageIndexes;

  // --- Patch semantics (consensus v2 §5 / v3): objects deep-merge; scalars + arrays replace;
  // null is a value, not a delete. Mutates+returns target. ---
  function isPlainObject(v) { return v && typeof v === 'object' && !Array.isArray(v); }
  function deepMerge(target, patch) {
    if (!isPlainObject(patch)) return patch;
    if (!isPlainObject(target)) target = {};
    for (const k of Object.keys(patch)) {
      const pv = patch[k];
      target[k] = isPlainObject(pv) ? deepMerge(isPlainObject(target[k]) ? target[k] : {}, pv) : pv;
    }
    return target;
  }
  LHRuntime.deepMerge = deepMerge;
  LHRuntime.clone = function (o) { return o == null ? o : JSON.parse(JSON.stringify(o)); };
})();
