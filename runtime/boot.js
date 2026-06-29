/*
 * LH course shell controller (yoga2 — RUNTIME CORE, yoga2-owned; see RUNTIME-STATUS.md ownership).
 * Renders from ACTIVE in-memory state; nav + linear gating + sticky progression + persisted visits.
 *
 * NO postMessage in this file. The editor seam is a formal API on window.LHCourse (below);
 * runtime/editor-bridge.js (authoring profile) translates LH_EDITOR_COMMAND <-> this API.
 * ?embed=1 = clean render (no runtime nav chrome) = the editor preview seam.
 */
(function () {
  const R = window.LHRuntime;
  const qp = (n) => { try { return new URLSearchParams(location.search).get(n); } catch (_e) { return null; } };
  const EMBED = qp('embed') === '1';
  const STYLES = ['cinematic', 'editorial', 'split'];
  // Skins = packaged product looks (chrome/design systems), ALL shipped with the course;
  // selected by ACTIVE.skin.skinId (JSON / live patch). skin × theme × style are independent axes.
  // Skins are an open catalog (skins/catalog.json + skins/<id>.css) — no hardcoded list here.
  const PLACEHOLDER_BG = "radial-gradient(120% 86% at 74% 28%, rgba(244,162,97,.30), transparent 46%),"
    + "conic-gradient(from 208deg at 78% 32%, rgba(255,255,255,.12), transparent 10%),"
    + "linear-gradient(180deg, #0B2545 0%, #061525 100%)";

  // ACTIVE mirrors the patch shape: course-level `theme` + per-page state under `pages[id]`.
  const ACTIVE = { courseId: null, theme: 'htim-primary', skin: { skinId: 'beacon' }, defaultStyle: 'cinematic', logo: null, logoAlt: '', panel: null, pages: {} };
  const S = {
    course: null, chapters: [], order: [], index: 0,
    progression: null, visits: null, viewed: new Set(),
    baseline: null, dirty: false, editorSession: null, _themeOverridden: false,
    diagnostics: [], answered: {}, revealed: {}, journalText: {}, sectionsOpened: {}, needsScroll: {}, scrollDone: {}, _endObs: null
  };
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }
  // Render authored rich text (the storyboard adapter emits <p>/<strong>/<em>) SANITIZED: keep only an
  // allowlist of formatting tags (dropping attributes + any other tag) while escaping all text. Plain text
  // (no tags) comes back wrapped in a single <p>. Mirrors render.js renderBody for the model-reveal panel.
  function richHtml(raw) {
    const s = String(raw == null ? '' : raw);
    if (!/<[a-z/]/i.test(s)) return `<p>${esc(s)}</p>`;
    const ALLOW = { P: 'p', STRONG: 'strong', B: 'strong', EM: 'em', I: 'em', BR: 'br' };
    const tpl = document.createElement('template'); tpl.innerHTML = s;
    const clean = (node) => {
      let out = '';
      node.childNodes.forEach((n) => {
        if (n.nodeType === 3) out += esc(n.nodeValue);
        else if (n.nodeType === 1) {
          const tag = ALLOW[n.tagName];
          if (tag === 'br') out += '<br>';
          else if (tag) out += `<${tag}>${clean(n)}</${tag}>`;
          else out += clean(n);
        }
      });
      return out;
    };
    return clean(tpl.content).trim();
  }
  let navFocus = false; // a11y: move focus to the new page heading on NAVIGATION (not initial load)

  // ---------- runtime event emitter (the bridge subscribes; learner build has no subscribers) ----------
  const listeners = [];
  function emitEvent(event, extra) { listeners.forEach((fn) => { try { fn(event, extra || {}); } catch (_e) {} }); }

  // ---------- style / placeholder ----------
  function applyStyle(styleId) {
    const s = STYLES.includes(styleId) ? styleId : 'cinematic';
    STYLES.forEach((x) => document.body.classList.toggle('treat-' + x, x === s));
  }
  // Skins are an OPEN, catalog-driven set. Apply generically (strip any skin-* class, add the
  // active one) and load that skin's stylesheet ON DEMAND — one <link>, swapped, appended last so
  // it wins the cascade vs core.css. Adding a skin = drop skins/<id>.css + a catalog entry; no
  // runtime edit, no per-skin <link> in the HTML, and only the active skin's CSS is ever fetched.
  function applySkin(skinId) {
    const s = skinId || 'beacon';
    Array.prototype.slice.call(document.body.classList).forEach((c) => { if (c.indexOf('skin-') === 0) document.body.classList.remove(c); });
    document.body.classList.add('skin-' + s);
    let link = document.getElementById('lh-skin-css');
    if (!link) { link = document.createElement('link'); link.id = 'lh-skin-css'; link.rel = 'stylesheet'; document.head.appendChild(link); }
    const href = `skins/${s}.css`;
    if (link.getAttribute('href') !== href) link.setAttribute('href', href);
  }
  // Single-adaptive text placement: author intent (anchor + max line-length), rendered as
  // clamped inline styles so it degrades gracefully on every viewport (width never exceeds 100%).
  // When unset, inline styles are cleared so the treatment/skin defaults govern (back-compat).
  const PLACE_V = { top: 'start', center: 'center', bottom: 'end' };
  const PLACE_H = { left: 'start', center: 'center', right: 'end' };
  function applyPlacement(ps) {
    const card = document.querySelector('#lh-app .lh-card');
    if (!card) return;
    ['align-self', 'justify-self', 'text-align', 'width'].forEach((p) => card.style.removeProperty(p));
    const pl = ps && ps.settings && ps.settings.placement;
    if (!pl) return;
    if (PLACE_V[pl.v]) card.style.alignSelf = PLACE_V[pl.v];
    if (PLACE_H[pl.h]) { card.style.justifySelf = PLACE_H[pl.h]; card.style.textAlign = 'left'; } // text stays left-aligned regardless of panel position (incl. center column)
    if (pl.width) card.style.width = `min(${Number(pl.width)}ch, 100%)`; // clamp keeps phones safe
  }
  // Panel tuning — opacity + backdrop blur, INDEPENDENTLY, at two levels: a course-wide default
  // (on <body>) and a per-page override (on the content surface), which wins. Pure CSS over the
  // skin's --lh-card-surface/--lh-card-blur, so it restyles in place with no re-render. Each value
  // is optional: unset clears its var so the next level down (course → skin) governs again.
  // Opacity tints --lh-card-base (the theme's opaque source hue), so the slider only moves alpha —
  // brand-accent/semantic colors are never touched (they live in separate, opaque tokens).
  // Writes the --lh-panel-* OVERRIDE layer (distinct from the skin's --lh-card-*), so each surface
  // (card, sections band, rich hero text) falls back to its OWN default when no slider is set —
  // no skin leak into surfaces that opt in. Unset clears the var so the next level down governs.
  function applyPanelTo(el, pn) {
    if (!el) return;
    el.style.removeProperty('--lh-panel-surface');
    el.style.removeProperty('--lh-panel-blur');
    if (!pn) return;
    if (pn.opacity != null && pn.opacity !== '') {
      const op = Math.max(0, Math.min(100, Number(pn.opacity)));
      el.style.setProperty('--lh-panel-surface', `color-mix(in oklab, var(--lh-card-base, var(--htim-primary)) ${op}%, transparent)`);
    }
    if (pn.blur != null && pn.blur !== '') {
      const bl = Math.max(0, Number(pn.blur));
      el.style.setProperty('--lh-panel-blur', bl > 0 ? `blur(${bl}px)` : 'none');
    }
  }
  // page-level override lands on #lh-app — the common ancestor of the card, the sections band, and
  // the rich root — so all panel surfaces inherit it (and it wins over the course default on <body>).
  function panelTarget() { return document.getElementById('lh-app'); }
  function applyPanel(ps) { applyPanelTo(panelTarget(), ps && ps.settings && ps.settings.panel); }
  function applyCoursePanel() { applyPanelTo(document.body, ACTIVE.panel); }
  // Hero scrim strength (settings.heroTint, 0–100). Sets --lh-tint on #lh-app, which drives the
  // still and (on split pages) the content-image scrim in CSS. Unset → clear the inline vars so the
  // CSS defaults govern (hero still defaults to 100, the figure scrim defaults to 0 = vibrant image).
  function applyHeroTint(ps) {
    const app = document.getElementById('lh-app'); if (!app) return;
    const set = (prop, v) => { if (v == null || v === '') app.style.removeProperty(prop);
      else app.style.setProperty(prop, String(Math.max(0, Math.min(100, Number(v))))); };
    const s = ps && ps.settings;
    set('--lh-tint', s && s.heroTint);            // still / image scrim
    set('--lh-vid-tint', s && s.heroVideoTint);   // hero video scrim (independent)
    set('--lh-figure-tint', s && s.heroTint);     // split-page content image scrim (same slider; CSS defaults to 0)
  }
  function pageMeta(i) { return S.order[i]; }
  function pageState(i) { return ACTIVE.pages[pageMeta(i).id]; }

  // ---------- gating ----------
  // A page with content.choices is a practice/decision interaction — advancing requires answering
  // it (regardless of the manifest's declared `requires`), so the Next/CTA stay locked until then.
  function hasChoices(i) { const ps = pageState(i); return !!(ps && ps.content && Array.isArray(ps.content.choices) && ps.content.choices.length); }
  function hasSections(i) { const ps = pageState(i); return !!(ps && ps.content && Array.isArray(ps.content.sections) && ps.content.sections.length); }
  // A page with content.reveal is a "try, then reveal" beat (model answer behind a click). Like
  // choices, advancing requires revealing — so learners commit to an attempt before seeing the answer.
  function hasReveal(i) { const ps = pageState(i); const r = ps && ps.content && ps.content.reveal; return !!(r && (r.body || r.answer)); }
  // A page with content.figure shows its image in a side PANEL (the split grid), not as a background.
  function hasFigure(i) { const ps = pageState(i); const f = ps && ps.content && ps.content.figure; return !!(f && f.src && isLoadableSrc(f.src)); }
  // Center placement is the special case: the figure image fills the background instead of a side panel.
  function isCenterPlacement(ps) { const pl = ps && ps.settings && ps.settings.placement; return !!(pl && pl.v === 'center' && pl.h === 'center'); }
  // A page with content.journal renders an open-ended reflection/commitment input. Client review
  // (2026-06-29): these answers must be real before advancing ("otherwise people won't answer
  // seriously") — so a journal page gates the CTA/Next until the learner writes a meaningful answer
  // (>= JOURNAL_MIN chars, or content.journalMin if set).
  function hasJournal(i) { const ps = pageState(i); return !!(ps && ps.content && ps.content.journal); }
  const JOURNAL_MIN = 15;
  function journalMin(i) { const ps = pageState(i); const m = ps && ps.content && ps.content.journalMin; return (typeof m === 'number' && m > 0) ? m : JOURNAL_MIN; }
  function journalSatisfied(i) { const t = (S.journalText || {})[pageMeta(i).id]; return (t || '').trim().length >= journalMin(i); }
  // "Reveal cards" layout style (settings.sectionsReveal): each content.sections box is a click-to-open
  // card; advancing requires opening ALL of them.
  function hasSectionsReveal(i) { const ps = pageState(i); return !!(ps && ps.settings && ps.settings.sectionsReveal && ps.content && Array.isArray(ps.content.sections) && ps.content.sections.length); }
  function sectionsRevealDone(i) {
    if (!hasSectionsReveal(i)) return true;
    const ps = pageState(i); const total = ps.content.sections.length;
    const opened = (S.sectionsOpened || {})[pageMeta(i).id] || [];
    return opened.length >= total;
  }
  function persistSectionsOpened() { try { localStorage.setItem('lh-course-sections:' + ACTIVE.courseId, JSON.stringify(S.sectionsOpened || {})); } catch (_e) {} }
  // Every interaction PRESENT on a page must be completed before advancing. Practice pages
  // (-partial/-independent) carry BOTH a journal ("write your answer") AND a "Model answer" reveal, so the
  // learner must write their answer AND view the model before continuing. (The phantom scroll-gate that
  // used to deadlock these tall pages is fixed separately in setupScrollAffordances.)
  function isInteractionDone(i) { return (!hasChoices(i) || !!S.answered[pageMeta(i).id]) && (!hasReveal(i) || !!S.revealed[pageMeta(i).id]) && (!hasJournal(i) || journalSatisfied(i)) && sectionsRevealDone(i); }
  // scroll-to-continue gate: overflowing pages on FIRST visit must be read to the end before advancing.
  // "Reached the end" is satisfied by scrolling OR by focus bringing the end into view (a11y-safe).
  function gateSatisfied(i) { const id = pageMeta(i).id; return !S.needsScroll[id] || !!S.scrollDone[id]; }
  function canAdvanceFrom(i) {
    return R.advanceSatisfied(pageMeta(i), { viewed: S.viewed.has(i), interactionsDone: isInteractionDone(i) }) && isInteractionDone(i) && gateSatisfied(i);
  }
  function isReachable(i) {
    if (i < 0 || i >= S.order.length) return false;
    // Co-review/editor embeds are review surfaces, not learner attempts: allow whole-course free navigation.
    // Still inert in sealed learner/SCORM builds because bypassAllowed() is false there.
    if (EMBED && bypassAllowed()) return true;
    if (!S.progression) return true; // boot not finished (e.g. admin querying during init) — don't gate yet
    const m = pageMeta(i);
    const linear = R.effectiveNav('linear', m, m._chapter, S.course, true);
    if (!linear) return true;
    return S.progression.isUnlocked(i);
  }
  function unlockNextOnVisit(i) {
    const m = pageMeta(i); const req = (m.advance && m.advance.requires) || 'visit';
    // choice/reveal pages unlock the next page only AFTER the interaction is done, not on visit
    if (req === 'visit' && !hasChoices(i) && !hasReveal(i) && i + 1 < S.order.length) S.progression.unlock(i + 1);
  }

  // ---------- render ----------
  function render() {
    const i = S.index, m = pageMeta(i), ps = pageState(i);
    const content = R.clone(ps); delete content.style;
    content.settings = content.settings || {};
    content.settings.theme = R.normalizeTheme(ACTIVE.theme);
    // rich-page template: render the scrollable block arc instead of the lh-s01 hero+card layout.
    // Reuses theme/skin tokens + the chrome classes wireChrome() wires; returns before the lh-s01 path.
    if (window.LHRich && (content.template === 'rich-page' || Array.isArray(content.blocks))) {
      const root = document.getElementById('lh-app');
      ['htim-primary', 'htim-dark', 'htim-paper'].forEach((t) => document.body.classList.toggle('theme-' + t, content.settings.theme === t));
      window.LHRich.render(content, root, { resolveImg: resolvePageAsset, chapterTitle: m._chapterTitle || '', progressLabel: `${i + 1} / ${S.order.length}` });
      applyCustomLogo();
      applySkin(ACTIVE.skin && ACTIVE.skin.skinId);
      applyCoursePanel(); applyPanel(ps); applyHeroTint(ps);
      root.classList.remove('lh-sectioned');
      wireChrome();
      recomputeDirty();
      scheduleAdaptLogo();
      emitEvent('RENDERED', { snapshot: getSnapshot(), diagnostics: S.diagnostics });
      return;
    }
    content.settings.layout = R.toRenderLayout(R.normalizeLayout(m.layoutId || (content.settings && content.settings.layout) || 'centered'));
    window.renderLHPage(content, { root: document.getElementById('lh-app') });
    applyCustomLogo();
    const bg = content.images && content.images.hero && content.images.hero.background;
    if (!bg || !bg.src) document.getElementById('lh-app').style.setProperty('--lh-hero-bg-image', PLACEHOLDER_BG);
    applyStyle(S._styleOverride || ps.style || m._chapterStyle || ACTIVE.defaultStyle);
    applySkin(ACTIVE.skin && ACTIVE.skin.skinId);
    applyPlacement(ps);   // positions the text card — now on figure pages too (image takes the opposite corner)
    applyCoursePanel(); applyPanel(ps); applyHeroTint(ps);
    const fig = hasFigure(i), figCenter = fig && isCenterPlacement(ps);
    // full-bleed: image on a fixed backdrop with translucent panels over it. Center-placed figure pages
    // use this too — the image becomes the full-screen background behind a centered card.
    document.getElementById('lh-app').classList.toggle('lh-fullbleed', !!(ps.settings && ps.settings.fullBleed) || figCenter);
    document.getElementById('lh-app').classList.toggle('lh-sectioned', hasSections(i));
    document.getElementById('lh-app').classList.toggle('lh-split', fig && !figCenter);   // text + image as a centered pair
    if (!(fig && !figCenter)) document.getElementById('lh-app').classList.remove('lh-textright'); // clear side-swap off split pages
    renderSections(i);
    mountAssessmentIfAny(i);
    renderChoices(i);
    renderJournal(i);
    renderReveal(i);
    renderFigure(i);
    renderHeroVideo(i);
    renderNarration(i);
    setupScrollAffordances(i);
    wireChrome();
    recomputeDirty();
    scheduleAdaptLogo();
    scheduleHeroUpdate();
    emitEvent('RENDERED', { snapshot: getSnapshot(), diagnostics: S.diagnostics });
  }

  // ---------- adaptive logo color (brand-safe contrast; see runtime/contrast.js) ----------
  // Only when no solid header bar shields the logo (header bg alpha < .5): sample the hero
  // pixels behind the logo and pick the best-contrast BRAND color. Solid-bar skins keep the
  // theme's logo color (the bar already guarantees contrast).
  let adaptTimer = null;
  function headerAlpha() {
    const h = document.querySelector('.lh-header'); if (!h) return 1;
    const bg = getComputedStyle(h).backgroundColor;
    if (!bg || bg === 'transparent') return 0;
    const m = bg.match(/\/\s*([\d.]+)\)\s*$/) || bg.match(/rgba\([^)]*,\s*([\d.]+)\)/);
    return m ? parseFloat(m[1]) : 1;                     // no alpha in the string → opaque
  }
  async function adaptLogo() {
    const logo = document.querySelector('.lh-logo'), hero = document.querySelector('.lh-hero');
    if (!logo || !hero || !window.LHContrast) return;
    if (headerAlpha() >= 0.5) { document.body.style.removeProperty('--lh-logo-color'); return; }
    try {
      const r = await window.LHContrast.pickLogoColor(hero, logo);
      if (r) document.body.style.setProperty('--lh-logo-color', r.color);
      else document.body.style.removeProperty('--lh-logo-color');
    } catch (_e) { /* keep theme color */ }
  }
  function scheduleAdaptLogo() { clearTimeout(adaptTimer); adaptTimer = setTimeout(adaptLogo, 80); }
  window.addEventListener('resize', scheduleAdaptLogo);
  // Custom uploaded logo (ACTIVE.logo = data URI): render it as an <img> (shown as-is, full colour)
  // and hide the masked default + placeholder. Removing it falls back to the mask/placeholder.
  function applyCustomLogo() {
    const brand = document.querySelector('.lh-brand');
    if (!brand) return;
    let img = brand.querySelector('.lh-logo-img');
    if (ACTIVE.logo) {
      if (!img) { img = document.createElement('img'); img.className = 'lh-logo-img'; brand.insertBefore(img, brand.firstChild); }
      img.src = ACTIVE.logo; img.alt = ACTIVE.logoAlt || 'Logo';
      document.documentElement.classList.add('lh-logo-custom');
    } else {
      if (img) img.remove();
      document.documentElement.classList.remove('lh-logo-custom');
    }
  }

  // ---------- hero derivative selection + zoom (task-020; ratified auto-crop consensus v3) ----------
  // Selection: pick a packaged derivative from images.hero.background.generated.artDirection[]
  // by container demand — exact bucket → nearest-AR in bucket → nearest overall → original source.
  // Zoom: cover × zoom can't be expressed in CSS, so compute explicit px (focal % semantics hold).
  let heroTimer = null;
  const ZOOM_MAX = 4; // floor 1 = must still cover; cap is quality-bounded, not hard UX — upscale warns
  const imgSizeCache = {};
  function loadImageSize(src) {
    return new Promise((res) => {
      if (imgSizeCache[src]) return res(imgSizeCache[src]);
      const im = new Image();
      im.onload = () => { imgSizeCache[src] = { w: im.naturalWidth, h: im.naturalHeight }; res(imgSizeCache[src]); };
      im.onerror = () => res(null);
      im.src = src;
    });
  }
  function pushDiag(code, severity, message) {
    const m = pageMeta(S.index) || {};
    if (S.diagnostics.some((d) => d.code === code && d.pageId === m.id)) return;
    S.diagnostics.push({ code, severity, pageId: m.id, message });
  }
  // Resolve a page-relative asset src for a SPECIFIC page id (so prefetch can resolve the NEXT
  // page's assets, not just the current one). Absolute srcs (https:/data:/root) pass through.
  function resolveAssetFor(pageId, src) {
    if (!src) return '';
    if (/^(https?:|data:|\/)/.test(src)) return src;
    // Baked assets (offline/learner bundle): window.LH_CONTENT_BASE → "<base>/<pageId>/<src>".
    // Resolve to absolute vs the document so url() resolves identically in EVERY consuming
    // stylesheet (core + skins) — a relative path would re-resolve per-stylesheet. Portable:
    // document.baseURI is wherever course.html lives in the deployed package.
    if (typeof window !== 'undefined' && window.LH_CONTENT_BASE) {
      return new URL(`${window.LH_CONTENT_BASE}/${encodeURIComponent(pageId)}/${src}`, document.baseURI).href;
    }
    return `/course-content/${encodeURIComponent(ACTIVE.courseId || 'lighthouse-moments')}/pages/${encodeURIComponent(pageId)}/${src}`;
  }
  function resolvePageAsset(src) {
    return resolveAssetFor((pageMeta(S.index) || {}).id, src);
  }
  // A src is loadable only if it looks like a real asset: a URL/absolute/data path, OR a relative path
  // with an image extension. The storyboard adapter sometimes leaves bare placeholder ids (e.g.
  // "rp_quiet_disappointment_scene", "video_liz_recovery") for media not yet produced — those would 404
  // and show a broken image, so we treat them as "no media" until a real asset replaces them.
  function isLoadableSrc(src) {
    return !!src && (/^(https?:|data:|\/)/.test(src) || src.indexOf('/') !== -1 || /\.(png|jpe?g|webp|gif|svg|avif)$/i.test(src));
  }

  // ---------- override layer (OL-P1 read path) ----------
  // The course is compiled from a clean adapter BASE ⊕ a sparse human OVERRIDE layer (consensus v4 §4).
  // Here we apply overrides at load for PREVIEW; the build-side resolver (scripts/resolve-overrides.py)
  // uses identical semantics for the package. Patch = nested partial via deepMerge (objects merge,
  // scalars/arrays replace); deletion via the tombstone sentinel (null is a value, so it can't mean delete).
  const LH_TOMBSTONE = '__lh_delete__';
  // Deletion is scoped to the paths the PATCH marks (not a global sweep), so real base content that
  // legitimately contains the sentinel string is never falsely deleted (Hermes v5 guardrail).
  function tombstonePaths(patch, prefix) {
    prefix = prefix || []; let out = [];
    if (patch && typeof patch === 'object' && !Array.isArray(patch)) {
      for (const k of Object.keys(patch)) {
        const v = patch[k];
        if (v === LH_TOMBSTONE) out.push(prefix.concat(k));
        else if (v && typeof v === 'object' && !Array.isArray(v)) out = out.concat(tombstonePaths(v, prefix.concat(k)));
      }
    }
    return out;
  }
  function deletePath(obj, path) {
    for (let i = 0; i < path.length - 1; i++) { if (!obj || typeof obj !== 'object') return; obj = obj[path[i]]; }
    if (obj && typeof obj === 'object') delete obj[path[path.length - 1]];
  }
  function applyOverride(basePage, patch) {            // basePage is already a clone (ps)
    if (!patch) return basePage;
    R.deepMerge(basePage, patch);                      // tombstone strip WRAPS deepMerge, not inside it
    tombstonePaths(patch).forEach((p) => deletePath(basePage, p));
    return basePage;
  }
  // OL-P2 (write path): the INVERSE of resolve — minimal patch turning `base` into `resolved`.
  // Added/changed fields carry their value (arrays/scalars atomic); fields present in base but
  // dropped in resolved become tombstones. Invariant: applyOverride(clone(base), computePatch(base,resolved)) ≡ resolved.
  function isPlainObj(v) { return v && typeof v === 'object' && !Array.isArray(v); }
  function computePatch(base, resolved) {
    const patch = {}; base = base || {}; resolved = resolved || {};
    const keys = new Set(Object.keys(base).concat(Object.keys(resolved)));
    keys.forEach((k) => {
      const bHas = Object.prototype.hasOwnProperty.call(base, k), rHas = Object.prototype.hasOwnProperty.call(resolved, k);
      const bv = base[k], rv = resolved[k];
      if (rHas && !bHas) patch[k] = rv;                                  // added
      else if (bHas && !rHas) patch[k] = LH_TOMBSTONE;                  // deleted
      else if (isPlainObj(bv) && isPlainObj(rv)) { const s = computePatch(bv, rv); if (Object.keys(s).length) patch[k] = s; }
      else if (JSON.stringify(bv) !== JSON.stringify(rv)) patch[k] = rv; // replaced (scalar/array atomic)
    });
    return patch;
  }
  function stableStringify(o) {
    if (Array.isArray(o)) return '[' + o.map(stableStringify).join(',') + ']';
    if (isPlainObj(o)) return '{' + Object.keys(o).sort().map((k) => JSON.stringify(k) + ':' + stableStringify(o[k])).join(',') + '}';
    return JSON.stringify(o);
  }
  // djb2 over UTF-8 BYTES (not charCodes) so the Python conflict-checker reproduces the hash exactly
  // (charCodeAt would be UTF-16 units → no cross-language parity). stableStringify is the canonical form.
  function hashStr(s) { const b = new TextEncoder().encode(s); let h = 5381; for (let i = 0; i < b.length; i++) h = ((h << 5) + h + b[i]) >>> 0; return h.toString(16); }
  function baseHashOf(obj) { return hashStr(stableStringify(obj)); }
  // Seam method (editor calls this at Save): the override entry for one page = diff(clean base, edited resolved).
  // T3 (forward-only, non-breaking): a page's IDENTITY = manifest id+title+chapter. The base hash can't tell
  // a page apart from a DIFFERENT page that reuses its id with byte-identical content (rare empty-stub case);
  // the identity can. Stored on NEW overrides only; the conflict check applies it only when present, so
  // existing overrides are unaffected (no mass re-flag — see audit T3).
  function identityHashOf(pageId) {
    const ref = S._entryById && S._entryById[pageId]; const e = (ref && ref.entry) || {}; const ch = (ref && ref.ch) || {};
    return baseHashOf({ id: pageId, title: e.title || '', chapter: ch.chapterId || '' });
  }
  function computeOverride(pageId) {
    const base = ACTIVE.base && ACTIVE.base[pageId], resolved = ACTIVE.pages && ACTIVE.pages[pageId];
    if (!base || !resolved) return null;
    const r = R.clone(resolved); delete r.style; delete r._draft;       // runtime-injected, not authored — never override-write these
    const patch = computePatch(base, r);
    return { patch, baseHash: baseHashOf(base), identity: identityHashOf(pageId), empty: Object.keys(patch).length === 0 };
  }
  function getOverrideConflicts() { return S.overrideConflicts || {}; } // OL-P3: pages whose override base drifted
  // OL-P3 resolution support. overrideEntryFor: the existing patch re-stamped to the CURRENT base hash
  // (for "keep my edit"). acknowledgeConflict: apply that re-stamp in memory + clear the conflict flag.
  function overrideEntryFor(pageId) {
    const ov = S.overridesByPage && S.overridesByPage[pageId], base = ACTIVE.base && ACTIVE.base[pageId];
    if (!ov || !base) return null;
    return { patch: ov.patch, baseHash: baseHashOf(base) };
  }
  function acknowledgeConflict(pageId) {
    const e = overrideEntryFor(pageId); if (!e) return null;
    if (S.overridesByPage[pageId]) S.overridesByPage[pageId]._baseHash = e.baseHash; // re-stamp in memory
    if (S.overrideConflicts) delete S.overrideConflicts[pageId];
    return e;
  }
  // Orphan detection (A2 safety): an override whose pageId no longer exists in the course — e.g. a rebuild
  // dropped or renamed the page — would otherwise be SILENTLY inert (never looked up in the apply loop), so
  // the human edit vanishes with no flag. Compute the orphan set after the nav order is built; the editor
  // surfaces + archives them (option b) so nothing is silently lost.
  function detectOrphanedOverrides() {
    const orphans = {}; const ids = S._entryById || {};
    for (const pid of Object.keys(S.overridesByPage || {})) { if (!ids[pid]) orphans[pid] = S.overridesByPage[pid]; }
    S.orphanedOverrides = orphans;
    return orphans;
  }
  function getOrphanedOverrides() { return S.orphanedOverrides || {}; }

  async function loadOverrides(courseName) {
    if (typeof window !== 'undefined' && window.LH_OVERRIDES) return window.LH_OVERRIDES.pages || {}; // baked
    if (typeof window !== 'undefined' && window.LH_COURSE) return {}; // baked course, no overrides bundled
    try {
      const r = await fetch(`/course-content/${encodeURIComponent(courseName)}/overrides.json`);
      if (!r.ok) return {};
      const d = await r.json();
      return (d && d.pages) || {};
    } catch (_e) { return {}; }
  }
  async function updateHeroImage() {
    const hero = document.querySelector('.lh-hero'); const app = document.getElementById('lh-app');
    if (!hero || !app) return;
    const ps = pageState(S.index) || {};
    const bg = ps.images && ps.images.hero && ps.images.hero.background;
    if (!bg || !bg.src) return;                          // gradient placeholder — nothing to select
    // full-bleed paints the fixed, viewport-sized ::before backdrop — NOT the .lh-hero box — so
    // measure the viewport there, else the cover/zoom + art-direction bucket are sized for the
    // wrong geometry (the "doesn't kick in until you nudge zoom" bug).
    const fb = app.classList.contains('lh-fullbleed');
    const hr = fb ? { width: window.innerWidth, height: window.innerHeight } : hero.getBoundingClientRect();
    const cw = hr.width || window.innerWidth, ch = hr.height || window.innerHeight;
    const containerAR = cw / ch;
    const bucket = containerAR >= 1 ? 'landscape' : 'portrait';
    let chosenSrc = bg.src;
    const list = bg.generated && Array.isArray(bg.generated.artDirection) ? bg.generated.artDirection : null;
    if (list) {
      if (!list.length) {
        pushDiag('crop.derivative-missing', 'warning', 'generated.artDirection is empty — falling back to source image');
      } else {
        const arOf = (e) => e.aspectRatio || ((e.width || 1) / (e.height || 1));
        const score = (e) => Math.abs(Math.log(arOf(e) / containerAR));
        const need = cw * (window.devicePixelRatio || 1);
        const pickTier = (cands) => {
          const sorted = cands.slice().sort((x, y) => score(x) - score(y));
          const best = score(sorted[0]);
          const arMatches = sorted.filter((e) => score(e) - best < 1e-9);
          const wideEnough = arMatches.filter((e) => (e.width || 0) >= need).sort((x, y) => x.width - y.width);
          return wideEnough[0] || arMatches.sort((x, y) => (y.width || 0) - (x.width || 0))[0];
        };
        const inBucket = list.filter((e) => e.bucket === bucket);
        const chosen = inBucket.length ? pickTier(inBucket) : pickTier(list);
        if (!inBucket.length) pushDiag('crop.bucket-unmatched', 'info', `no ${bucket} derivatives — nearest-AR fallback used`);
        if (chosen && chosen.src) chosenSrc = chosen.src;
      }
    }
    const url = resolvePageAsset(chosenSrc);
    S._heroUrl = url;                                    // remembered for live zoom preview
    app.style.setProperty('--lh-hero-bg-image', `url("${url}")`);
    // zoom (authored 1–ZOOM_MAX; out-of-range live patches clamp + diagnostic)
    let zoom = Number(bg.zoom) || 1;
    if (zoom < 1 || zoom > ZOOM_MAX) {
      zoom = Math.max(1, Math.min(ZOOM_MAX, zoom));
      pushDiag('crop.zoom-clamped', 'warning', `authored zoom out of range — clamped to ${zoom}`);
    }
    const size = await loadImageSize(url);
    if (!size) { pushDiag('crop.source-missing', 'warning', `hero image failed to load: ${chosenSrc}`); return; }
    if (zoom > 1) {
      const scale = Math.max(cw / size.w, ch / size.h) * zoom;
      const dw = Math.round(size.w * scale);
      app.style.setProperty('--lh-hero-bg-size', `${dw}px ${Math.round(size.h * scale)}px`);
      // quality: rendered larger than the source has pixels for → soft image
      if (dw > size.w * 1.25 * (window.devicePixelRatio >= 2 ? 1 : 1)) {
        pushDiag('crop.zoom-upscale', 'warning', `zoom ${zoom} renders ${dw}px from a ${size.w}px source — image will soften; use a larger master or lower zoom`);
      }
    } else {
      app.style.setProperty('--lh-hero-bg-size', bg.backgroundSize || 'cover');
    }
    scheduleAdaptLogo();                                 // background may have changed — re-pick logo color
  }
  // Live zoom preview (admin slider drag): updates ONLY the hero size var — no state mutation,
  // no re-render. Real commit happens via the normal patch on slider release.
  function previewHeroZoom(zoom) {
    const hero = document.querySelector('.lh-hero'); const app = document.getElementById('lh-app');
    if (!hero || !app || !S._heroUrl) return;
    zoom = Math.max(1, Math.min(ZOOM_MAX, Number(zoom) || 1));
    const size = imgSizeCache[S._heroUrl];
    if (!size) { loadImageSize(S._heroUrl).then(() => previewHeroZoom(zoom)); return; }
    const fb = app.classList.contains('lh-fullbleed');
    const hr = fb ? { width: window.innerWidth, height: window.innerHeight } : hero.getBoundingClientRect();
    const cw = hr.width || window.innerWidth, ch = hr.height || window.innerHeight;
    if (zoom > 1) {
      const scale = Math.max(cw / size.w, ch / size.h) * zoom;
      app.style.setProperty('--lh-hero-bg-size', `${Math.round(size.w * scale)}px ${Math.round(size.h * scale)}px`);
    } else {
      app.style.setProperty('--lh-hero-bg-size', 'cover');
    }
  }
  function scheduleHeroUpdate() { clearTimeout(heroTimer); heroTimer = setTimeout(updateHeroImage, 60); }
  window.addEventListener('resize', scheduleHeroUpdate);

  // ---------- page transition (theme-colored overlay crossfade) ----------
  const _wait = (ms) => new Promise((r) => setTimeout(r, ms));
  // Reduce-motion is a SESSION choice only — deliberately NOT persisted, so every fresh load starts from
  // the OS preference (prefersReduced falls back to the media query when this is undefined). The learner
  // can still turn it on, but it resets on the next load. (Any old persisted value is ignored.)
  function userReduceMotion() { return S._reduceMotion; }
  // reduce motion if the learner explicitly chose it (settings), else follow the OS preference
  function prefersReduced() {
    const u = userReduceMotion();
    if (u === true) return true; if (u === false) return false;
    return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  }
  function applyReduceClass() { document.body.classList.toggle('lh-reduce', prefersReduced()); }
  function ensureTransitionOverlay() {
    let ov = document.getElementById('lh-transition');
    if (!ov) { ov = document.createElement('div'); ov.id = 'lh-transition'; ov.setAttribute('aria-hidden', 'true');
      ov.innerHTML = '<div class="lh-spinner"></div>'; document.body.appendChild(ov); }
    return ov;
  }
  // Resolve once the new page's hero image is loaded (the actually-slow part); show the spinner only
  // if it lags past ~140ms so it never flashes on fast/local loads; hard cap so it can never hang.
  function heroReady(maxWait) {
    return new Promise((resolve) => {
      const ov = document.getElementById('lh-transition');
      const spinT = setTimeout(() => { if (ov) ov.classList.add('loading'); }, 140);
      const finish = () => { clearTimeout(spinT); if (ov) ov.classList.remove('loading'); resolve(); };
      setTimeout(() => {                              // let scheduleHeroUpdate (60ms) apply the bg
        const v = getComputedStyle(document.getElementById('lh-app')).getPropertyValue('--lh-hero-bg-image');
        const m = v && v.match(/url\(["']?([^"')]+)["']?\)/);
        if (!m) return finish();                      // gradient / no photo → ready
        const img = new Image(); img.onload = finish; img.onerror = finish; img.src = m[1];
        if (img.complete) finish();
        setTimeout(finish, maxWait);
      }, 90);
    });
  }
  let _naving = false;
  async function navTo(i) {
    if (_naving || i === S.index || i < 0 || i >= S.order.length || !isReachable(i)) return;
    const ov = ensureTransitionOverlay();
    if (prefersReduced()) { await go(i); return; }     // instant cut for reduced-motion
    _naving = true;
    const d = S.xfadeMs || 175;
    ov.classList.add('on'); await _wait(d);            // fade overlay IN
    await go(i);                                       // render the new page behind the overlay
    await heroReady(2600);                             // wait for the hero image (spinner if slow)
    ov.classList.remove('on'); await _wait(d);          // fade overlay OUT
    _naving = false;
  }
  // Run an abrupt change behind the page-transition overlay (fade IN → act → fade OUT) so the jump
  // is hidden and the result fades in already live — used by the audio-enable click to start the hero
  // video without a visible cut. Reduced-motion (or a nav in flight) just runs the action instantly.
  async function transitionAround(action) {
    const ov = ensureTransitionOverlay();
    if (prefersReduced() || _naving) { try { await action(); } catch (_e) {} return; }
    _naving = true;
    const d = S.xfadeMs || 175;
    ov.classList.add('on'); await _wait(d);            // fade overlay IN (covers the hero)
    try { await action(); } catch (_e) {}              // do the jump behind it
    await _wait(40);                                   // let the video paint its first frame
    ov.classList.remove('on'); await _wait(d);          // fade OUT → reveal it already playing
    _naving = false;
  }

  async function go(i) {
    if (!isReachable(i)) return false;
    await ensurePage(i); // lazy content: make sure this page's JSON is loaded before we render it
    S.index = i; const m = pageMeta(i);
    const adminQ = (qp('admin') !== null) ? '&admin' : '';
    // Preserve ?course= across navigation so a reload/deep-link keeps the selected course (one engine, many courses).
    const courseQ = qp('course') ? `&course=${encodeURIComponent(qp('course'))}` : '';
    // Skip under file:// — Chrome treats file: URLs as unique origins and logs an "Unsafe attempt to
    // load URL" error when replaceState changes the query there (the deep-link query is moot locally).
    if (location.protocol !== 'file:') { try { history.replaceState(null, '', `?page=${encodeURIComponent(m.id)}${courseQ}${EMBED ? '&embed=1' : ''}${adminQ}`); } catch (_e) {} }
    if (!S._themeOverridden) ACTIVE.theme = m._chapterTheme || (S.course.theme && S.course.theme.themeId) || 'htim-primary';
    S.viewed.add(i); if (S.visits) S.visits.unlock(i); // visited = persisted (menu ✓ + advance across sessions)
    unlockNextOnVisit(i);
    render();
    window.scrollTo({ top: 0, left: 0 }); // SPA nav keeps the prior scroll position — start each page at the top
    // a11y: on navigation, move focus to the new page's heading so AT users are re-oriented
    // ("you are here" — the modern, gentler version of autofocus-to-instructions). Not on first load.
    // preventScroll so the a11y focus doesn't fight the scroll-to-top above.
    if (navFocus) { const h = document.querySelector('#lh-app h1'); if (h) { h.setAttribute('tabindex', '-1'); try { h.focus({ preventScroll: true }); } catch (_e) { try { h.focus(); } catch (_e2) {} } } }
    // page reached → lifecycle tracking event (page→scene). Navigation rides this, not a click.
    if (window.LHTracker) window.LHTracker.pageExperienced({ courseId: ACTIVE.courseId, chapterId: m._chapterId, sceneId: m.id }, m.title);
    prefetchAhead(i); // warm the next page(s) so forward navigation is instant
    return true;
  }

  // Prefetch the next 1–2 pages' content + hero/figure images on idle, so forward navigation
  // (the overwhelmingly likely move in a linear/gated course) feels instant. Bounded on purpose:
  // prefetching all 478 images would be ~115 MB mostly never seen. Respects Save-Data.
  function saveDataOn() { try { return !!(navigator.connection && navigator.connection.saveData); } catch (_e) { return false; } }
  function prefetchAhead(i) {
    if (saveDataOn()) return;
    const run = () => {
      for (const j of [i + 1, i + 2]) {
        if (j < 0 || j >= S.order.length) continue;
        ensurePage(j).then((ps) => {
          if (!ps) return;
          const bg = ps.images && ps.images.hero && ps.images.hero.background;
          if (bg && isLoadableSrc(bg.src)) { const im = new Image(); im.src = resolveAssetFor(S.order[j].id, bg.src); } // warm cache
          const fig = ps.content && ps.content.figure;
          if (fig && isLoadableSrc(fig.src)) { const im2 = new Image(); im2.src = resolveAssetFor(S.order[j].id, fig.src); }
        }).catch(() => {});
      }
    };
    if (window.requestIdleCallback) requestIdleCallback(run, { timeout: 1500 }); else setTimeout(run, 150);
  }

  // ---------- sectioned pages (content.sections) ----------
  // For content that's inherently bigger than one card (lists, multi-part lessons): an intro card
  // in the hero, then stacked content sections that scroll intentionally on a solid surface.
  // Token-styled in core.css so every skin inherits it; h1 (intro) → h2 (sections) for a11y.
  // ---- assessment mount seam (roundtable v7 §18.B/C) ----
  // When a page carries content.assessment (the structured spec passed through by the adapter), mount
  // the assessment ENGINE (window.LHAssessment, yoga1-owned) into a host element, wiring the four hooks.
  // The runtime owns the mount point, the tracking producer route, and the completion/nav gate; the
  // module owns the quiz internals. A stub module (assessment-stub.js) stands in until yoga1 ships.
  function mountAssessmentIfAny(i) {
    const ps = pageState(i);
    const spec = ps && ps.content && ps.content.assessment;
    if (!spec) return;
    const page = document.querySelector('#lh-app .lh-page'); if (!page) return;
    const old = page.querySelector('.lh-assessment'); if (old) old.remove();
    const host = document.createElement('div'); host.className = 'lh-assessment'; page.appendChild(host);
    const m = pageMeta(i);
    const ctx = { courseId: ACTIVE.courseId, chapterId: m._chapterId, sceneId: m.id,
      registration: (window.LHTracker && window.LHTracker.registration) || null,
      attemptId: null, learnerState: (S.assessmentState && S.assessmentState[m.id]) || null };
    const hooks = {
      emitTracking: (intent) => { try { return window.LHTracker && window.LHTracker.assessmentEvent(intent, ctx); } catch (_e) {} },
      setGateState: (state) => applyAssessmentGate(i, state),
      persistState: (snap) => { S.assessmentState = S.assessmentState || {}; S.assessmentState[m.id] = snap; }, // TODO suspend_data budget
      onComplete: () => {}
    };
    try {
      if (window.LHAssessment && typeof window.LHAssessment.mount === 'function') window.LHAssessment.mount(host, R.clone(spec), ctx, hooks);
      else host.innerHTML = '<p class="lh-assessment-pending">Assessment engine not loaded — mountAssessment seam ready.</p>';
    } catch (e) { try { console.error('[lh-course] assessment mount failed', e); } catch (_e) {} }
  }
  function applyAssessmentGate(i, state) {
    const st = state && state.status;
    S.assessmentStatus = S.assessmentStatus || {}; S.assessmentStatus[pageMeta(i).id] = st;
    if ((st === 'passed' || st === 'completed') && S.progression && i + 1 < S.order.length) S.progression.unlock(i + 1);
  }

  function renderSections(i) {
    const ps = pageState(i);
    const sections = ps && ps.content && ps.content.sections;
    const page = document.querySelector('#lh-app .lh-page');
    if (!page || !Array.isArray(sections) || !sections.length) return;
    // "List" layout (settings.sectionsList): render the (short, header-less) section bodies as a single
    // bulleted list with an optional lead-in line, instead of separate cards — for commit/scenario pages.
    if (ps.settings && ps.settings.sectionsList) {
      const reg = document.createElement('div'); reg.className = 'lh-sections lh-sections--list';
      let html = '';
      if (ps.settings.sectionsListLead) html += `<p class="lh-sections-lead">${esc(ps.settings.sectionsListLead)}</p>`;
      html += '<ul class="lh-sections-list">' + sections.map((s) => `<li>${richHtml(s.body || s.heading || '')}</li>`).join('') + '</ul>';
      reg.innerHTML = html;
      page.appendChild(reg);
      return;
    }
    const region = document.createElement('div'); region.className = 'lh-sections';
    const grid = document.createElement('div'); grid.className = 'lh-sections-grid';
    const revealMode = hasSectionsReveal(i);
    const openedList = revealMode ? (S.sectionsOpened[pageMeta(i).id] = S.sectionsOpened[pageMeta(i).id] || []) : null;
    sections.forEach((s, idx) => {
      if (revealMode) {
        const card = document.createElement('button'); card.type = 'button'; card.className = 'lh-section lh-reveal-card';
        const isOpen = openedList.includes(idx);
        if (isOpen) card.classList.add('open');
        card.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
        card.innerHTML = `<span class="lh-reveal-card-face"><span class="lh-reveal-card-num">${idx + 1}</span>`
          + `<span class="lh-reveal-card-cue">${isOpen ? '' : 'Tap to reveal'}</span></span>`
          + `<span class="lh-reveal-card-body">${s.heading ? `<b>${esc(s.heading)}</b><br>` : ''}${s.body ? richHtml(s.body) : ''}</span>`;
        card.addEventListener('click', () => {
          if (card.classList.contains('open')) return;
          card.classList.add('open'); card.setAttribute('aria-expanded', 'true');
          const cue = card.querySelector('.lh-reveal-card-cue'); if (cue) cue.remove();
          if (!openedList.includes(idx)) { openedList.push(idx); persistSectionsOpened(); }
          if (sectionsRevealDone(i) && S.progression && i + 1 < S.order.length) S.progression.unlock(i + 1);
          wireChrome(); // release the Continue/Next gate once every card is open
        });
        grid.appendChild(card);
        return;
      }
      const sec = document.createElement('section'); sec.className = 'lh-section';
      let html = '';
      if (s.heading) html += `<h2>${esc(s.heading)}</h2>`;
      if (s.image && s.image.src) html += `<img class="lh-section-img" src="${esc(resolvePageAsset(s.image.src))}" alt="${esc(s.image.alt || '')}">`;
      if (s.body) html += richHtml(s.body); // authored <p>/<strong>/<em> rendered sanitized, not escaped
      sec.innerHTML = html;
      grid.appendChild(sec);
    });
    // move the advance button to the END of the reading flow (natural "continue" after the sections)
    const cta = page.querySelector('.lh-cta');
    if (cta) { const wrap = document.createElement('section'); wrap.className = 'lh-section lh-section--cta'; wrap.appendChild(cta); grid.appendChild(wrap); }
    // SPLIT (the page has a figure): the text card and the stats/button stack in a LEFT COLUMN beside the
    // image. The stats+button get their OWN panel BELOW the blue text card (not inside it). Non-split
    // pages keep the full-width band below as before.
    // "Section band" layout (settings.sectionsBand): even on a split (image) page, spread the section
    // boxes as a full-width band BELOW the hero instead of stacking them in the text column.
    const bandMode = !!(ps.settings && ps.settings.sectionsBand);
    const card = document.querySelector('#lh-app .lh-card');
    const hero = document.querySelector('#lh-app .lh-hero');
    if (!bandMode && document.getElementById('lh-app').classList.contains('lh-split') && card && hero) {
      let col = hero.querySelector('.lh-split-col');
      if (!col) { col = document.createElement('div'); col.className = 'lh-split-col'; hero.insertBefore(col, card); col.appendChild(card); }
      // The placement width belongs to the COLUMN so the card + stats share one width — the stats can't
      // grow wider than the card (which was squashing the image).
      if (card.style.width) { col.style.width = card.style.width; card.style.width = '100%'; }
      grid.classList.add('lh-sections-grid--bare'); col.appendChild(grid); return;
    }
    region.appendChild(grid);
    page.appendChild(region);
  }

  // ---------- practice / decision interaction (content.choices) ----------
  // Renders choice cards inside .lh-card, after the body, before the CTA. Styled with theme tokens
  // in core.css so it inherits every skin automatically. Answering reveals feedback, locks the
  // choices, unlocks the next page, and emits an `answered` tracking event.
  function renderChoices(i) {
    const ps = pageState(i);
    const choices = ps && ps.content && ps.content.choices;
    const card = document.querySelector('#lh-app .lh-card');
    if (!card || !Array.isArray(choices) || !choices.length) return;
    // (card width is governed by placement.width via applyPlacement — widen the Text-width slider for
    //  side-by-side choices; the .lh-choices grid wraps/stacks responsively to whatever width is set)
    const ctaLabel = (ps.content && ps.content.cta) || 'Continue';
    const wrap = document.createElement('div'); wrap.className = 'lh-choices'; wrap.setAttribute('role', 'group'); wrap.setAttribute('aria-label', 'Choose a response');
    // sr-only instructions, announced when a screen-reader user enters the group (aria-describedby)
    const help = document.createElement('p'); help.className = 'lh-sr-only'; help.id = 'lh-choices-help-' + pageMeta(i).id;
    help.textContent = `Choose one of ${choices.length} responses. You'll get feedback, then select ${ctaLabel} to continue.`;
    wrap.setAttribute('aria-describedby', help.id); wrap.appendChild(help);
    choices.forEach((c) => {
      const b = document.createElement('button'); b.type = 'button'; b.className = 'lh-choice'; b.dataset.id = c.id;
      b.innerHTML = `<span class="lh-choice-text">${esc(c.text)}</span>` + (c.cue ? `<span class="lh-choice-cue">${esc(c.cue)}</span>` : '') + '<span class="lh-choice-mark"></span>';
      b.onclick = () => answerChoice(i, c.id);
      wrap.appendChild(b);
    });
    // feedback is a polite live region (announces the result + next step without moving focus)
    const fb = document.createElement('div'); fb.className = 'lh-feedback'; fb.setAttribute('role', 'status'); fb.setAttribute('aria-live', 'polite');
    const cta = card.querySelector('.lh-cta');
    if (cta) { card.insertBefore(wrap, cta); card.insertBefore(fb, cta); } else { card.appendChild(wrap); card.appendChild(fb); }
    const prior = S.answered[pageMeta(i).id];
    if (prior) revealChoices(i, prior, true); // resume: show prior answer, do NOT re-announce
  }
  // Renders the open-ended reflection/commitment input for content.journal pages — inside .lh-card,
  // after the body, before the CTA (mirrors renderChoices). The CTA stays hidden (isInteractionDone)
  // until the learner writes >= journalMin chars; typing live-updates the gate. Answer persists.
  function renderJournal(i) {
    const ps = pageState(i);
    if (!hasJournal(i)) return;
    const card = document.querySelector('#lh-app .lh-card');
    if (!card || card.querySelector('.lh-journal')) return;
    const id = pageMeta(i).id;
    const wrap = document.createElement('div'); wrap.className = 'lh-journal';
    const ta = document.createElement('textarea');
    ta.className = 'lh-journal-input';
    ta.rows = 3;
    ta.setAttribute('aria-label', (ps.content && ps.content.responseLabel) || 'Your answer');
    ta.placeholder = (ps.content && ps.content.responseLabel) || 'Type your answer to continue…';
    ta.value = (S.journalText || {})[id] || '';
    const hint = document.createElement('p'); hint.className = 'lh-journal-hint'; hint.setAttribute('aria-live', 'polite');
    const updateHint = () => { hint.textContent = journalSatisfied(i) ? '' : 'Write a little more to continue.'; };
    ta.addEventListener('input', () => {
      S.journalText = S.journalText || {}; S.journalText[id] = ta.value; persistJournal();
      if (journalSatisfied(i) && i + 1 < S.order.length && S.progression) S.progression.unlock(i + 1);
      updateHint();
      wireChrome(); // re-evaluate the CTA/Next gate live as they type
    });
    updateHint();
    wrap.appendChild(ta); wrap.appendChild(hint);
    const cta = card.querySelector('.lh-cta');
    if (cta) card.insertBefore(wrap, cta); else card.appendChild(wrap);
  }
  function persistJournal() { try { localStorage.setItem('lh-course-journal:' + ACTIVE.courseId, JSON.stringify(S.journalText || {})); } catch (_e) {} }
  function revealChoices(i, choiceId, silent) {
    const ps = pageState(i); const choices = (ps.content && ps.content.choices) || [];
    const card = document.querySelector('#lh-app .lh-card'); if (!card) return;
    const chosen = choices.find((x) => x.id === choiceId); const correct = !!(chosen && chosen.correct);
    card.querySelectorAll('.lh-choice').forEach((b) => {
      const c = choices.find((x) => x.id === b.dataset.id);
      b.setAttribute('aria-disabled', 'true');                   // lock WITHOUT `disabled` so focus is preserved
      b.classList.remove('sel', 'correct', 'wrong');
      const mark = b.querySelector('.lh-choice-mark'); if (mark) mark.textContent = '';
      if (c && c.correct) { b.classList.add('correct'); if (mark) mark.textContent = 'Best answer'; }  // non-color marker
      if (b.dataset.id === choiceId) { b.classList.add('sel', correct ? 'correct' : 'wrong'); b.setAttribute('aria-pressed', 'true');
        if (mark && !correct) mark.textContent = 'Your choice'; }
    });
    const fb = card.querySelector('.lh-feedback'); if (!fb) return;
    if (silent) fb.removeAttribute('aria-live');                 // resume must not re-announce on load
    fb.classList.toggle('ok', correct); fb.classList.toggle('no', !correct);
    const lead = correct ? 'Correct. ' : 'Not quite — the best response is highlighted. ';
    const next = ' Select ' + ((ps.content && ps.content.cta) || 'Continue') + ' to go on.';
    fb.innerHTML = `<span>${esc(lead + ((chosen && chosen.feedback) || ''))}</span><span class="lh-sr-only">${esc(next)}</span>`;
  }
  function answerChoice(i, choiceId) {
    const id = pageMeta(i).id;
    if (S.answered[id]) return;                                  // first answer locks (records first-try)
    S.answered[id] = choiceId; persistAnswers();
    const ps = pageState(i); const c = ((ps.content && ps.content.choices) || []).find((x) => x.id === choiceId);
    const correct = !!(c && c.correct);
    if (i + 1 < S.order.length) S.progression.unlock(i + 1);     // answering unlocks the next page
    revealChoices(i, choiceId, false);
    try { const m = pageMeta(i); if (window.LHTracker && window.LHTracker.answered) window.LHTracker.answered({ courseId: ACTIVE.courseId, chapterId: m._chapterId, sceneId: m.id }, m.title, correct); } catch (_e) {}
    wireChrome();                                                // re-enable CTA + Next now that it's answered
    emitEvent('RENDERED', { snapshot: getSnapshot(), diagnostics: S.diagnostics });
  }
  function persistAnswers() { try { localStorage.setItem('lh-course-answers:' + ACTIVE.courseId, JSON.stringify(S.answered)); } catch (_e) {} }

  // ---------- "try, then reveal" interaction (content.reveal) ----------
  // For the storyboard's faded-practice / model-answer beats: the page body poses a prompt (optionally
  // content.hint), then a button reveals content.reveal.body — a strong sample answer to self-check
  // against. Revealing unlocks the next page (so learners attempt first). Styled in core.css.
  function renderReveal(i) {
    const ps = pageState(i);
    const rv = ps && ps.content && ps.content.reveal;
    const card = document.querySelector('#lh-app .lh-card');
    if (!card || !rv || !(rv.body || rv.answer)) return;
    // card width governed by placement.width (applyPlacement) — no longer overridden here
    const id = pageMeta(i).id;
    const answer = rv.body || rv.answer;
    const wrap = document.createElement('div'); wrap.className = 'lh-reveal';
    if (ps.content.hint) { const h = document.createElement('p'); h.className = 'lh-reveal-hint'; h.textContent = ps.content.hint; wrap.appendChild(h); }
    const btn = document.createElement('button'); btn.type = 'button'; btn.className = 'lh-reveal-btn';
    btn.textContent = rv.label || 'Show a strong answer';
    btn.setAttribute('aria-expanded', 'false');
    const panel = document.createElement('div'); panel.className = 'lh-reveal-panel'; panel.hidden = true;
    panel.setAttribute('role', 'status'); panel.setAttribute('aria-live', 'polite');
    panel.innerHTML = (rv.heading ? `<p class="lh-reveal-head">${esc(rv.heading)}</p>` : '') + richHtml(answer);
    btn.setAttribute('aria-controls', panel.id = 'lh-reveal-' + id);
    btn.onclick = () => doReveal(i);
    wrap.appendChild(btn); wrap.appendChild(panel);
    const cta = card.querySelector('.lh-cta');
    if (cta) card.insertBefore(wrap, cta); else card.appendChild(wrap);
    if (S.revealed[id]) showReveal(i, true); // resume: show prior reveal, do NOT re-announce
    else if (cta) cta.classList.add('lh-cta-hidden'); // advance stays hidden until the learner reveals
  }
  function showReveal(i, silent) {
    const card = document.querySelector('#lh-app .lh-card'); if (!card) return;
    const btn = card.querySelector('.lh-reveal-btn'); const panel = card.querySelector('.lh-reveal-panel');
    if (panel) { if (silent) panel.removeAttribute('aria-live'); panel.hidden = false; }
    if (btn) { btn.setAttribute('aria-expanded', 'true'); btn.classList.add('done'); }
    const cta = card.querySelector('.lh-cta'); if (cta) cta.classList.remove('lh-cta-hidden'); // advance appears with the reveal
    // On a user reveal (not the silent restore), scroll the answer clear of the fixed chrome if it
    // intrudes behind it. scrollIntoView({block:'nearest'}) is NO USE here: it judges visibility from
    // the raw box, so a panel whose top is on-screen but whose bottom sits behind the fixed bottom
    // navbar reads as "already visible" and never scrolls. We measure the chrome bands ourselves and
    // scroll by exactly the intrusion (+ a small gap), only when needed.
    if (!silent && panel) requestAnimationFrame(() => {
      const r = panel.getBoundingClientRect();
      const cs = getComputedStyle(document.getElementById('lh-app'));
      const chromeBottom = parseFloat(cs.getPropertyValue('--lh-chrome-bottom')) || 0;
      const chromeTop = parseFloat(cs.getPropertyValue('--lh-chrome-top')) || 0;
      const overBottom = r.bottom - (window.innerHeight - chromeBottom - 12); // behind bottom navbar
      const overTop = (chromeTop + 12) - r.top;                               // behind top header
      const dy = overBottom > 0 ? overBottom : (overTop > 0 ? -overTop : 0);
      if (dy) window.scrollBy({ top: dy, behavior: prefersReduced() ? 'auto' : 'smooth' });
    });
  }
  function doReveal(i) {
    const id = pageMeta(i).id;
    if (!S.revealed[id]) {
      S.revealed[id] = true; persistReveals();
      if (i + 1 < S.order.length) S.progression.unlock(i + 1);   // revealing unlocks the next page
      try { const m = pageMeta(i); if (window.LHTracker && window.LHTracker.viewed) window.LHTracker.viewed({ courseId: ACTIVE.courseId, chapterId: m._chapterId, sceneId: m.id }, m.title); } catch (_e) {}
    }
    showReveal(i, false);
    wireChrome();                                                // re-enable CTA + Next now that it's revealed
    emitEvent('RENDERED', { snapshot: getSnapshot(), diagnostics: S.diagnostics });
  }
  function persistReveals() { try { localStorage.setItem('lh-course-reveals:' + ACTIVE.courseId, JSON.stringify(S.revealed)); } catch (_e) {} }
  // Return every interaction (choices + reveals) to its pre-click state across the whole course, then
  // re-render the current page. Visits/progression are left intact, so navigation isn't re-locked —
  // pages just show their interactions fresh again.
  function resetInteractions() {
    S.answered = {}; persistAnswers();
    S.revealed = {}; persistReveals();
    S.journalText = {}; persistJournal();
    S.sectionsOpened = {}; persistSectionsOpened();
    render();
    emitEvent('STATE_UPDATED', { snapshot: getSnapshot() });
  }

  // ---------- side-panel image (content.figure) ----------
  // The scene-illustrating image goes in its OWN panel next to the text card (the .lh-split grid),
  // never as a background. On desktop it sits beside the card; on mobile the grid collapses to one
  // column and the image stacks ABOVE the text (CSS order) so it can't cover the words.
  // Opposite of the card's placement (point-reflection through center): TL↔BR, TC↔BC, ML↔MR, …
  const OPP_V = { top: 'end', bottom: 'start', center: 'center' };
  const OPP_H = { left: 'end', right: 'start', center: 'center' };
  // Self-align the existing figure panel to the OPPOSITE corner from the card's placement. Split out so
  // the editor's live placement seam (commitPlacement) can re-aim the image without a full re-render.
  function positionFigure(ps) {
    const panel = document.querySelector('#lh-app .lh-figure-panel'); if (!panel) return;
    const pl = (ps && ps.settings && ps.settings.placement) || {};
    const v = pl.v || 'bottom', h = pl.h || 'left';   // no placement → text bottom-left, so image top-right (not centered-overlap)
    panel.style.alignSelf = PLACE_V[v];                                    // level with the card (centered pair, not diagonal)
    panel.style.removeProperty('justify-self');                            // horizontal is the grid column now
    document.getElementById('lh-app').classList.toggle('lh-textright', h === 'right'); // h=right → swap card/image sides
    panel.dataset.mv = v;                                                  // mobile stack order (by desktop Y)
  }
  function renderFigure(i) {
    const ps = pageState(i);
    const fig = ps && ps.content && ps.content.figure;
    if (!fig || !isLoadableSrc(fig.src)) return;
    const url = resolvePageAsset(fig.src);
    // center placement → image is the full-screen background (lh-fullbleed paints --lh-hero-bg-image)
    if (isCenterPlacement(ps)) { document.getElementById('lh-app').style.setProperty('--lh-hero-bg-image', `url("${url}")`); return; }
    const hero = document.querySelector('#lh-app .lh-hero'); if (!hero) return;
    const panel = document.createElement('figure'); panel.className = 'lh-figure-panel';
    if ((ps.settings && ps.settings.figureCrop) || fig.fit === 'fill') panel.classList.add('fill');
    if (ps.settings && ps.settings.figureSize) panel.style.maxWidth = `min(${Number(ps.settings.figureSize)}vw, 820px)`; // image-size slider
    const img = document.createElement('img'); img.src = url; img.alt = fig.alt || ''; img.loading = 'eager';
    panel.appendChild(img);
    hero.appendChild(panel);   // shares the hero's single grid cell with the card; each self-aligns to its corner
    positionFigure(ps);
  }

  // ---------- hero VIDEO layer (images.hero.background.video) ----------
  // A muted image-to-video clip layered over the still hero: plays once, then fades out to reveal the
  // still beneath (the clip animates FROM the still, so it dissolves back to the calm starting frame).
  // Mirrors the still's focal point (object-position) + zoom (scale). Respects reduced motion, and any
  // autoplay block (iOS Low-Power etc.) just leaves the still showing. Re-created each render → replays.
  const VID_KICK_EVENTS = ['pointerdown', 'keydown', 'touchstart', 'click'];
  function clearVidKick() {
    if (S._vidKick) { VID_KICK_EVENTS.forEach((e) => document.removeEventListener(e, S._vidKick, true)); S._vidKick = null; }
  }
  function renderHeroVideo(i) {
    const app = document.getElementById('lh-app');
    app.classList.remove('lh-hasvideo');
    clearVidKick();   // drop any pending first-interaction starter from the previous page
    const ps = pageState(i);
    const bg = ps && ps.images && ps.images.hero && ps.images.hero.background;
    const src = bg && bg.video;
    if (!src) return;
    const reduce = document.body.classList.contains('lh-reduce')
      || (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    if (reduce) return;                                  // accessibility: still only
    const hero = app.querySelector('.lh-hero'); if (!hero) return;
    app.classList.add('lh-hasvideo');
    app.style.setProperty('--lh-hero-vid-zoom', String(Number(bg.zoom) || 1));   // match the still's zoom
    const wrap = document.createElement('div'); wrap.className = 'lh-hero-video';
    const vid = document.createElement('video');
    vid.muted = true; vid.defaultMuted = true; vid.setAttribute('muted', '');     // muted = autoplay allowed everywhere
    vid.playsInline = true; vid.setAttribute('playsinline', ''); vid.setAttribute('webkit-playsinline', '');
    vid.loop = false; vid.preload = 'auto';
    if (bg.src) vid.poster = resolvePageAsset(bg.src);   // still as poster while held / until the first frame paints
    vid.src = resolvePageAsset(src);
    vid.addEventListener('ended', () => wrap.classList.add('lh-fade'));            // play once → fade to the still
    wrap.appendChild(vid);
    hero.insertBefore(wrap, hero.firstChild);
    // Before audio is unlocked this session, a narration page shows the "enable" gate first. HOLD the clip
    // until then so it never runs behind the gate — the gate's click (or a narration autoplay the browser
    // allows) starts it from the top, in sync with the voice. Pages without narration, and every page once
    // audio is unlocked, autoplay the clip right away.
    const hasNarr = !!(ps.content && ps.content.narration);
    const hold = hasNarr && !S.audioUnlocked;
    if (!hold) {
      vid.autoplay = true; vid.setAttribute('autoplay', '');
      // Try muted autoplay. Some Chrome configs (Windows / non-secure origins) block it even when muted —
      // then DON'T hide the clip; start it on the first user interaction so the hero still animates.
      const pr = vid.play();
      if (pr && pr.catch) pr.catch(() => {
        const kick = () => { const p = vid.play(); if (p && p.catch) p.catch(() => {}); clearVidKick(); };
        S._vidKick = kick;
        VID_KICK_EVENTS.forEach((e) => document.addEventListener(e, kick, true));
      });
    }
  }
  // Start the hero clip from the top alongside narration (called the moment narration actually begins).
  function startHeroVideoWithAudio() {
    const wrap = document.querySelector('#lh-app .lh-hero-video'); if (!wrap) return;
    const vid = wrap.querySelector('video'); if (!vid) return;
    wrap.classList.remove('lh-fade');
    try { vid.currentTime = 0; } catch (_e) {}
    const pr = vid.play(); if (pr && pr.catch) pr.catch(() => {});
  }

  // ---------- narration (content.narration) ----------
  // A single PERSISTENT <audio controls> element — so volume/mute carry over page-to-page and across
  // reloads. It lives in a hidden holder and is re-parented into the settings dropdown while that's open
  // (giving native play/seek/volume/mute there). Narration auto-plays on arrival; if the browser blocks
  // first-page audio, a one-time "enable" prompt starts it and unlocks autoplay for the rest of the session.
  function narrEl() {
    let a = document.getElementById('lh-narr-audio');
    if (!a) {
      a = document.createElement('audio'); a.id = 'lh-narr-audio'; a.controls = true; a.preload = 'none';
      try { const p = JSON.parse(localStorage.getItem('lh-narr-prefs') || '{}'); if (p.volume != null) a.volume = p.volume; if (p.muted != null) a.muted = !!p.muted; } catch (_e) {}
      a.addEventListener('volumechange', () => { try { localStorage.setItem('lh-narr-prefs', JSON.stringify({ volume: a.volume, muted: a.muted })); } catch (_e) {} });
      ['play', 'pause', 'ended'].forEach((ev) => a.addEventListener(ev, narrateSync)); // header toggle follows the audio
      const h = document.createElement('div'); h.id = 'lh-narr-holder'; h.hidden = true; h.appendChild(a); document.body.appendChild(h);
    }
    return a;
  }
  function narrHolderRestore() {            // park the audio back in its holder so closing settings can't destroy it
    const a = document.getElementById('lh-narr-audio'); const h = document.getElementById('lh-narr-holder');
    if (a && h && a.parentElement !== h) h.appendChild(a);
  }
  // First page can't autoplay audio (no prior gesture) — a one-time prompt starts it AND grants the
  // document the activation that lets every later page autoplay.
  function showAudioEnable() {
    if (S.audioUnlocked || document.getElementById('lh-audio-enable')) return;
    const ov = document.createElement('div'); ov.id = 'lh-audio-enable'; ov.className = 'lh-audio-enable-ov';
    const p = document.createElement('button'); p.type = 'button'; p.className = 'lh-audio-enable';
    p.innerHTML = '🔊 Click to enable narration';
    const go = () => {
      S.audioUnlocked = true; ov.remove();
      S._narrated.add(pageMeta(S.index).id);         // count this page as narrated for the session
      transitionAround(async () => {                 // the held video + narration start behind the transition
        try { await narrEl().play(); } catch (_e) {}
        startHeroVideoWithAudio();
      });
    };
    ov.onclick = go;   // the whole overlay is the click target — can't be dismissed without enabling
    ov.appendChild(p);
    document.body.appendChild(ov);
  }
  function renderNarration(i) {
    if (!S._narrated) S._narrated = new Set();
    const id = pageMeta(i).id;
    if (S._lastNarrPage === id) return;     // act only on a real page change
    S._lastNarrPage = id;
    const a = narrEl(); a.pause();
    const ep = document.getElementById('lh-audio-enable'); if (ep) ep.remove();
    const ps = pageState(i);
    const src = ps && ps.content && ps.content.narration;
    if (!src) { a.removeAttribute('src'); a.load(); return; }
    a.src = resolvePageAsset(src);          // swap source on the SAME element → volume/mute preserved
    // Narration autoplay is SESSION-scoped (like reduce-motion): S._narrated lives only in memory, so a
    // page refresh resets it and the narration replays. This is DISTINCT from the persisted page-visit
    // bookmarks (S.visits) — those still persist between sessions for nav/menu/resume; narration does not.
    if (!S._narrated.has(id)) {              // autoplay once per page PER SESSION (a refresh replays it)
      S._narrated.add(id);
      a.play().then(() => { S.audioUnlocked = true; startHeroVideoWithAudio(); }).catch(() => { S._narrated.delete(id); showAudioEnable(); });
    }
    narrateSync();                           // reflect state on the header toggle (play vs pause)
  }

  // ---------- chrome ----------
  function wireChrome() {
    const i = S.index, total = S.order.length, ps = pageState(i), m = pageMeta(i);
    const prog = document.querySelector('.lh-progress'); if (prog) { prog.textContent = `${i + 1} / ${total}`; prog.setAttribute('aria-label', `Page ${i + 1} of ${total}`); }
    const chap = document.querySelector('.lh-chapter'); if (chap) chap.textContent = m._chapterTitle || '';
    // progress fraction as a CSS var — skins may render it as a bar (Fieldbook does)
    try { document.body.style.setProperty('--lh-progress-pct', (((i + 1) / total) * 100).toFixed(1) + '%'); } catch (_e) {}
    const cta = document.querySelector('.lh-cta');
    if (cta) {
      const last = i === total - 1;
      const gated = !gateSatisfied(i);
      cta.textContent = (ps.content && ps.content.cta) || (last ? 'Finish chapter' : 'Continue');
      cta.classList.toggle('lh-cta-hidden', !isInteractionDone(i)); // hide (not just disable) until the choice/reveal is done
      cta.disabled = !canAdvanceFrom(i);
      cta.classList.toggle('lh-cta--gated', gated);
      cta.title = gated ? 'Scroll to the end to continue' : '';
      cta.onclick = () => { if (!last && canAdvanceFrom(i)) navTo(i + 1); };
    }
    const menuBtn = document.querySelector('.lh-menu'); if (menuBtn) menuBtn.onclick = toggleMenu;
    ensureSettings();
    ensureNarrate(i);
    // Review surfaces (embed) KEEP the footer navbar (Ferdinand 2026-06-29): review must not strip header
    // nor footer. The navbar free-navigates because isReachable() is true for all pages in embed.
    renderNavBar();
    measureChrome();
  }
  // Learner settings (a USER preference, not authoring): a gear in the header opens a small popover
  // with "Reduce motion". Persists to localStorage and applies immediately.
  // Skip-to-content link: first focusable element, jumps focus to the page heading. Not a trap.
  function ensureSkipLink() {
    if (document.getElementById('lh-skip')) return;
    const a = document.createElement('a'); a.id = 'lh-skip'; a.className = 'lh-skip'; a.href = '#'; a.textContent = 'Skip to content';
    a.onclick = (e) => { e.preventDefault(); const t = document.querySelector('#lh-app h1') || document.getElementById('lh-app'); if (t) { t.setAttribute('tabindex', '-1'); t.focus(); } };
    document.body.insertBefore(a, document.body.firstChild);
  }
  function ensureSettings() {
    const header = document.querySelector('.lh-header'); if (!header || header.querySelector('#lh-settings')) return;
    const gear = document.createElement('button'); gear.id = 'lh-settings'; gear.type = 'button';
    gear.setAttribute('aria-label', 'Settings'); gear.setAttribute('aria-haspopup', 'dialog'); gear.textContent = '⚙';
    gear.onclick = toggleSettings;
    const menu = header.querySelector('.lh-menu');
    if (menu) header.insertBefore(gear, menu); else header.appendChild(gear);
  }
  // Header pause/play toggle for narration — drives the SAME persistent <audio> as the settings-dropdown
  // controls (both stay in sync). Shown only on pages that have narration; removed elsewhere.
  function narrateSync() {
    const b = document.getElementById('lh-narrate'); if (!b) return;
    const a = document.getElementById('lh-narr-audio');
    const playing = !!(a && !a.paused && !a.ended);
    b.dataset.state = playing ? 'playing' : 'paused';
    b.setAttribute('aria-pressed', playing ? 'true' : 'false');
    b.setAttribute('aria-label', playing ? 'Pause narration' : 'Play narration');
    b.innerHTML = (playing ? '⏸' : '▶') + ' <span>Narration</span>';
  }
  function ensureNarrate(i) {
    const header = document.querySelector('.lh-header'); if (!header) return;
    const ps = pageState(i);
    const hasNarr = !!(ps && ps.content && ps.content.narration);
    let b = header.querySelector('#lh-narrate');
    if (!hasNarr) { if (b) b.remove(); return; }
    if (!b) {
      b = document.createElement('button'); b.id = 'lh-narrate'; b.type = 'button'; b.className = 'lh-narrate';
      b.onclick = () => { const a = narrEl(); if (a.paused || a.ended) a.play().catch(() => {}); else a.pause(); };
      const gear = header.querySelector('#lh-settings');
      if (gear) header.insertBefore(b, gear); else header.appendChild(b);
    }
    narrateSync();
  }
  // Full readable course transcript — the accessible text alternative. Built from the live JSON
  // (every page's content, sections, choices, image alt). A page may override with content.transcript.
  function buildCourseTranscript() {
    const courseTitle = (S.course && S.course.title) || 'Course';
    let parts = '';
    S.order.forEach((m, idx) => {
      const ps = ACTIVE.pages[m.id] || {}; const c = ps.content || {};
      parts += '<article>';
      parts += `<p class="meta">Page ${idx + 1} of ${S.order.length}${m._chapterTitle ? ' · ' + esc(m._chapterTitle) : ''}</p>`;
      if (c.transcript) {
        parts += `<div>${esc(c.transcript).replace(/\n/g, '<br>')}</div>`;
      } else {
        if (c.eyebrow) parts += `<p class="eyebrow">${esc(c.eyebrow)}</p>`;
        if (c.headline) parts += `<h2>${esc(c.headline)}</h2>`;
        const bg = ps.images && ps.images.hero && ps.images.hero.background;
        if (bg && bg.src && bg.alt) parts += `<p class="img">[Image: ${esc(bg.alt)}]</p>`;
        if (c.body) parts += `<p>${esc(c.body)}</p>`;
        (c.sections || []).forEach((s) => { if (s.heading) parts += `<h3>${esc(s.heading)}</h3>`; if (s.body) parts += `<p>${esc(s.body)}</p>`; });
        if (Array.isArray(c.choices) && c.choices.length) {
          parts += '<p><strong>Choose a response:</strong></p><ul>';
          c.choices.forEach((ch) => { parts += `<li>${esc(ch.text)}${ch.cue ? ` <em>(${esc(ch.cue)})</em>` : ''}${ch.correct ? ' — <strong>Best answer.</strong>' : ''}${ch.feedback ? ' ' + esc(ch.feedback) : ''}</li>`; });
          parts += '</ul>';
        }
      }
      parts += '</article><hr>';
    });
    return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">'
      + `<title>Transcript — ${esc(courseTitle)}</title><style>`
      + 'body{font:1.05rem/1.65 Georgia,"Times New Roman",serif;max-width:46rem;margin:2rem auto;padding:0 1.2rem;color:#1a1a1a;background:#fffdf8}'
      + 'h1{font-size:1.7rem}h2{font-size:1.3rem;margin-top:1.4em}h3{font-size:1.05rem;margin:.9em 0 .15em}'
      + '.meta{color:#666;font-size:.78rem;text-transform:uppercase;letter-spacing:.06em}'
      + '.eyebrow{color:#555;font-weight:700;text-transform:uppercase;letter-spacing:.06em;font-size:.85rem;margin-bottom:0}'
      + '.img{color:#555;font-style:italic}hr{border:none;border-top:1px solid #ddd;margin:2rem 0}ul{padding-left:1.2rem}</style></head>'
      + `<body><h1>${esc(courseTitle)} — Transcript</h1><p class="meta">Full readable text of every page.</p>${parts}</body></html>`;
  }
  function openTranscript() {
    try {
      const url = URL.createObjectURL(new Blob([buildCourseTranscript()], { type: 'text/html' }));
      window.open(url, '_blank', 'noopener');
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch (_e) {}
  }
  function toggleSettings() {
    const existing = document.getElementById('lh-settings-panel');
    if (existing) { narrHolderRestore(); existing.remove(); return; }
    const p = document.createElement('div'); p.id = 'lh-settings-panel'; p.setAttribute('role', 'dialog'); p.setAttribute('aria-label', 'Settings');
    p.innerHTML = '<h3>Settings</h3><label><input type="checkbox" id="lh-set-reduce"' + (prefersReduced() ? ' checked' : '')
      + '> Reduce motion<span class="hint">Turns off page transitions and text animations.</span></label>'
      + '<button id="lh-set-transcript" type="button" class="lh-set-btn">Open transcript ↗<span class="hint">Full readable text of the whole course, in a new tab.</span></button>'
      + '<button id="lh-set-reset" type="button" class="lh-set-btn">↺ Reset interactions<span class="hint">Clear every answer and reveal — all interactions return to their pre-click state.</span></button>';
    document.body.appendChild(p);
    // re-parent the persistent narration <audio> into the panel (native play/seek/volume/mute) if this page has it
    const na = document.getElementById('lh-narr-audio');
    if (na && na.getAttribute('src')) {
      const sec = document.createElement('div'); sec.className = 'lh-set-narr';
      const h4 = document.createElement('h4'); h4.textContent = 'Narration'; sec.appendChild(h4);
      sec.appendChild(na); p.appendChild(sec);
    }
    p.querySelector('#lh-set-reduce').onchange = (e) => {
      S._reduceMotion = !!e.target.checked;          // session-only — not persisted; resets to the OS pref next load
      applyReduceClass();
      const ex = document.querySelector('#lh-app .lh-hero-video'); if (ex) ex.remove();
      renderHeroVideo(S.index);                      // re-create + play the clip when motion is re-enabled (no-op if reduced)
    };
    p.querySelector('#lh-set-transcript').onclick = () => openTranscript();
    p.querySelector('#lh-set-reset').onclick = () => { close(); resetInteractions(); };
    const close = () => { narrHolderRestore(); p.remove(); };   // ALWAYS park the audio before removing the panel
    const onDoc = (ev) => { if (!p.contains(ev.target) && ev.target.id !== 'lh-settings') { close(); document.removeEventListener('mousedown', onDoc); } };
    setTimeout(() => document.addEventListener('mousedown', onDoc), 0);
    p.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') { close(); const g = document.getElementById('lh-settings'); if (g) g.focus(); } });
    p.querySelector('#lh-set-reduce').focus();
  }
  // Publish the actual rendered header + navbar heights so the hero can reserve them (chrome-safe
  // area). offsetHeight is 0 for hidden chrome (feat-header off, or no navbar in embed), so content
  // gets the full height back in those modes. Runs each render + on resize.
  function measureChrome() {
    const header = document.querySelector('.lh-header');
    const nav = document.getElementById('lh-navbar');
    const top = header ? header.offsetHeight : 0;
    const bottom = nav ? nav.offsetHeight : 0;
    document.body.style.setProperty('--lh-chrome-top', top + 'px');
    document.body.style.setProperty('--lh-chrome-bottom', bottom + 'px');
  }

  // Scroll affordances: a "more below" chevron (click to scroll) whenever content overflows, and an
  // a11y-safe scroll-to-continue gate. An end-sentinel + IntersectionObserver detects "reached the
  // end" — which fires on pixel-scroll OR when keyboard focus brings the end into view, so AT users
  // are never locked out. The gate only applies to overflowing pages on their FIRST visit.
  function ensureScrollCue() {
    let cue = document.getElementById('lh-scrollcue');
    if (!cue) {
      cue = document.createElement('button'); cue.id = 'lh-scrollcue'; cue.type = 'button';
      // purely a visual affordance for pointer users — keyboard/SR users reach the end by tabbing
      // through content (which also satisfies the scroll gate), so keep it out of the tab order/a11y tree
      cue.setAttribute('aria-hidden', 'true'); cue.tabIndex = -1;
      cue.onclick = () => {
        const reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        window.scrollBy({ top: Math.round(window.innerHeight * 0.82), behavior: reduce ? 'auto' : 'smooth' });
      };
      document.body.appendChild(cue);
    }
    return cue;
  }
  function setupScrollAffordances(i) {
    const id = pageMeta(i).id;
    if (S._endObs) { S._endObs.disconnect(); S._endObs = null; }
    const oldS = document.getElementById('lh-end-sentinel'); if (oldS) oldS.remove();
    const cue = ensureScrollCue(); cue.hidden = true;
    const container = document.querySelector('#lh-app .lh-page') || document.getElementById('lh-app');
    if (!container) return;
    const sentinel = document.createElement('div'); sentinel.id = 'lh-end-sentinel'; sentinel.setAttribute('aria-hidden', 'true');
    sentinel.style.cssText = 'width:100%;height:1px;pointer-events:none;';
    container.appendChild(sentinel);
    const overflows = document.documentElement.scrollHeight > window.innerHeight + 4;
    const alreadyVisited = S.visitedAtBoot && S.visitedAtBoot.has(i); // prior-session visit, not this arrival
    // A scroll-gated page with no OTHER interaction unlocks the next page once its scroll requirement is
    // met — by reaching the end, OR (the deadlock fix) when the page FITS so there's nothing to scroll.
    // Without this, a `requires: scroll` page that doesn't overflow can never advance (Next/Begin stay dead).
    const scrollUnlock = () => { if (!hasChoices(i) && !hasReveal(i) && !hasJournal(i) && sectionsRevealDone(i) && S.progression && i + 1 < S.order.length) S.progression.unlock(i + 1); };
    // The visual "more below" cue ALWAYS shows on overflow (incl. review/embed). The scroll-to-continue
    // GATE (which blocks advancing) only applies in the real learner flow — review/preview is free-nav.
    // Scroll-GATE only pages whose gate is scroll itself. Pages with their OWN interaction (choices,
    // reveal, journal, reveal-cards) are gated by that interaction — NOT also by scroll. Otherwise a tall
    // reveal/journal page adds a hidden scroll-to-end requirement on top, and since revealing/typing grows
    // the page, the "end" keeps moving and Next never activates. (Mirrors scrollUnlock's exclusions above.)
    S.needsScroll[id] = !EMBED && overflows && !alreadyVisited && !hasChoices(i) && !hasReveal(i) && !hasJournal(i) && !hasSectionsReveal(i);
    if (!overflows) { S.scrollDone[id] = true; scrollUnlock(); return; } // fits → trivially satisfied → unlock next
    S._endObs = new IntersectionObserver((entries) => {
      const atEnd = entries[entries.length - 1].isIntersecting;
      cue.hidden = atEnd;
      if (atEnd && !S.scrollDone[id]) { S.scrollDone[id] = true; scrollUnlock(); wireChrome(); }
    }, { root: null, rootMargin: '0px 0px 16px 0px', threshold: 0 }); // small forgiveness; releases as the end reaches view
    S._endObs.observe(sentinel);
  }
  function renderNavBar() {
    let bar = document.getElementById('lh-navbar');
    if (!bar) {
      bar = document.createElement('nav'); bar.id = 'lh-navbar'; bar.setAttribute('aria-label', 'Course navigation');
      // aria-label gives a clean accessible name ("Back"/"Next") so the ‹ › glyphs aren't read out
      bar.innerHTML = '<button id="lh-prev" type="button" aria-label="Back">‹ Back</button><span id="lh-navlabel"></span><button id="lh-next" type="button" aria-label="Next">Next ›</button>';
      document.body.appendChild(bar);
      bar.querySelector('#lh-prev').onclick = () => navTo(S.index - 1);
      bar.querySelector('#lh-next').onclick = () => { if (canAdvanceFrom(S.index) || (EMBED && bypassAllowed())) navTo(S.index + 1); };
    }
    const i = S.index, total = S.order.length, m = pageMeta(i);
    const freeNav = EMBED && bypassAllowed();   // review surfaces move freely (no gating)
    bar.querySelector('#lh-prev').disabled = !isReachable(i - 1);
    const nextBtn = bar.querySelector('#lh-next');
    nextBtn.disabled = !(i + 1 < total && (canAdvanceFrom(i) || freeNav) && isReachable(i + 1));
    const gated = !gateSatisfied(i);
    nextBtn.title = gated ? 'Scroll to the end to continue' : '';
    nextBtn.classList.toggle('lh-next--gated', gated);
    bar.querySelector('#lh-navlabel').textContent = m._chapterTitle || '';
  }
  function closeMenu(menu) { const opener = menu && menu._opener; if (menu) menu.remove(); try { if (opener && opener.focus) opener.focus(); } catch (_e) {} }
  function toggleMenu() {
    let menu = document.getElementById('lh-menu-overlay'); if (menu) { closeMenu(menu); return; }
    menu = document.createElement('div'); menu.id = 'lh-menu-overlay';
    menu.setAttribute('role', 'dialog'); menu.setAttribute('aria-modal', 'true'); menu.setAttribute('aria-label', 'Course menu');
    const byChapter = [];
    S.order.forEach((m, idx) => {
      let g = byChapter.find((x) => x.id === m._chapterId);
      if (!g) { g = { id: m._chapterId, title: m._chapterTitle, items: [] }; byChapter.push(g); }
      g.items.push({ m, idx });
    });
    const currentChapterId = (pageMeta(S.index) || {})._chapterId;
    let html = '<div class="lh-menu-card"><h2>Course menu</h2><p class="lh-menu-help">Chapters collapse so long courses stay scannable. The current chapter is open.</p>';
    byChapter.forEach((g, chapterIdx) => {
      const panelId = `lh-menu-chapter-${chapterIdx}`;
      const chapterTitle = g.title || `Chapter ${chapterIdx + 1}`;
      const currentInChapter = g.items.some(({ idx }) => idx === S.index);
      const expanded = currentInChapter || (!currentChapterId && chapterIdx === 0);
      const seenCount = g.items.filter(({ idx }) => S.visits && S.visits.isUnlocked(idx)).length;
      const chReachable = g.items.some(({ idx }) => isReachable(idx)); // any page reachable → chapter open-able
      const chDone = g.items.length > 0 && seenCount === g.items.length;
      const meta = chDone ? '<span class="lh-seen" title="Completed">✓ done</span>'
        : (!chReachable ? '<span class="lh-menu-chapter-lock" aria-label="Locked">🔒 locked</span>'
          : `${seenCount}/${g.items.length} viewed`);
      html += `<section class="lh-menu-chapter ${expanded ? 'is-open' : ''}${chReachable ? '' : ' is-locked'}">`
        + `<button type="button" class="lh-menu-chapter-toggle" aria-expanded="${expanded ? 'true' : 'false'}" aria-controls="${panelId}">`
        + `<span class="lh-menu-chapter-title">${esc(chapterTitle)}</span>`
        + `<span class="lh-menu-chapter-meta">${meta}</span>`
        + `<span class="lh-menu-chevron" aria-hidden="true">⌄</span>`
        + `</button><ol id="${panelId}" class="lh-menu-page-list" ${expanded ? '' : 'hidden'}>`;
      g.items.forEach(({ m, idx }) => {
        const r = isReachable(idx);
        const seen = S.visits && S.visits.isUnlocked(idx);
        const cur = idx === S.index;
        html += `<li><button type="button" data-i="${idx}" ${r ? '' : 'disabled'} ${cur ? 'class="lh-current" aria-current="page"' : ''}>`
          + `<span class="lh-menu-num" aria-hidden="true">${idx + 1}</span> ${cur ? '<span class="lh-here">▸</span> ' : ''}${esc(m.title || m.id)}${seen ? ' <span class="lh-seen">✓</span>' : ''}${r ? '' : ' 🔒'}</button></li>`;
      });
      html += '</ol></section>';
    });
    html += '<button id="lh-menu-close" type="button">Close</button></div>';
    menu.innerHTML = html;
    menu.querySelectorAll('.lh-menu-chapter-toggle').forEach((b) => {
      b.onclick = () => {
        const panel = document.getElementById(b.getAttribute('aria-controls'));
        const expanded = b.getAttribute('aria-expanded') === 'true';
        b.setAttribute('aria-expanded', expanded ? 'false' : 'true');
        if (panel) panel.hidden = expanded;
        const section = b.closest && b.closest('.lh-menu-chapter');
        if (section) section.classList.toggle('is-open', !expanded);
      };
    });
    menu.querySelectorAll('[data-i]').forEach((b) => { b.onclick = () => { menu.remove(); navTo(Number(b.dataset.i)); }; }); // nav → transition + focus to new h1
    menu.querySelector('#lh-menu-close').onclick = () => closeMenu(menu);
    menu.onclick = (e) => { if (e.target === menu) closeMenu(menu); };
    document.body.appendChild(menu);
    // a11y: modal focus management — remember opener, focus first control, trap Tab, Escape closes
    menu._opener = document.activeElement;
    const focusables = () => Array.prototype.slice.call(menu.querySelectorAll('button:not([disabled])'))
      .filter((el) => el.offsetParent !== null); // skip page buttons inside collapsed chapters
    // Open scrolled to the current page (centered) and land focus there, so a long course opens where you
    // are rather than at the top. Falls back to the first control if there's no current item.
    const current = menu.querySelector('.lh-current');
    if (current) current.scrollIntoView({ block: 'center' });
    const first = current || focusables()[0]; if (first) first.focus({ preventScroll: true });
    menu.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.preventDefault(); closeMenu(menu); return; }
      if (e.key !== 'Tab') return;
      const f = focusables(); if (!f.length) return;
      const lo = f[0], hi = f[f.length - 1];
      if (e.shiftKey && document.activeElement === lo) { e.preventDefault(); hi.focus(); }
      else if (!e.shiftKey && document.activeElement === hi) { e.preventDefault(); lo.focus(); }
    });
  }

  // ---------- state / normalization ----------
  function getSnapshot() {
    const m = pageMeta(S.index) || {};
    return { pageId: m.id, chapterId: m._chapterId, theme: ACTIVE.theme, skinId: ACTIVE.skin && ACTIVE.skin.skinId, style: (pageState(S.index) || {}).style, index: S.index, total: S.order.length, dirty: S.dirty };
  }
  function exportNormalized() {
    const exp = { schemaVersion: '0.1.0', courseId: ACTIVE.courseId, theme: ACTIVE.theme, skin: R.clone(ACTIVE.skin), defaultStyle: ACTIVE.defaultStyle, pages: R.clone(ACTIVE.pages) };
    if (ACTIVE.logo) { exp.logo = ACTIVE.logo; exp.logoAlt = ACTIVE.logoAlt || ''; }
    if (ACTIVE.panel) exp.panel = R.clone(ACTIVE.panel);
    return exp;
  }
  function validateNormalized(obj) {
    const errors = [];
    if (!obj || typeof obj !== 'object') { errors.push('root must be an object'); return { ok: false, errors }; }
    if (!obj.pages || typeof obj.pages !== 'object') errors.push('pages object required');
    if (obj.theme && !['htim-primary', 'htim-dark', 'htim-paper'].includes(R.normalizeTheme(obj.theme))) errors.push('unknown theme: ' + obj.theme);
    // skins are an open set (catalog-driven); an unknown id just falls back to the base look — not an error
    if (obj.pages) for (const m of S.order) {
      if (!obj.pages[m.id]) errors.push('missing page: ' + m.id);
      else if (obj.pages[m.id]._draft) errors.push('draft placeholder (content missing): ' + m.id); // release gate
      else {
        const z = obj.pages[m.id].images && obj.pages[m.id].images.hero && obj.pages[m.id].images.hero.background && obj.pages[m.id].images.hero.background.zoom;
        if (z !== undefined && (typeof z !== 'number' || z < 1 || z > 4)) errors.push(`${m.id}: zoom must be a number 1–4`);
      }
    }
    if (window.LHSchema && obj.pages) for (const id of Object.keys(obj.pages)) {
      const r = window.LHSchema.validatePage(obj.pages[id]); if (!r.ok) r.errors.forEach((x) => errors.push(`${id}: ${x}`));
    }
    return { ok: errors.length === 0, errors };
  }
  function applyNormalized(obj) {
    const v = validateNormalized(obj);
    if (!v.ok) return v; // fail-safe: active state unchanged
    ACTIVE.theme = obj.theme || ACTIVE.theme;
    if (obj.skin) ACTIVE.skin = R.clone(obj.skin);
    if (obj.defaultStyle) ACTIVE.defaultStyle = obj.defaultStyle;
    if (obj.panel !== undefined) ACTIVE.panel = obj.panel ? R.clone(obj.panel) : null;
    ACTIVE.pages = R.clone(obj.pages);
    S._themeOverridden = true;
    render();
    return { ok: true, errors: [] };
  }
  function recomputeDirty() {
    if (!S.baseline) { S.dirty = false; return false; } // baseline not set yet (pages still warming)
    S.dirty = JSON.stringify(exportNormalized()) !== JSON.stringify(S.baseline);
    return S.dirty;
  }

  // ---------- the formal runtime <-> editor seam API (bridge calls ONLY these) ----------
  function applyPatch(patch) {
    if (patch && patch.theme !== undefined) S._themeOverridden = true;
    R.deepMerge(ACTIVE, patch || {});
    render();
    return { dirty: S.dirty, snapshot: getSnapshot() };
  }
  function gotoPage(pageId, opts) {
    const j = S.order.findIndex((m) => m.id === pageId);
    if (j < 0) return false;
    if (opts && opts.force && bypassAllowed() && !isReachable(j)) S.progression.unlock(j); // admin jump — bypass gating (inert in a sealed learner build)
    return go(j), true;
  }
  function getPages() {
    return S.order.map((m, i) => ({ id: m.id, title: m.title || m.id, chapter: m._chapterTitle, reachable: isReachable(i), current: i === S.index }));
  }
  // after a server-side save: current state becomes the new durable baseline
  function markSaved() {
    S.baseline = R.clone(exportNormalized());
    recomputeDirty();
    // tell subscribers the dirty state changed (no DOM re-render) so the Save button
    // de-arms the moment a save lands, from every save path — not just the main button's.
    emitEvent('STATE_UPDATED', { snapshot: getSnapshot() });
    return getSnapshot();
  }
  function resetState() {
    ACTIVE.pages = R.clone(S.baseline.pages); ACTIVE.theme = S.baseline.theme;
    ACTIVE.skin = R.clone(S.baseline.skin) || { skinId: 'beacon' };
    ACTIVE.panel = S.baseline.panel ? R.clone(S.baseline.panel) : null;
    S._themeOverridden = false;
    render();
    return getSnapshot();
  }
  // Lightweight placement commit — placement is pure CSS on the existing card, so we update
  // state + restyle in place WITHOUT a re-render (no DOM rebuild = no flicker while editing).
  function commitPlacement(placement) {
    const ps = pageState(S.index);
    if (!ps) return false;
    ps.settings = ps.settings || {};
    if (placement == null) delete ps.settings.placement;
    else ps.settings.placement = R.clone(placement);
    applyPlacement(ps);                                  // move the text card
    if (hasFigure(S.index)) {
      const app = document.getElementById('lh-app');
      // panel mode staying panel → just re-aim the image; crossing the center boundary (panel↔background) → full re-render
      if (app.classList.contains('lh-split') && !isCenterPlacement(ps)) positionFigure(ps);
      else render();
    }
    recomputeDirty();
    emitEvent('STATE_UPDATED', { snapshot: getSnapshot() });
    return true;
  }
  // Same lightweight, no-re-render seam for panel opacity/blur. panel may carry either key alone.
  function commitPanel(panel) {
    const ps = pageState(S.index);
    if (!ps) return false;
    ps.settings = ps.settings || {};
    if (panel == null || (panel.opacity == null && panel.blur == null)) delete ps.settings.panel;
    else ps.settings.panel = R.clone(panel);
    applyPanel(ps);
    recomputeDirty();
    emitEvent('STATE_UPDATED', { snapshot: getSnapshot() });
    return true;
  }
  // Hero tint sliders (still scrim + independent video scrim) — same no-re-render seam: update the
  // live page state and re-apply the CSS vars only, so dragging never re-renders (no text flash,
  // and the live value sticks instead of being reset by a render).
  function commitHeroTint(settings) {
    const ps = pageState(S.index);
    if (!ps) return false;
    ps.settings = ps.settings || {};
    const s = settings || {};
    ['heroTint', 'heroVideoTint'].forEach((k) => {
      if (s[k] == null || s[k] === '') delete ps.settings[k]; else ps.settings[k] = Number(s[k]);
    });
    applyHeroTint(ps);
    recomputeDirty();
    emitEvent('STATE_UPDATED', { snapshot: getSnapshot() });
    return true;
  }
  // Course-wide panel default (lives on <body>; per-page overrides win). Same no-re-render seam.
  function commitCoursePanel(panel) {
    if (panel == null || (panel.opacity == null && panel.blur == null)) ACTIVE.panel = null;
    else ACTIVE.panel = R.clone(panel);
    applyCoursePanel();
    recomputeDirty();
    emitEvent('STATE_UPDATED', { snapshot: getSnapshot() });
    return true;
  }
  // Reset ALL presentation to defaults across the whole course, KEEPING content (text, images,
  // choices, structure). Course: theme/skin/style → engine defaults, panel override cleared (so the
  // skin's own default opacity governs — beacon = 90, i.e. the spec baseline; other skins → theirs).
  // Pages: per-page style/placement/panel/full-bleed cleared, theme/layout → defaults. Logo kept (brand asset).
  function resetToDefaults() {
    ACTIVE.theme = 'htim-primary';
    ACTIVE.skin = { skinId: 'beacon' };
    ACTIVE.defaultStyle = 'cinematic';
    ACTIVE.panel = null;
    Object.keys(ACTIVE.pages).forEach((id) => {
      const p = ACTIVE.pages[id]; if (!p) return;
      delete p.style; p.theme = 'htim-primary'; p.layout = 'centered';
      if (p.settings) { delete p.settings.placement; delete p.settings.panel; delete p.settings.fullBleed; p.settings.theme = 'htim-primary'; p.settings.layout = 'centered'; }
    });
    S._themeOverridden = true;
    render();
    recomputeDirty();
    emitEvent('STATE_UPDATED', { snapshot: getSnapshot() });
    return getSnapshot();
  }
  function subscribeRendererEvents(fn) { listeners.push(fn); return () => { const k = listeners.indexOf(fn); if (k >= 0) listeners.splice(k, 1); }; }
  function setEditorSession(id) { S.editorSession = id || true; }
  function isEditorConnected() { return !!S.editorSession; }

  // ---------- boot ----------
  // Missing-content policy (option 2, agreed 2026-06-10): authoring renders a VISIBLE draft
  // placeholder + emits a diagnostic (never a blank page / silent failure). Placeholders carry
  // _draft:true, which validateNormalized flags — so learner/published builds fail validation
  // before release instead of shipping placeholders.
  function draftPlaceholder(entry, ch, err) {
    S.diagnostics.push({ code: 'content.missing-page', severity: 'warning', pageId: entry.id, message: `page.json missing for "${entry.id}" (${err && err.message || err})` });
    try { console.error(`[lh-course] missing content for "${entry.id}" — rendering draft placeholder.`, err); } catch (_e) {}
    return {
      id: entry.id, _draft: true, title: (entry.title || entry.id) + ' (draft)',
      settings: { layout: 'centered', features: { header: true, progress: true, menu: true } },
      images: { hero: { background: { src: '' } } },
      content: {
        eyebrow: 'DRAFT — content missing',
        headline: entry.title || entry.id,
        body: `No page.json found for "${entry.id}". Create pages/${entry.id}/page.json (or fix the chapter manifest). This placeholder blocks release validation.`,
        cta: 'Continue'
      }
    };
  }

  // Build the nav ORDER from chapter manifests only — no page.json fetch. Page CONTENT
  // (ACTIVE.pages) is loaded lazily by ensurePage(): the start page before first paint, the
  // rest in a background pass. This makes first paint independent of course length (478 pages
  // no longer block the opening screen on 478 serial fetches).
  function buildActive() {
    S._entryById = {};
    for (const ch of S.chapters) {
      for (const entry of (ch.pages || [])) {
        S._entryById[entry.id] = { entry, ch };
        S.order.push({
          id: entry.id, title: entry.title || entry.id, // content.title backfilled on load if absent
          advance: entry.advance, layoutId: entry.layoutId, navigation: entry.navigation,
          lockedAtStart: entry.lockedAtStart,
          _chapter: ch, _chapterId: ch.chapterId, _chapterTitle: ch.title,
          _chapterStyle: ch.style, _chapterTheme: ch.theme
        });
      }
    }
  }

  // Lazily load one page's content. Dedupes concurrent requests (nav + prefetch + background pass
  // can all ask for the same page) via a promise cache, so each page.json is fetched at most once.
  function ensurePage(i) {
    const m = S.order[i]; if (!m) return Promise.resolve(null);
    if (ACTIVE.pages[m.id]) return Promise.resolve(ACTIVE.pages[m.id]);
    if (!S._pageLoads) S._pageLoads = {};
    if (!S._pageLoads[m.id]) {
      const ref = S._entryById[m.id] || { entry: m, ch: m._chapter || {} };
      S._pageLoads[m.id] = (async () => {
        let content;
        try { content = await R.loadPage(S.course.courseId, m.id); }
        catch (err) { content = draftPlaceholder(ref.entry, ref.ch, err); }
        const ps = R.clone(content);
        ps.style = ref.entry.style || ref.ch.style || (S.course.defaultStyle) || 'cinematic';
        if (!ACTIVE.base) ACTIVE.base = {};
        ACTIVE.base[m.id] = R.clone(content); // clean adapter base (no style/override) — the OL-P2 save-diff basis
        const ov = S.overridesByPage && S.overridesByPage[m.id];
        if (ov && ov.patch) {
          // OL-P3 conflict detection: was this override made against THIS base? Flag if the stored _baseHash
          // no longer matches the current base (storyboard changed under the edit) OR is ABSENT/null — a
          // null hash means provenance is unknown, so we CANNOT confirm the edit is current. Treating null as
          // "clean" was a silent-loss hole (a hashless override clobbered upstream with no flag anywhere).
          const idMismatch = ov._identity && ov._identity !== identityHashOf(m.id); // T3: id reused for a different page
          if (!ov._baseHash || ov._baseHash !== baseHashOf(content) || idMismatch) {
            (S.overrideConflicts = S.overrideConflicts || {})[m.id] = { storedHash: ov._baseHash || null, currentHash: baseHashOf(content), idMismatch: !!idMismatch };
            try { console.warn(`[lh-course] override on "${m.id}" ${idMismatch ? 'targets a page whose identity changed (id reused for a different page)' : (ov._baseHash ? 'was made against a different base (content changed since the edit)' : 'has no recorded base (unverifiable provenance)')} — needs review`); } catch (_e) {}
          }
          applyOverride(ps, ov.patch); // resolve base ⊕ override for preview
        }
        ACTIVE.pages[m.id] = ps;
        if (ps.title && ps.title !== m.title) m.title = ps.title;        // menu label follows an overridden title
        else if (!ref.entry.title && content.title) m.title = content.title; // backfill order title from content
        return ps;
      })();
    }
    return S._pageLoads[m.id];
  }

  // Warm the rest of the course in the background (bounded parallelism), then set the editor
  // baseline. Non-blocking: first paint already happened; this just makes later navigation instant.
  async function loadRemainingPages() {
    const pending = S.order.map((_m, i) => i).filter((i) => !ACTIVE.pages[S.order[i].id]);
    const CONC = 24; // a few dozen tiny JSON fetches at a time — not 478 at once
    for (let k = 0; k < pending.length; k += CONC) {
      await Promise.all(pending.slice(k, k + CONC).map((i) => ensurePage(i)));
    }
    S.baseline = R.clone(exportNormalized()); // dirty-tracking baseline now that all pages are present
    S._allPagesLoaded = true;
  }

  // Client-side-adapt (roundtable v7 §18.B): build the course IN THE BROWSER from a master storyboard,
  // feeding the existing baked hooks (LH_COURSE/CHAPTERS/CONTENT). Entry points: a baked window.LH_MASTER
  // (the drop-in package) OR ?master=<url> [&assets=<url>] (dev/preview). Lets the delivered zip ship the
  // identical Engage content.json and page it at boot — no pre-materialized pages.
  // The producer bridge (tracking-bridge.js) is an async-injected ES module (see course.html) — it
  // defines window.LHTracker + dispatches `lh-tracker-ready` AFTER boot.js runs, so the first lifecycle
  // events (courseStart, the start page's experienced) would fire before the tracker exists and be
  // silently dropped — no LMSInitialize/score/completion in a real LMS (win1's C5 oracle caught this).
  // Wait for the bridge before the first emits. Over file:// no bridge loads (by design), so don't stall;
  // over http cap the wait so a bridge-less host still paints. courseStart is idempotent on the bridge
  // side, and we DON'T re-fire pageExperienced (no guard there) — go() emits it once the tracker is ready.
  // Integrity bypasses (gotoPage force, ?embed/?page deep-link past gating, ?dev=1) are allowed in
  // authoring/preview/dev contexts but NOT in a delivered (sealed) learner package — closes the
  // `?embed=1&page=…` jump and the `LHCourse.gotoPage(force)` console bypass. A --dev-unlock QA build
  // re-bakes LH_DEV so a sealed package can still be driven for testing. Default (unbuilt hub/editor):
  // nothing baked → allowed, so the editor/showroom keep their deep-link/force behaviour.
  function bypassAllowed() {
    return (typeof window === 'undefined') ? true : (!window.LH_SEALED || window.LH_DEV === true);
  }

  function trackerReady(timeoutMs = 3000) {
    if (typeof window === 'undefined' || window.LHTracker) return Promise.resolve();
    if (typeof location !== 'undefined' && location.protocol === 'file:') return Promise.resolve();
    return new Promise((resolve) => {
      let done = false; const fin = () => { if (done) return; done = true; resolve(); };
      window.addEventListener('lh-tracker-ready', fin, { once: true });
      setTimeout(fin, timeoutMs);
    });
  }

  async function maybeClientSideAdapt() {
    if (typeof window === 'undefined' || !window.LHAdapt) return;
    let master = window.LH_MASTER || null;
    const murl = qp('master') || window.LH_MASTER_URL; // package: window.LH_MASTER_URL = 'content.json' (fetched + adapted at boot)
    if (!master && murl) {
      try { master = await (await fetch(murl)).json(); } catch (_e) { return; }
      const aurl = qp('assets');
      if (aurl) { try { window.LH_ASSET_MAP = window.LHAdapt.buildAssetMap(await (await fetch(aurl)).json()); } catch (_e) {} }
    }
    if (!master) return;
    master = (master.content && master.content.screens) ? master.content : master; // accept envelope or raw
    if (window.LH_ASSET_MAP) window.LHAdapt.setAssetMap(window.LH_ASSET_MAP);
    const mt = window.LHAdapt.materialize(master, qp('course') || 'htim-full-paged', master.title || 'Course');
    window.LH_COURSE = mt.course; window.LH_CHAPTERS = mt.chapters; window.LH_CONTENT = mt.content;
  }

  // Click any course image (an <img> or a hero/figure background photo) to view it full-screen;
  // click again (or Esc) to dismiss. Engine-wide + automatic — one delegated listener.
  function setupLightbox() {
    if (S._lightboxReady) return; S._lightboxReady = true;
    document.addEventListener('click', (e) => {
      if (document.getElementById('lh-lightbox')) return;                 // overlay handles its own dismiss
      const t = e.target;
      const img = t.closest && t.closest('#lh-app img');
      if (img && img.src) { openLightbox(img.src); return; }
      if (t.closest && t.closest('button, a, input, textarea, select, .lh-card, #lh-navbar, .lh-header')) return; // skip chrome
      let el = t, url = null;
      while (el && el !== document.body) {
        if (el.nodeType === 1) {
          // check the element AND its ::before/::after (the hero image often rides a pseudo-element)
          for (const pseudo of [null, '::before', '::after']) {
            const bg = getComputedStyle(el, pseudo).backgroundImage;
            const m = bg && bg.match(/url\(["']?([^"')]+)["']?\)/);   // a url() = a real photo (gradients have no url())
            if (m && !/^data:image\/svg/i.test(m[1])) { url = m[1]; break; }
          }
        }
        if (url) break;
        el = el.parentElement;
      }
      if (url) openLightbox(url);
    });
  }
  function openLightbox(url) {
    const existing = document.getElementById('lh-lightbox'); if (existing) { existing.remove(); return; }
    const ov = document.createElement('div'); ov.id = 'lh-lightbox'; ov.setAttribute('role', 'dialog'); ov.setAttribute('aria-label', 'Image — full screen (click or press Escape to close)');
    const im = document.createElement('img'); im.src = url; im.alt = ''; ov.appendChild(im);
    const onKey = (ev) => { if (ev.key === 'Escape') close(); };
    const close = () => { ov.remove(); document.removeEventListener('keydown', onKey); };
    ov.addEventListener('click', close);
    document.addEventListener('keydown', onKey);
    document.body.appendChild(ov);
  }
  async function boot() {
    await maybeClientSideAdapt(); // may populate window.LH_COURSE/CHAPTERS/CONTENT from a master
    // One shared engine, many courses: in dev, content is served per-course under
    // /course-content/<course>/ (static mount → courses/<course>/). Baked bundles ignore this
    // URL (loadCourse returns from window.LH_COURSE). Course is chosen by ?course=, default demo.
    const courseName = qp('course') || 'lighthouse-moments';
    const courseUrl = (typeof window !== 'undefined' && window.LH_COURSE) ? 'course.json' : `/course-content/${encodeURIComponent(courseName)}/course.json`;
    const { course, chapters } = await R.loadCourse(courseUrl);
    S.course = course; S.chapters = chapters; ACTIVE.courseId = course.courseId;
    S.overridesByPage = await loadOverrides(courseName); // OL-P1: sparse human edit layer, applied per-page in ensurePage
    ACTIVE.theme = (course.theme && course.theme.themeId) || 'htim-primary';
    ACTIVE.skin = (course.skin && course.skin.skinId) ? R.clone(course.skin) : { skinId: 'beacon' };
    ACTIVE.defaultStyle = course.defaultStyle || 'cinematic';
    ACTIVE.panel = (course.panel && (course.panel.opacity != null || course.panel.blur != null)) ? R.clone(course.panel) : null; // course-wide panel default
    ACTIVE.logo = course.logo || null; ACTIVE.logoAlt = course.logoAlt || ''; // custom uploaded logo (data URI)
    S.xfadeMs = (course.motion && Number(course.motion.transitionMs)) || 175; // page crossfade duration (each way)
    document.body.style.setProperty('--lh-xfade', S.xfadeMs + 'ms');
    applyReduceClass(); // reflect the user/OS reduce-motion preference up front
    ensureSkipLink();
    setupLightbox(); // click any image → full-screen; click/Esc → back
    // Showroom/preview overrides via URL: ?skin= / ?theme= / ?style= (non-persistent display).
    const qSkin = qp('skin'), qTheme = qp('theme'), qStyle = qp('style');
    if (qSkin) ACTIVE.skin = { skinId: qSkin };
    if (qTheme) { ACTIVE.theme = qTheme; S._themeOverridden = true; }
    if (qStyle) S._styleOverride = qStyle;
    buildActive(); // nav order from manifests only; page content loads lazily (see ensurePage)
    detectOrphanedOverrides(); // flag overrides whose page was removed upstream (else silently lost — A2)
    S.progression = R.Progression(`lh-course-progress:${course.courseId}`, S.order.length);
    S.progression.restore();
    S.visits = R.Progression(`lh-course-visited:${course.courseId}`, S.order.length);
    S.visits.restore();
    // snapshot pages visited in a PRIOR session (before go() marks the current arrival) — the
    // scroll-gate only applies on a genuine first visit, so it must not count this session's arrival.
    S.visitedAtBoot = new Set();
    S.order.forEach((_m, idx) => { if (S.visits.isUnlocked(idx)) { S.viewed.add(idx); S.visitedAtBoot.add(idx); } });
    // restore prior practice answers (resume) + unlock the page after any answered choice page
    try { S.answered = JSON.parse(localStorage.getItem('lh-course-answers:' + course.courseId)) || {}; } catch (_e) { S.answered = {}; }
    S.order.forEach((mm, idx) => { if (S.answered[mm.id] && idx + 1 < S.order.length) S.progression.unlock(idx + 1); });
    try { S.revealed = JSON.parse(localStorage.getItem('lh-course-reveals:' + course.courseId)) || {}; } catch (_e) { S.revealed = {}; }
    S.order.forEach((mm, idx) => { if (S.revealed[mm.id] && idx + 1 < S.order.length) S.progression.unlock(idx + 1); });
    try { S.journalText = JSON.parse(localStorage.getItem('lh-course-journal:' + course.courseId)) || {}; } catch (_e) { S.journalText = {}; }
    S.order.forEach((mm, idx) => { if ((S.journalText[mm.id] || '').trim().length >= JOURNAL_MIN && idx + 1 < S.order.length) S.progression.unlock(idx + 1); });
    try { S.sectionsOpened = JSON.parse(localStorage.getItem('lh-course-sections:' + course.courseId)) || {}; } catch (_e) { S.sectionsOpened = {}; }
    S.order.forEach((mm, idx) => { if (sectionsRevealDone(idx) && idx + 1 < S.order.length && (S.sectionsOpened[mm.id] || []).length) S.progression.unlock(idx + 1); });
    (R.initialUnlockedPageIndexes ? R.initialUnlockedPageIndexes(S.order, true) : [0]).forEach((idx) => S.progression.unlock(idx));
    S.progression.unlock(0);
    // ?dev=1 — unlock every page at boot for testing (jump straight to the assessment, etc.). Gated:
    // inert in a sealed delivery package; only honoured in authoring/preview or a --dev-unlock QA build.
    if (qp('dev') === '1' && bypassAllowed()) { S.order.forEach((_m, idx) => S.progression.unlock(idx)); }
    await trackerReady(); // don't drop courseStart/first-experienced if the producer bridge loads late
    if (window.LHTracker) window.LHTracker.courseStart(course.courseId);
    // Close the SCORM session on unload: emit 'terminated' so the adapter calls LMSFinish/Terminate.
    // course.html had no such wiring (only engage-mount.js did) — win1's C5 oracle caught the SCO never
    // closing. pagehide (not unload) for bfcache/mobile reliability; once + producer guard = single finish.
    window.addEventListener('pagehide', function () {
      try { if (window.LHTracker && window.LHTracker.terminate) window.LHTracker.terminate(ACTIVE.courseId); } catch (_e) {}
    }, { once: true });
    const want = qp('page'); let start = 0;
    if (want) {
      const j = S.order.findIndex((m) => m.id === want);
      // learners are gated to reachable pages; embed/preview (showroom, editor) may deep-link anywhere —
      // but NOT a sealed delivery package (bypassAllowed() false there), so `?embed=1&page=…` can't jump ahead
      if (j >= 0 && (isReachable(j) || (EMBED && bypassAllowed()))) { if (!isReachable(j)) S.progression.unlock(j); start = j; }
    }
    await go(start); // loads + renders just the start page → first paint (no longer waits on all pages)
    navFocus = true; // subsequent navigations move focus to the page heading (initial load left alone)
    let rzT; window.addEventListener('resize', () => { clearTimeout(rzT); rzT = setTimeout(measureChrome, 120); });
    emitEvent('READY', { snapshot: getSnapshot(), diagnostics: S.diagnostics });
    // Warm the rest of the course in the background, once idle, so it never competes with the
    // start page's render/hero. Navigation stays instant; the editor baseline is set when done.
    const warm = () => { loadRemainingPages().catch((e) => { try { console.warn('[lh-course] background page warm failed', e); } catch (_e) {} }); };
    if (window.requestIdleCallback) requestIdleCallback(warm, { timeout: 2500 }); else setTimeout(warm, 400);
  }

  window.LHCourse = {
    boot, ACTIVE, S,
    // formal seam API (stable; the editor bridge + admin call only these)
    getSnapshot, applyPatch, gotoPage, getPages, resetState, markSaved,
    exportNormalized, validateNormalized, applyNormalized, computeOverride, getOverrideConflicts, overrideEntryFor, acknowledgeConflict, getOrphanedOverrides,
    previewHeroZoom, commitPlacement, commitPanel, commitCoursePanel, commitHeroTint, resetToDefaults,
    subscribeRendererEvents, setEditorSession, isEditorConnected
  };
  if (document.readyState !== 'loading') boot(); else document.addEventListener('DOMContentLoaded', boot);
})();
