/*
 * LH course — admin JSON-utility hatch (yoga2). AUTHORING-PROFILE ONLY (current product call:
 * ships in the course, password-gated).
 *
 * v3 (Ferdinand 2026-06-10):
 *  - Edit Page tab FOLLOWS COURSE NAVIGATION (no page picker) — it's edit-current-page.
 *    Per-page buffers persist, so navigating away and back keeps unapplied typing.
 *  - Apply = in-memory + saves a DRAFT to localStorage (if available) so a partially-edited
 *    course can be resumed later. Restore prompt on next admin entry; 🗑 Draft discards.
 *  - Download menu: current page / all CHANGED files (zip) / ALL files (zip). Zips are built
 *    client-side (vendored JSZip — no server) and include README + change manifest.
 *  - Fail-safe rules unchanged: buffers; validate-without-mutate; apply-only-after-validation.
 *  - Calls ONLY the LHCourse seam API.
 */
(function () {
  const qp = (n) => { try { return new URLSearchParams(location.search).get(n); } catch (_e) { return null; } };
  const wantAdmin = qp('admin') !== null;
  // wait for progression too — getPages()/isReachable() deref it, so building the panel before
  // boot finishes would throw (TypeError: …reading 'isUnlocked').
  const ready = () => window.LHCourse && window.LHCourse.S && window.LHCourse.S.course && window.LHCourse.S.progression;

  const THEMES = ['htim-primary', 'htim-dark', 'htim-paper'];
  const SKINS = ['beacon', 'fieldbook', 'console'];   // fallback; replaced by skins/catalog.json (all skins)
  const SKIN_LABELS = {};                             // id → friendly label, filled from the catalog
  const STYLES = ['cinematic', 'editorial', 'split'];

  // ---------- launch-as-editor vouch ----------
  // A full-window "launch preview" carries the launcher's edit token + user id in the URL — Engage mints them
  // for the authenticated launcher (you). The embedded, read-only co-review iframe carries NEITHER → it stays
  // preview. Surface them as the identity vouch BEFORE the gate reads it, so an allow-listed launcher drops
  // straight into edit mode; the same token rides on every save and is re-checked server-side.
  (function vouchFromUrl() {
    try {
      if (window.LH_EDIT_IDENTITY) return;                       // a host already vouched (e.g. postMessage)
      const q = new URLSearchParams(window.location.search);
      const tok = q.get('edit_token'), uid = q.get('edit_user');
      if (tok && uid) window.LH_EDIT_IDENTITY = { userId: uid, token: tok };
    } catch (_e) {}
  })();

  // ---------- edit gate ----------
  // Identity-gated edit (§C, preview=edit): a host (Engage preview / hub) that has AUTHENTICATED the user
  // vouches them via window.LH_EDIT_IDENTITY = { userId, token }. Edit enables ONLY for an allow-listed id;
  // everyone else gets preview (read-only). UI-gating is UX only — the override-save endpoint MUST re-check
  // the token server-side (a viewer could replay the save call). Allow-list overridable via window.LH_EDIT_ALLOW;
  // default = Ferdinand's SDI id (interim, per his call). No vouch → fall through to the legacy ?admin+password.
  const EDIT_ALLOW = (window.LH_EDIT_ALLOW && window.LH_EDIT_ALLOW.length) ? window.LH_EDIT_ALLOW : ['cmqtse6w4000014tpsdb9u0i4'];
  function identityEditVerdict() {
    const id = window.LH_EDIT_IDENTITY;
    if (!id || !id.userId) return null;          // host did not vouch an identity → legacy gate decides
    return EDIT_ALLOW.indexOf(id.userId) >= 0;   // true = allowed editor; false = authenticated but not permitted
  }
  function editToken() { const id = window.LH_EDIT_IDENTITY; return (id && id.token) || null; }
  // ---------- password gate ----------
  async function deriveHash(password, saltB64, iterations) {
    const enc = new TextEncoder();
    const salt = Uint8Array.from(atob(saltB64), (c) => c.charCodeAt(0));
    const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
    const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt, iterations, hash: 'SHA-256' }, key, 256);
    return btoa(String.fromCharCode.apply(null, new Uint8Array(bits)));
  }
  async function gate() {
    const admin = (window.LHCourse.S.course.admin) || { enabled: true };
    if (admin.enabled === false) return false;
    const idVerdict = identityEditVerdict();      // host vouched an identity → it decides (no password prompt)
    if (idVerdict !== null) return idVerdict;
    if (window.LHCourse.isEditorConnected()) return true;
    if (!wantAdmin) return false;
    if (!admin.passwordHash) return true;
    const pw = window.prompt('Admin password:');
    if (pw == null) return false;
    try {
      const h = await deriveHash(pw, admin.salt, admin.iterations || 100000);
      if (h === admin.passwordHash) return true;
      window.alert('Incorrect password.'); return false;
    } catch (_e) { window.alert('Password check failed.'); return false; }
  }

  const PREFS_KEY = 'lh-admin-prefs';
  function loadPrefs() { try { return JSON.parse(localStorage.getItem(PREFS_KEY)) || {}; } catch (_e) { return {}; } }
  function savePrefs(p) { try { localStorage.setItem(PREFS_KEY, JSON.stringify(p)); } catch (_e) {} }
  function lsAvailable() { try { localStorage.setItem('__lh_t', '1'); localStorage.removeItem('__lh_t'); return true; } catch (_e) { return false; } }

  function getPath(o, p) { return p.split('.').reduce((a, k) => (a == null ? a : a[k]), o); }
  function setPath(o, p, v) {
    const ks = p.split('.'); let cur = o;
    for (let i = 0; i < ks.length - 1; i++) { if (typeof cur[ks[i]] !== 'object' || cur[ks[i]] == null) cur[ks[i]] = {}; cur = cur[ks[i]]; }
    cur[ks[ks.length - 1]] = v;
  }

  // Text-box placement presets — each seeds an adaptive anchor + max line-length (in ch).
  // The user can nudge from any preset; width is rendered as min(Nch,100%) so mobile self-adapts.
  const PLACEMENTS = {
    'bottom-left':   { v: 'bottom', h: 'left',   width: 56 },
    'bottom-center': { v: 'bottom', h: 'center', width: 60 },
    'centered':      { v: 'center', h: 'center', width: 62 },
    'center-left':   { v: 'center', h: 'left',   width: 54 },
    'center-right':  { v: 'center', h: 'right',  width: 50 },
    'top-left':      { v: 'top',    h: 'left',   width: 52 }
  };
  function previewCardWidth(w) { const c = document.querySelector('#lh-app .lh-card'); if (c) c.style.width = `min(${Number(w)}ch, 100%)`; }
  function previewFigureSize(v) { const p = document.querySelector('#lh-app .lh-figure-panel'); if (p) p.style.maxWidth = `min(${Number(v)}vw, 820px)`; }
  // Live (drag) previews for the panel sliders — set the same --lh-panel-* override the renderer
  // commits to. Page-level lands on #lh-app (ancestor of card + sections + rich hero); course on <body>.
  function pagePanelEl() { return document.getElementById('lh-app'); }
  function surfaceCss(op) { return `color-mix(in oklab, var(--lh-card-base, var(--htim-primary)) ${Math.max(0, Math.min(100, Number(op)))}%, transparent)`; }
  function blurCss(bl) { return Number(bl) > 0 ? `blur(${Number(bl)}px)` : 'none'; }
  function previewPanelOpacity(op) { const e = pagePanelEl(); if (e) e.style.setProperty('--lh-panel-surface', surfaceCss(op)); }
  function previewPanelBlur(bl) { const e = pagePanelEl(); if (e) e.style.setProperty('--lh-panel-blur', blurCss(bl)); }
  function previewCoursePanelOpacity(op) { document.body.style.setProperty('--lh-panel-surface', surfaceCss(op)); }
  function previewCoursePanelBlur(bl) { document.body.style.setProperty('--lh-panel-blur', blurCss(bl)); }


  const PAGE_FIELDS = [
    { group: 'Text content', path: 'content.eyebrow', label: 'Eyebrow', type: 'text' },
    { group: 'Text content', path: 'content.headline', label: 'Headline', type: 'text' },
    { group: 'Text content', path: 'content.body', label: 'Body', type: 'textarea' },
    { group: 'Text content', path: 'content.cta', label: 'CTA label', type: 'text' },
    { group: 'Image layout', path: '', label: 'Layout', type: 'layout-mode' },
    { group: 'Text box', path: 'settings.placement', label: 'Placement preset', type: 'placement-preset' },
    { group: 'Text box', path: 'settings.placement', label: 'Nudge position', type: 'placement-grid' },
    { group: 'Text box', path: 'settings.placement.width', label: 'Text width (line length, ch)', type: 'slider', min: 24, max: 90, step: 1, default: 56, live: previewCardWidth, liveCommit: true },
    { group: 'Text box', path: 'settings.panel.opacity', label: 'Panel opacity (%) — lower lets the photo show through', type: 'slider', min: 0, max: 100, step: 1, default: 90, live: previewPanelOpacity, liveCommit: true, panel: true, skinOpacity: true },
    { group: 'Text box', path: 'settings.panel.blur', label: 'Panel blur (px) — frosts the photo behind the text', type: 'slider', min: 0, max: 100, step: 1, default: 0, live: previewPanelBlur, liveCommit: true, panel: true },
    { group: 'Text box', path: 'settings.panel', label: '', type: 'panel-reset' },
    { group: 'Text box', path: 'style', label: 'Text box', type: 'select', options: STYLES,
      optionLabels: { cinematic: 'Panel (boxed)', editorial: 'None (on photo)', split: 'Split layout' } },
    { group: 'Text box', path: 'settings.fullBleed', label: 'Full-bleed image — photo fills the page; panels float over it', type: 'checkbox' },
    { group: 'Text box', path: 'settings.figureCrop', label: 'Panel image: crop to fill (default shows the whole image)', type: 'checkbox' },
    { group: 'Text box', path: 'settings.sectionsBand', label: 'Section boxes: spread full-width across the bottom (instead of stacked beside the text)', type: 'checkbox' },
    { group: 'Text box', path: 'settings.figureSize', label: 'Panel image size (% of window width)', type: 'slider', min: 28, max: 78, step: 1, default: 52, live: previewFigureSize },
    { group: 'Hero image', path: 'images.hero.background.src', label: 'Hero image src', type: 'text' },
    { group: 'Hero image', path: 'images.hero.background.alt', label: 'Hero alt text', type: 'text' },
    { group: 'Hero image', path: 'images.hero.background.zoom', label: 'Zoom (framing scale)', type: 'slider', min: 1, max: 4, step: 0.01, live: (v) => window.LHCourse.previewHeroZoom && window.LHCourse.previewHeroZoom(v) },
    { group: 'Hero image', path: 'images.hero.background', label: 'Focal point — click the image', type: 'focal' },
    { group: 'Hero image', path: 'settings.heroTint', label: 'Image scrim — tint over the photo (0 = none · 100 = full brand scrim)', type: 'slider', min: 0, max: 100, step: 1, default: 100, liveCommit: true, tint: true, live: (v) => { const a = document.getElementById('lh-app'); if (a) { a.style.setProperty('--lh-tint', String(v)); a.style.setProperty('--lh-figure-tint', String(v)); } } },
    { group: 'Hero image', path: 'settings.heroVideoTint', label: 'Video scrim — tint over the hero VIDEO (lower = more vibrant)', type: 'slider', min: 0, max: 100, step: 1, default: 100, liveCommit: true, tint: true, live: (v) => { const a = document.getElementById('lh-app'); if (a) a.style.setProperty('--lh-vid-tint', String(v)); } }
  ];
  const COURSE_FIELDS = [
    { group: 'Theme & skin', path: 'theme', label: 'Theme', type: 'select', options: THEMES },
    { group: 'Theme & skin', path: 'skin.skinId', label: 'Skin', type: 'select', options: SKINS, optionLabels: SKIN_LABELS },
    { group: 'Theme & skin', path: 'defaultStyle', label: 'Text box', type: 'course-textbox', options: STYLES,
      optionLabels: { cinematic: 'Panel (boxed)', editorial: 'None (on photo)', split: 'Split layout' } },
    { group: 'Panel default', path: 'panel.opacity', label: 'Panel opacity (%) — course-wide default', type: 'slider', min: 0, max: 100, step: 1, default: 90, live: previewCoursePanelOpacity, liveCommit: true, panel: true, course: true, skinOpacity: true },
    { group: 'Panel default', path: 'panel.blur', label: 'Panel blur (px) — course-wide default', type: 'slider', min: 0, max: 100, step: 1, default: 0, live: previewCoursePanelBlur, liveCommit: true, panel: true, course: true },
    { group: 'Panel default', path: 'panel', label: '', type: 'panel-reset', course: true }
  ];

  function buildPanel() {
    const C = window.LHCourse;
    const prefs = loadPrefs();
    const LS_OK = lsAvailable();
    // Per-LOCATION key: the directory of this course.html in the URL (always known, no user input).
    // Keying drafts + the folder handle by this keeps separate course copies fully independent.
    const courseLoc = (() => { try { return decodeURIComponent(location.pathname).replace(/\/[^/]*$/, '') || '/'; } catch (_e) { return '/'; } })();
    const courseLeaf = courseLoc.split('/').filter(Boolean).pop() || '';
    // Scope drafts + the folder handle to the COURSE, not just the location. In the hub every course
    // shares one course.html (?course=…), so location alone collided — a draft saved editing one
    // course popped the "saved edits" dialog on a DIFFERENT course. A downloaded package has no
    // ?course= but lives at its own location, so courseLoc still disambiguates there.
    const courseParam = (() => { try { return new URLSearchParams(location.search).get('course') || ''; } catch (_e) { return ''; } })();
    const courseScope = courseLoc + (courseParam ? ':' + courseParam : '');
    const DRAFT_KEY = 'lh-admin-draft:' + courseScope;

    const panel = document.createElement('div'); panel.id = 'lh-admin';
    panel.innerHTML = ''
      + '<div class="lh-admin-head" id="lh-admin-head"><strong>Admin</strong>'
      // Home → Course Library, only when served (a downloaded file:// package has no server to go "home" to)
      + (location.protocol !== 'file:' ? '<a class="lh-admin-home" href="/" title="Home">🏛️</a>' : '')
      + '<select id="lh-admin-fs" title="Text size">'
      + '<option value="0.8rem">Small</option><option value="1rem">Normal</option><option value="1.2rem">Large</option><option value="1.4rem">XL</option>'
      + '</select>'
      + '<button id="lh-admin-dock" type="button" title="Dock as right-side column / float as window">⇥ Dock</button>'
      + '<span class="lh-admin-warn">deterrent only — not real security</span></div>'
      + '<details class="lh-admin-tool" id="lh-admin-tool-editor" open><summary>JSON editor</summary>'
      + '<div class="lh-admin-tabs">'
      + '<button type="button" class="lh-admin-tab active" data-tab="page" title="Edit the page you are currently viewing">Edit Page</button>'
      + '<button type="button" class="lh-admin-tab" data-tab="course" title="Edit course-wide settings (theme, skin)">Edit Course</button>'
      + '<span class="lh-admin-viewtoggle"><button type="button" class="lh-admin-view active" data-view="raw" title="Edit the JSON directly">Raw</button>'
      + '<button type="button" class="lh-admin-view" data-view="form" title="Edit with friendly fields (recommended)">Form</button></span>'
      + '</div>'
      + '<div class="lh-admin-pagerow" id="lh-admin-pagerow">Editing: <b id="lh-admin-curpage"></b> <span class="lh-admin-dim">(follows course navigation)</span></div>'
      + '<div class="lh-admin-status" id="lh-admin-status"></div>'
      + '<textarea id="lh-admin-json" spellcheck="false"></textarea>'
      + '<div class="lh-admin-form" id="lh-admin-form" hidden></div>'
      + '<div class="lh-admin-actions">'
      + '<button id="lh-admin-refresh" type="button" title="Reload this buffer from the running course (discards unapplied typing)">↻ From state</button>'
      + '<button id="lh-admin-validate" type="button" title="Check the buffer without changing anything">Validate</button>'
      + '<button id="lh-admin-download" type="button" title="Download files to put back into the course package">⬇ Download…</button>'
      + (canEditToDisk() && window.LH_CONTENT
          ? '<button id="lh-admin-save" type="button" title="Save your edits to the course files on disk">💾 Save</button>'
          : '')
      // Live/hub serving (no baked LH_CONTENT): write straight to the course JSON files via the content
      // API — no refresh→draft-dialog→overwrite dance. Hidden until we confirm the content server is reachable.
      + (!window.LH_CONTENT
          ? '<button id="lh-admin-savehub" type="button" hidden title="Edits auto-save to the course files on the hub; this saves immediately instead of waiting">💾 Save now</button>'
          : '')
      + '<button id="lh-admin-draft" type="button" title="Discard the local draft and restore the published course">🗑 Draft</button>'
      + '<button id="lh-admin-resetdefault" type="button" title="Reset ALL presentation (theme, skin, text-box style, panel, full-bleed, placement) to defaults across the whole course. Content is kept.">⤺ Defaults</button>'
      + '</div>'
      + '</details>'
      + '<details class="lh-admin-tool" id="lh-admin-tool-more"><summary>Help, navigation &amp; images</summary>'
      + '<details class="lh-admin-tool" id="lh-admin-tool-help"><summary><span class="lh-admin-qicon">?</span> Help & instructions</summary>'
      + '<div class="lh-admin-help" id="lh-admin-helpbox">'
      + '<b>How this works.</b> Edits apply to the RUNNING course when you leave a field (dropdowns apply instantly) — invalid JSON is simply not applied until it parses, so nothing breaks. '
      + 'Applied edits are saved as a <b>local draft</b> in this browser automatically, so you can come back later and resume. '
      + 'To make edits permanent in the course package: <b>⬇ Download</b> → pick <i>changed files</i> → replace the matching files in the package '
      + '(pages → <code>&lt;page-id&gt;.json</code>, course settings → <code>course.json</code>), then re-zip/re-upload in your LMS. '
      + '<b>Edit Page</b> always targets the page you are currently viewing — navigate the course to switch pages; unapplied typing is kept per page (● = unapplied edits). '
      + '<b>🗑 Draft</b> discards the local draft and restores the published course.'
      + '</div>'
      + '</details>'
      + '<details class="lh-admin-tool" id="lh-admin-tool-nav"><summary title="Jump to any page — works even when the course has no menu; admin jumps bypass locks">Navigate</summary>'
      + '<div class="lh-admin-navlist" id="lh-admin-navlist"></div>'
      + '</details>'
      + '<details class="lh-admin-tool" id="lh-admin-tool-images"><summary title="Replace the logo and this page\'s hero image by uploading a file">Images</summary>'
      + '<div class="lh-admin-imagelist" id="lh-admin-imagelist"></div>'
      + '</details>'
      + '</details>'

    document.body.appendChild(panel);

    // Navigate list (admin menu for menu-less courses; bypasses gating)
    function renderNavList() {
      const host = panel.querySelector('#lh-admin-navlist');
      if (!host || !C.getPages) return;
      host.innerHTML = '';
      let lastChapter = null;
      C.getPages().forEach((p) => {
        if (p.chapter !== lastChapter) {
          lastChapter = p.chapter;
          const h = document.createElement('div'); h.className = 'lh-admin-dim'; h.textContent = p.chapter; host.appendChild(h);
        }
        const bt = document.createElement('button'); bt.type = 'button';
        bt.textContent = (p.current ? '▸ ' : '') + p.title + (p.reachable ? '' : ' 🔒');
        bt.title = p.reachable ? `Go to ${p.id}` : `Locked for learners — admin jump unlocks ${p.id}`;
        bt.onclick = () => C.gotoPage(p.id, { force: true });
        host.appendChild(bt);
      });
    }
    C.subscribeRendererEvents((ev) => { if (ev === 'RENDERED') renderNavList(); });
    renderNavList();

    // ---------- Images: upload to replace the logo + this page's hero (stored as data URIs) ----------
    // Read file → downscale through a canvas (keeps the bundle lean) → data URI → apply live. Logo
    // re-encodes as PNG (keeps transparency); the hero as JPEG (photo, smaller).
    function fileToDataUri(file, maxDim, mime, quality) {
      return new Promise((resolve, reject) => {
        const fr = new FileReader();
        fr.onerror = () => reject(new Error('could not read the file'));
        fr.onload = () => {
          const img = new Image();
          img.onerror = () => reject(new Error('that file is not an image'));
          img.onload = () => {
            let w = img.naturalWidth || img.width, h = img.naturalHeight || img.height;
            const scale = Math.min(1, maxDim / Math.max(w, h || 1));
            w = Math.max(1, Math.round(w * scale)); h = Math.max(1, Math.round(h * scale));
            try {
              const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
              cv.getContext('2d').drawImage(img, 0, 0, w, h);
              resolve(cv.toDataURL(mime, quality));
            } catch (_e) { resolve(fr.result); } // fall back to the original data URI
          };
          img.src = fr.result;
        };
        fr.readAsDataURL(file);
      });
    }
    function curPageId() { return (C.S.order[C.S.index] || {}).id; }
    async function onPickImage(kind, file) {
      if (!file) return;
      try {
        const uri = kind === 'logo' ? await fileToDataUri(file, 512, 'image/png', 0.92)
                                     : await fileToDataUri(file, 1920, 'image/jpeg', 0.82);
        if (kind === 'logo') C.applyPatch({ logo: uri });
        // Clear generated.artDirection — those derivatives point at the OLD image; without this the
        // runtime would keep picking a stale crop instead of the uploaded one.
        else C.applyPatch({ pages: { [curPageId()]: { images: { hero: { background: { src: uri, generated: null } } } } } });
        renderImages();
        setStatus('Image updated ✓ (live) — Save or Download to keep it.', true);
      } catch (e) { setStatus('Could not use that image: ' + ((e && e.message) || e), false); }
    }
    function setImageAlt(kind, val) {
      if (kind === 'logo') C.applyPatch({ logoAlt: val });
      else C.applyPatch({ pages: { [curPageId()]: { images: { hero: { background: { alt: val } } } } } });
    }
    function imageSlot(kind, label, src, alt) {
      const row = document.createElement('div'); row.className = 'lh-admin-imgslot';
      const thumb = document.createElement('div'); thumb.className = 'lh-admin-imgthumb';
      if (src) { const im = document.createElement('img'); im.src = src; thumb.appendChild(im); }
      else { thumb.textContent = 'none'; thumb.className += ' lh-admin-dim'; }
      const meta = document.createElement('div'); meta.className = 'lh-admin-imgmeta';
      const lbl = document.createElement('div'); lbl.className = 'lh-admin-imglabel'; lbl.textContent = label;
      const rep = document.createElement('label'); rep.className = 'lh-admin-imgreplace'; rep.textContent = '⬆ Replace…';
      const file = document.createElement('input'); file.type = 'file'; file.accept = 'image/*';
      file.addEventListener('change', () => { onPickImage(kind, file.files && file.files[0]); file.value = ''; });
      rep.appendChild(file);
      const altIn = document.createElement('input'); altIn.type = 'text'; altIn.className = 'lh-admin-imgalt'; altIn.placeholder = 'Alt text (accessibility)'; altIn.value = alt || '';
      altIn.addEventListener('change', () => setImageAlt(kind, altIn.value));
      meta.appendChild(lbl); meta.appendChild(rep); meta.appendChild(altIn);
      row.appendChild(thumb); row.appendChild(meta);
      return row;
    }
    // Resolve a hero src for the thumbnail the same way the runtime does (data/URLs pass through;
    // a bare baked filename lives under content/<pageId>/). Avoids a 404 on the raw relative path.
    function resolveImg(src, pageId) {
      if (!src) return '';
      if (/^(data:|https?:|blob:|\/)/i.test(src)) return src;
      if (window.LH_CONTENT_BASE && pageId) { try { return new URL(window.LH_CONTENT_BASE + '/' + encodeURIComponent(pageId) + '/' + src, document.baseURI).href; } catch (_e) {} }
      if (pageId) return '/course-content/' + encodeURIComponent(C.ACTIVE.courseId || 'lighthouse-moments') + '/pages/' + encodeURIComponent(pageId) + '/' + src; // dev/hub course
      return src;
    }
    function renderImages() {
      const host = panel.querySelector('#lh-admin-imagelist');
      if (!host) return;
      host.innerHTML = '';
      const pid = curPageId();
      const page = C.ACTIVE.pages[pid] || {};
      const hb = (page.images && page.images.hero && page.images.hero.background) || {};
      host.appendChild(imageSlot('logo', 'Course logo', C.ACTIVE.logo, C.ACTIVE.logoAlt));
      host.appendChild(imageSlot('hero', 'Hero image — ' + (pid || 'this page'), resolveImg(hb.src, pid), hb.alt));
    }
    C.subscribeRendererEvents((ev) => { if (ev === 'RENDERED') renderImages(); });
    renderImages();

    // collapsible tool sections — open/closed persisted
    const toolPrefs = Object.assign({ editor: true, help: false, nav: false, images: false }, prefs.tools || {});
    ['editor', 'help', 'nav', 'images'].forEach((k) => {
      const d = panel.querySelector('#lh-admin-tool-' + k);
      d.open = !!toolPrefs[k];
      d.addEventListener('toggle', () => {
        const p = loadPrefs(); p.tools = Object.assign({ editor: true, help: false }, p.tools || {});
        p.tools[k] = d.open; savePrefs(p);
      });
    });

    const ta = panel.querySelector('#lh-admin-json');
    const formEl = panel.querySelector('#lh-admin-form');
    const status = panel.querySelector('#lh-admin-status');
    const curPageEl = panel.querySelector('#lh-admin-curpage');
    const setStatus = (t, ok) => { status.textContent = t; status.className = 'lh-admin-status' + (ok === true ? ' ok' : ok === false ? ' err' : ''); };

    // ---------- buffers: per-page map (Edit Page follows navigation) + one course buffer ----------
    let curId = C.getSnapshot().pageId;
    const pageBufs = {};            // pageId -> raw text (only when user typed)
    let courseBuf = null;
    let active = (prefs.activeTab === 'course') ? 'course' : 'page';
    const views = Object.assign({ page: 'raw', course: 'raw' }, prefs.views || {});
    function persistView() { const p = loadPrefs(); p.activeTab = active; p.views = { page: views.page, course: views.course }; savePrefs(p); }

    function courseSourceObj() {
      const exp = C.exportNormalized();
      const o = { schemaVersion: exp.schemaVersion, courseId: exp.courseId, theme: exp.theme, skin: exp.skin, defaultStyle: exp.defaultStyle };
      if (exp.panel) o.panel = exp.panel;   // course-wide panel default rides along in raw view + offline export
      if (exp.logo) { o.logo = exp.logo; o.logoAlt = exp.logoAlt || ''; }
      return o;
    }
    function sourceObj(tab) { return tab === 'page' ? (C.ACTIVE.pages[curId] || {}) : courseSourceObj(); }
    function sourceText(tab) { return JSON.stringify(sourceObj(tab), null, 2); }
    function getBuf(tab) { return tab === 'page' ? (pageBufs[curId] != null ? pageBufs[curId] : sourceText('page')) : (courseBuf != null ? courseBuf : sourceText('course')); }
    function setBuf(tab, v) { if (tab === 'page') pageBufs[curId] = v; else courseBuf = v; }
    function clearBuf(tab) { if (tab === 'page') delete pageBufs[curId]; else courseBuf = null; }
    function canon(text) { try { return JSON.stringify(JSON.parse(text)); } catch (_e) { return null; } }
    function bufferDirty(tab) {
      if (tab === 'course') return courseBuf != null && canon(courseBuf) !== JSON.stringify(courseSourceObj());
      return Object.keys(pageBufs).some((id) => canon(pageBufs[id]) !== JSON.stringify(C.ACTIVE.pages[id] || {}));
    }

    function refreshTabDots() {
      panel.querySelectorAll('.lh-admin-tab').forEach((b) => {
        b.classList.toggle('active', b.dataset.tab === active);
        b.classList.toggle('dirty', bufferDirty(b.dataset.tab));
      });
      panel.querySelectorAll('.lh-admin-view').forEach((b) => b.classList.toggle('active', b.dataset.view === views[active]));
      const m = C.S.order[C.S.index] || {};
      curPageEl.textContent = `${m._chapterTitle || ''} · ${m.title || curId}`;
    }

    function buildForm() {
      let obj;
      try { obj = JSON.parse(getBuf(active)); } catch (_e) { return false; }
      const fields = active === 'page' ? PAGE_FIELDS : COURSE_FIELDS;
      formEl.innerHTML = '';
      // expand/collapse-all controls
      const ctl = document.createElement('div'); ctl.className = 'lh-admin-fctl';
      const mkBtn = (txt, open) => { const bt = document.createElement('button'); bt.type = 'button'; bt.textContent = txt;
        bt.onclick = () => { formEl.querySelectorAll('details.lh-admin-fgroup').forEach((d) => { d.open = open; });
          const p = loadPrefs(); p.formGroups = p.formGroups || {};
          formEl.querySelectorAll('details.lh-admin-fgroup').forEach((d) => { p.formGroups[d.dataset.g] = open; });
          savePrefs(p); };
        return bt; };
      ctl.appendChild(mkBtn('⊞ Expand all', true)); ctl.appendChild(mkBtn('⊟ Collapse all', false));
      formEl.appendChild(ctl);
      // grouped sections (open state persisted per group)
      const fgPrefs = (loadPrefs().formGroups) || {};
      const groups = {};
      const groupFor = (name) => {
        if (groups[name]) return groups[name];
        const d = document.createElement('details'); d.className = 'lh-admin-fgroup'; d.dataset.g = name;
        d.open = fgPrefs[name] !== undefined ? !!fgPrefs[name] : true;
        const sum = document.createElement('summary'); sum.textContent = name; d.appendChild(sum);
        d.addEventListener('toggle', () => { const p = loadPrefs(); p.formGroups = p.formGroups || {}; p.formGroups[name] = d.open; savePrefs(p); });
        formEl.appendChild(d); groups[name] = d; return d;
      };
      fields.forEach((f) => {
        const host = groupFor(f.group || 'Fields');
        if (f.type === 'focal') { buildFocalPicker(host, obj, f); return; }
        if (f.type === 'placement-preset') { buildPlacementPreset(host, obj, f); return; }
        if (f.type === 'placement-grid') { buildPlacementGrid(host, obj, f); return; }
        if (f.type === 'layout-mode') { buildLayoutMode(host, obj, f); return; }
        if (f.type === 'course-textbox') { buildCourseTextbox(host, f); return; }
        if (f.type === 'panel-reset') { buildPanelReset(host, obj, f); return; }
        const row = document.createElement('label'); row.className = 'lh-admin-frow';
        const cur = getPath(obj, f.path);
        let input;
        if (f.type === 'select') {
          input = document.createElement('select');
          f.options.forEach((o) => { const op = document.createElement('option'); op.value = o; op.textContent = (f.optionLabels && f.optionLabels[o]) || o; input.appendChild(op); });
          input.value = (cur != null ? String(cur) : f.options[0]);
        } else if (f.type === 'textarea') {
          input = document.createElement('textarea'); input.rows = 4; input.value = cur != null ? cur : '';
        } else if (f.type === 'slider') {
          const fmt = (v) => (f.step < 1 ? Number(v).toFixed(2) : String(Number(v)));
          const wrap = document.createElement('div'); wrap.className = 'lh-admin-sliderrow';
          input = document.createElement('input'); input.type = 'range';
          input.min = f.min; input.max = f.max; input.step = f.step;
          let initVal = (cur != null ? Number(cur) : (f.default != null ? f.default : f.min));
          if (f.skinOpacity && cur == null) {   // unset → show the active skin's own opacity, not a hardcoded default
            const el = document.querySelector('#lh-app .lh-card') || document.getElementById('lh-app');
            const v = el ? parseFloat(getComputedStyle(el).getPropertyValue('--lh-card-opacity')) : NaN;
            if (Number.isFinite(v)) initVal = v;
          }
          input.value = initVal;
          const read = document.createElement('output'); read.textContent = fmt(input.value);
          // "(inherited)" marker for panel sliders — the displayed number is a default until the
          // author touches it; show which level actually governs while this one is unset.
          let inheritEl = null;
          const updateInherit = () => {
            if (!inheritEl) return;
            if (getPath(obj, f.path) != null) { inheritEl.textContent = ''; inheritEl.hidden = true; return; }
            const cp = C.ACTIVE && C.ACTIVE.panel, key = f.path.split('.').pop();
            const from = (!f.course && cp && cp[key] != null) ? 'course default' : 'skin';
            inheritEl.textContent = `(inherited from ${from})`; inheritEl.hidden = false;
          };
          if (f.panel) { inheritEl = document.createElement('span'); inheritEl.className = 'lh-admin-inherit'; updateInherit(); }
          let lastPrev = 0;
          input.addEventListener('input', () => {
            read.textContent = fmt(input.value);
            setPath(obj, f.path, Number(input.value));
            setBuf(active, JSON.stringify(obj, null, 2));
            refreshTabDots();
            updateInherit();
            // continuous live preview while dragging (throttled ~60ms; no state mutation)
            const now = Date.now();
            if (f.live && now - lastPrev > 60) { lastPrev = now; f.live(Number(input.value)); }
          });
          input.addEventListener('change', () => {   // commit on release
            if (!f.liveCommit) { autoApply(); return; }
            if (f.tint) commitTintEdit(obj);
            else if (f.panel) { f.course ? commitCoursePanelEdit(obj) : commitPanelEdit(obj); }
            else commitPlacementEdit(obj);
          });
          wrap.appendChild(input); wrap.appendChild(read);
          const span0 = document.createElement('span'); span0.textContent = f.label;
          row.appendChild(span0); row.appendChild(wrap);
          host.appendChild(row);
          if (inheritEl) host.appendChild(inheritEl);   // own row → never resizes the slider
          return;
        } else if (f.type === 'checkbox') {
          input = document.createElement('input'); input.type = 'checkbox';
          input.checked = !!getPath(obj, f.path);
          input.addEventListener('change', () => {
            setPath(obj, f.path, input.checked ? true : undefined);   // undefined → dropped from JSON when off
            setBuf(active, JSON.stringify(obj, null, 2));
            refreshTabDots();
            autoApply();   // structural change (backdrop layer) → re-render applies/removes the mode
          });
          const span0 = document.createElement('span'); span0.textContent = f.label;
          row.classList.add('lh-admin-check'); row.appendChild(span0); row.appendChild(input);
          host.appendChild(row);
          return;
        } else {
          input = document.createElement('input'); input.type = f.type; input.value = cur != null ? cur : '';
        }
        const sync = () => {
          let v = input.value;
          if (f.type === 'number') { v = Number(v); if (!Number.isFinite(v)) return; }
          setPath(obj, f.path, v);
          setBuf(active, JSON.stringify(obj, null, 2));
          refreshTabDots();
        };
        input.addEventListener('input', sync);
        if (f.type === 'select') input.addEventListener('input', autoApply); // a dropdown pick IS a completed edit
        else input.addEventListener('change', () => { if (bufferDirty(active)) autoApply(); }); // change = only fires when the value actually changed

        const span = document.createElement('span'); span.textContent = f.label;
        row.appendChild(span); row.appendChild(input);
        host.appendChild(row);
        // Skin row gets a "Compare all skins" launcher — the popup renders the current page in every
        // skin (live iframes) and applies on click. Skins are the single source of truth for look.
        if (f.path === 'skin.skinId' && window.LHSkinGallery) {
          const cmp = document.createElement('button');
          cmp.type = 'button'; cmp.className = 'lh-admin-compareskins';
          cmp.textContent = '🎨 Compare all skins…';
          cmp.title = 'Preview the current page in every skin side by side, then click to apply';
          cmp.addEventListener('click', () => window.LHSkinGallery.open());
          host.appendChild(cmp);
        }
      });
      return true;
    }

    function resolveImageUrl(src) {
      if (!src) return '';
      if (/^(https?:|data:|\/)/.test(src)) return src;
      return `/course-content/${encodeURIComponent(C.ACTIVE.courseId || 'lighthouse-moments')}/pages/${encodeURIComponent(curId)}/${src}`;
    }
    function buildFocalPicker(host, obj, f) {
      const row = document.createElement('div'); row.className = 'lh-admin-frow';
      const span = document.createElement('span'); span.textContent = f.label; row.appendChild(span);
      const bg = getPath(obj, f.path) || {};
      const url = resolveImageUrl(bg.src);
      if (!url) {
        const note = document.createElement('div'); note.className = 'lh-admin-dim';
        note.textContent = 'No hero image on this page (placeholder background) — set a src first.';
        row.appendChild(note); host.appendChild(row); return;
      }
      const box = document.createElement('div'); box.className = 'lh-admin-focal';
      const img = document.createElement('img'); img.src = url; img.alt = 'Click to set the focal point';
      const dot = document.createElement('div'); dot.className = 'lh-admin-focal-dot';
      const readout = document.createElement('div'); readout.className = 'lh-admin-dim';
      const place = (x, y) => { dot.style.left = x + '%'; dot.style.top = y + '%'; readout.textContent = `focal ${x}% / ${y}% — anchors the crop on every device`; };
      const fp = bg.focalPoint || { x: 50, y: 50 };
      place(fp.x != null ? fp.x : 50, fp.y != null ? fp.y : 50);
      box.addEventListener('click', (ev) => {
        const r = box.getBoundingClientRect();
        const x = Math.round(Math.max(0, Math.min(100, (ev.clientX - r.left) / r.width * 100)) * 10) / 10;
        const y = Math.round(Math.max(0, Math.min(100, (ev.clientY - r.top) / r.height * 100)) * 10) / 10;
        setPath(obj, f.path + '.focalPoint', { x, y });
        setPath(obj, f.path + '.backgroundPosition', `${x}% ${y}%`); // renderer prefers this string — keep in sync
        setBuf(active, JSON.stringify(obj, null, 2));
        place(x, y);
        refreshTabDots();
        autoApply();                                   // a click IS a completed edit
      });
      box.appendChild(img); box.appendChild(dot);
      row.appendChild(box); row.appendChild(readout);
      host.appendChild(row);
    }

    // Commit a placement edit WITHOUT a re-render (no flicker): update buffer + draft, and
    // restyle the live card via the lightweight seam method.
    function commitPlacementEdit(obj) {
      const pl = getPath(obj, 'settings.placement') || null;
      setBuf(active, JSON.stringify(obj, null, 2));
      refreshTabDots();
      if (window.LHCourse.commitPlacement) window.LHCourse.commitPlacement(pl);
      const drafted = draftWriteOk && saveDraft();
      setStatus('Live ✓ — text box updated.' + (drafted ? ' Draft saved.' : ''), true);
    }
    // Same no-re-render seam for panel opacity/blur (the two settings.panel sliders).
    function commitPanelEdit(obj) {
      const pn = getPath(obj, 'settings.panel') || null;
      setBuf(active, JSON.stringify(obj, null, 2));
      refreshTabDots();
      if (window.LHCourse.commitPanel) window.LHCourse.commitPanel(pn);
      const drafted = draftWriteOk && saveDraft();
      setStatus('Live ✓ — panel updated.' + (drafted ? ' Draft saved.' : ''), true);
    }
    // Hero tint sliders (still + video scrim) — no-re-render seam: apply via CSS vars, no page rebuild.
    function commitTintEdit(obj) {
      const st = getPath(obj, 'settings') || null;
      setBuf(active, JSON.stringify(obj, null, 2));
      refreshTabDots();
      if (window.LHCourse.commitHeroTint) window.LHCourse.commitHeroTint(st);
      const drafted = draftWriteOk && saveDraft();
      setStatus('Live ✓ — hero tint updated.' + (drafted ? ' Draft saved.' : ''), true);
    }
    // Course-wide panel default (the COURSE_FIELDS sliders) — writes course.panel, applies on <body>.
    function commitCoursePanelEdit(obj) {
      const pn = getPath(obj, 'panel') || null;
      setBuf(active, JSON.stringify(obj, null, 2));
      refreshTabDots();
      if (window.LHCourse.commitCoursePanel) window.LHCourse.commitCoursePanel(pn);
      const drafted = draftWriteOk && saveDraft();
      setStatus('Live ✓ — course panel default updated.' + (drafted ? ' Draft saved.' : ''), true);
    }
    // Reset-to-skin button — clears the override at this level so the level below (course → skin) governs.
    function buildPanelReset(host, obj, f) {
      const row = document.createElement('div'); row.className = 'lh-admin-frow';
      const btn = document.createElement('button'); btn.type = 'button'; btn.className = 'lh-admin-resetbtn';
      btn.textContent = f.course ? '⟲ Reset course panel to skin default' : '⟲ Reset panel to skin default';
      btn.title = 'Clear this opacity/blur override so the skin' + (f.course ? '' : ' (and any course default)') + ' governs again';
      btn.addEventListener('click', () => {
        setPath(obj, f.path, undefined);
        setBuf(active, JSON.stringify(obj, null, 2));
        refreshTabDots();
        if (f.course) { if (window.LHCourse.commitCoursePanel) window.LHCourse.commitCoursePanel(null); }
        else { if (window.LHCourse.commitPanel) window.LHCourse.commitPanel(null); }
        const drafted = draftWriteOk && saveDraft();
        buildForm();   // rebuild so the sliders snap back to the default display
        setStatus('Panel reset to skin default.' + (drafted ? ' Draft saved.' : ''), true);
      });
      row.appendChild(btn); host.appendChild(row);
    }
    // The dropdown is DERIVED from the actual position: a matching preset name, '(custom)' when
    // nudged off-preset, or '' (style default) when no placement set. No 'preset' field in state.
    function placementSelectValue(pl) {
      if (!pl || !pl.v) return '';
      const m = Object.keys(PLACEMENTS).find((k) => PLACEMENTS[k].v === pl.v && PLACEMENTS[k].h === pl.h);
      return m || '__custom';
    }
    function buildPlacementPreset(host, obj, f) {
      const row = document.createElement('label'); row.className = 'lh-admin-frow';
      const span = document.createElement('span'); span.textContent = f.label; row.appendChild(span);
      const sel = document.createElement('select'); sel.id = 'lh-pl-preset';
      const none = document.createElement('option'); none.value = ''; none.textContent = '— style default —'; sel.appendChild(none);
      Object.keys(PLACEMENTS).forEach((k) => { const o = document.createElement('option'); o.value = k; o.textContent = k; sel.appendChild(o); });
      const custom = document.createElement('option'); custom.value = '__custom'; custom.textContent = '(custom)'; custom.disabled = true; sel.appendChild(custom);
      sel.value = placementSelectValue(getPath(obj, 'settings.placement'));
      sel.addEventListener('input', () => {
        if (sel.value === '__custom') return;
        if (!sel.value) setPath(obj, 'settings.placement', undefined);
        else { const p = PLACEMENTS[sel.value]; setPath(obj, 'settings.placement', { v: p.v, h: p.h, width: p.width }); }
        commitPlacementEdit(obj);
        buildForm(); // refresh the admin form (grid + width) — does NOT re-render the course
      });
      row.appendChild(sel); host.appendChild(row);
    }
    // Image layout toggle: HERO (image in images.hero.background, focal/zoom tools) ⇄ FIGURE
    // (image in content.figure, with the nudge/figureSize/panel tools). Moves the one image src
    // between the two fields + sets a sensible placement, then re-renders. Saves the walk-through a
    // lot of hand-JSON. The detailed controls for each mode live in their own groups below.
    function buildLayoutMode(host, obj, f) {
      const row = document.createElement('label'); row.className = 'lh-admin-frow';
      const span = document.createElement('span'); span.textContent = f.label; row.appendChild(span);
      const sel = document.createElement('select');
      [['hero', 'Hero (full image · focal + zoom)'],
       ['figure-full', 'Full-screen (figure tools)'],
       ['figure-split', 'Split (image beside text)']].forEach(([v, t]) => {
        const o = document.createElement('option'); o.value = v; o.textContent = t; sel.appendChild(o);
      });
      const imgSrc = () => getPath(obj, 'images.hero.background.src') || getPath(obj, 'content.figure.src') || '';
      const imgAlt = () => getPath(obj, 'images.hero.background.alt') || (getPath(obj, 'content.figure') || {}).alt || '';
      const curMode = () => {
        if (getPath(obj, 'images.hero.background.src')) return 'hero';
        if (getPath(obj, 'content.figure.src')) {
          const pl = getPath(obj, 'settings.placement') || {};
          return ((pl.v === 'center' && pl.h === 'center') || getPath(obj, 'settings.fullBleed')) ? 'figure-full' : 'figure-split';
        }
        return 'hero';
      };
      sel.value = curMode();
      sel.addEventListener('input', () => {
        const src = imgSrc(), alt = imgAlt();
        obj.images = obj.images || {}; obj.content = obj.content || {};
        if (sel.value === 'hero') {
          obj.content.figure = null;
          obj.images.hero = { background: { src, alt } };
          setPath(obj, 'settings.fullBleed', undefined);
          setPath(obj, 'settings.placement', { v: 'bottom', h: 'left', width: 56 });
        } else {
          obj.images.hero = { background: {} };
          obj.content.figure = { src, alt };
          setPath(obj, 'settings.fullBleed', undefined);
          if (sel.value === 'figure-full') {
            setPath(obj, 'settings.placement', { v: 'center', h: 'center', width: 72 });
          } else { // figure-split
            setPath(obj, 'settings.placement', { v: 'center', h: 'left', width: 45 });
            if (getPath(obj, 'settings.figureSize') == null) setPath(obj, 'settings.figureSize', 52);
          }
        }
        setBuf(active, JSON.stringify(obj, null, 2));
        refreshTabDots();
        autoApply();   // structural (image field moved) → full re-render
        buildForm();   // refresh the sidebar so the relevant mode's controls show
      });
      row.appendChild(sel); host.appendChild(row);
    }
    function buildPlacementGrid(host, obj, f) {
      const row = document.createElement('div'); row.className = 'lh-admin-frow';
      const span = document.createElement('span'); span.textContent = f.label; row.appendChild(span);
      const grid = document.createElement('div'); grid.className = 'lh-admin-posgrid';
      const cur = getPath(obj, 'settings.placement') || {};
      ['top', 'center', 'bottom'].forEach((v) => ['left', 'center', 'right'].forEach((h) => {
        const b = document.createElement('button'); b.type = 'button'; b.dataset.v = v; b.dataset.h = h; b.title = `${v}-${h}`;
        if (cur.v === v && cur.h === h) b.classList.add('on');
        b.onclick = () => {
          const pl = Object.assign({}, getPath(obj, 'settings.placement') || {});
          pl.v = v; pl.h = h; if (pl.width == null) pl.width = 56; delete pl.preset;
          setPath(obj, 'settings.placement', pl);
          commitPlacementEdit(obj);
          grid.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x.dataset.v === v && x.dataset.h === h));
          const sel = document.getElementById('lh-pl-preset'); if (sel) sel.value = placementSelectValue(pl); // keep dropdown in sync
        };
        grid.appendChild(b);
      }));
      row.appendChild(grid); host.appendChild(row);
    }
    // ---------- course-level Text box: set the course default AND move every "follower" page
    // (one matching the old default) to the new treatment, confirming before touching any page
    // that carries a different (intentionally customized) text box. ----------
    function pageTitleMap() {
      const m = {}; try { (C.getPages() || []).forEach((p) => { m[p.id] = p.title; }); } catch (_e) {}
      return m;
    }
    function buildCourseTextbox(host, f) {
      const lbl = (s) => (f.optionLabels && f.optionLabels[s]) || s;
      const row = document.createElement('label'); row.className = 'lh-admin-frow';
      const span = document.createElement('span'); span.textContent = f.label;
      const sel = document.createElement('select');
      f.options.forEach((o) => { const op = document.createElement('option'); op.value = o; op.textContent = lbl(o); sel.appendChild(op); });
      sel.value = C.ACTIVE.defaultStyle || f.options[0];
      sel.addEventListener('input', () => applyCourseTextbox(sel.value, lbl, () => { sel.value = C.ACTIVE.defaultStyle; }));
      row.appendChild(span); row.appendChild(sel); host.appendChild(row);
    }
    function applyCourseTextbox(newStyle, lbl, revert) {
      const oldDefault = C.ACTIVE.defaultStyle;
      if (newStyle === oldDefault) return;
      const pages = C.ACTIVE.pages || {};
      const ids = Object.keys(pages);
      const followers = ids.filter((id) => (pages[id].style || oldDefault) === oldDefault);
      const customized = ids.filter((id) => (pages[id].style || oldDefault) !== oldDefault);
      const commit = (extra) => {
        const patchPages = {};
        followers.concat(extra || []).forEach((id) => { patchPages[id] = { style: newStyle }; });
        C.applyPatch({ defaultStyle: newStyle, pages: patchPages });
        clearBuf('course'); refreshTabDots(); saveDraft();
        const n = followers.length + ((extra && extra.length) || 0);
        setStatus(`Text box → ${lbl(newStyle)} on ${n} page${n === 1 ? '' : 's'}; course default set.`, true);
      };
      if (!customized.length) { commit([]); return; }
      showTextboxModal(customized, newStyle, lbl, pages, commit, revert);
    }
    function showTextboxModal(customized, newStyle, lbl, pages, commit, revert) {
      const titles = pageTitleMap();
      const m = document.createElement('div'); m.id = 'lh-admin-tbmodal'; m.className = 'lh-admin-modalwrap';
      const card = document.createElement('div'); card.className = 'lh-admin-dlcard';
      card.style.textAlign = 'left'; card.style.maxWidth = 'min(560px,94vw)';
      const h = document.createElement('h3');
      h.textContent = `${customized.length} page${customized.length === 1 ? '' : 's'} use a different text box`;
      const sub = document.createElement('div'); sub.className = 'lh-admin-dim'; sub.style.margin = '4px 0 10px';
      sub.textContent = `Also set these to “${lbl(newStyle)}”? Checked = change; uncheck to keep its current text box.`;
      const allRow = document.createElement('label'); allRow.style.display = 'block'; allRow.style.marginBottom = '8px';
      const allCb = document.createElement('input'); allCb.type = 'checkbox'; allCb.checked = true;
      const allTxt = document.createElement('b'); allTxt.textContent = ' Check / uncheck all';
      allRow.appendChild(allCb); allRow.appendChild(allTxt);
      const list = document.createElement('div'); list.style.maxHeight = '40vh'; list.style.overflow = 'auto';
      const cbs = [];
      customized.forEach((id) => {
        const lr = document.createElement('label'); lr.style.display = 'block'; lr.style.padding = '3px 0';
        const cb = document.createElement('input'); cb.type = 'checkbox'; cb.checked = true; cb.value = id; cbs.push(cb);
        const name = document.createElement('b'); name.textContent = ' ' + id;  // id is the unique key (titles can repeat)
        const t = titles[id];
        const cur = document.createElement('span'); cur.className = 'lh-admin-dim'; cur.textContent = `  ${t && t !== id ? '· ' + t + ' ' : ''}— ${lbl(pages[id].style || '')}`;
        lr.appendChild(cb); lr.appendChild(name); lr.appendChild(cur); list.appendChild(lr);
      });
      allCb.addEventListener('change', () => cbs.forEach((c) => { c.checked = allCb.checked; }));
      const actions = document.createElement('div'); actions.className = 'lh-admin-actions'; actions.style.marginTop = '12px';
      const apply = document.createElement('button'); apply.type = 'button'; apply.textContent = 'Apply';
      const cancel = document.createElement('button'); cancel.type = 'button'; cancel.textContent = 'Cancel';
      actions.appendChild(apply); actions.appendChild(cancel);
      card.appendChild(h); card.appendChild(sub); card.appendChild(allRow); card.appendChild(list); card.appendChild(actions);
      m.appendChild(card); document.body.appendChild(m);
      const close = () => m.remove();
      const doCancel = () => { close(); if (revert) revert(); };
      m.onclick = (e) => { if (e.target === m) doCancel(); };
      cancel.onclick = doCancel;
      apply.onclick = () => { const extra = cbs.filter((c) => c.checked).map((c) => c.value); close(); commit(extra); };
    }

    function show() {
      panel.querySelector('#lh-admin-pagerow').style.display = active === 'page' ? '' : 'none';
      if (views[active] === 'form' && !buildForm()) { views[active] = 'raw'; setStatus('Buffer is not valid JSON — fix it in Raw view first.', false); }
      const raw = views[active] === 'raw';
      ta.hidden = !raw; formEl.hidden = raw;
      if (raw) ta.value = getBuf(active);
      refreshTabDots();
    }

    // Edit Page follows course navigation
    C.subscribeRendererEvents((event) => {
      if (event !== 'RENDERED') return;
      const pid = C.getSnapshot().pageId;
      if (pid !== curId) { curId = pid; if (active === 'page') show(); else refreshTabDots(); }
    });

    panel.querySelectorAll('.lh-admin-tab').forEach((b) => b.addEventListener('click', () => {
      if (views[active] === 'raw') setBuf(active, ta.value);
      active = b.dataset.tab; persistView(); show();
    }));
    panel.querySelectorAll('.lh-admin-view').forEach((b) => b.addEventListener('click', () => {
      if (views[active] === 'raw') setBuf(active, ta.value);
      views[active] = b.dataset.view; persistView(); show();
    }));
    ta.addEventListener('input', () => { setBuf(active, ta.value); refreshTabDots(); });
    ta.addEventListener('change', () => { if (bufferDirty(active)) autoApply(); }); // change = fires only if actually modified

    // ---------- validate / apply (+ draft persistence) ----------
    function validateActive() {
      let obj;
      try { obj = JSON.parse(getBuf(active)); } catch (err) { return { ok: false, errors: ['parse: ' + String(err.message || err)] }; }
      const exp = C.exportNormalized();
      if (active === 'page') exp.pages[curId] = obj;
      else { exp.theme = obj.theme || exp.theme; exp.skin = obj.skin || exp.skin; if (obj.defaultStyle) exp.defaultStyle = obj.defaultStyle; }
      return Object.assign(C.validateNormalized(exp), { merged: exp });
    }
    function saveDraft() {
      let ok = false;
      if (LS_OK) { try { localStorage.setItem(DRAFT_KEY, JSON.stringify({ savedAt: new Date().toISOString(), state: C.exportNormalized() })); ok = true; } catch (_e) {} }
      scheduleAutoSave();   // on the hub, the same edit also flushes to the course files (debounced)
      return ok;
    }
    // ---- auto-save to disk (hub only) ----
    // The draft above is browser-only. On the hub (content server reachable) we ALSO persist applied
    // edits to the actual course JSON a beat after you stop — so there's no Save click and no
    // beforeunload nag in normal use. overwriteCourseFiles skips unchanged pages → only writes what moved.
    let autoSaveEnabled = false, autoSaveTimer = null, autoSaveFailed = false, autoSaving = false;
    function scheduleAutoSave() {
      if (!autoSaveEnabled) return;
      if (autoSaveTimer) clearTimeout(autoSaveTimer);
      autoSaveTimer = setTimeout(flushToDisk, 1200);
    }
    async function flushToDisk() {
      autoSaveTimer = null;
      if (!autoSaveEnabled || autoSaving || !C.getSnapshot().dirty) return;
      autoSaving = true;
      try {
        const report = await overwriteCourseFiles(C.exportNormalized());
        if (report.some((r) => r.includes('FAILED'))) { autoSaveFailed = true; setStatus('Auto-save partial: ' + report.join('; '), false); return; }
        if (C.markSaved) C.markSaved();                          // rebaseline → snapshot.dirty clears
        try { localStorage.removeItem(DRAFT_KEY); } catch (_e) {} // edits are on disk now → no pending draft
        autoSaveFailed = false; refreshTabDots();
        setStatus('All changes saved ✓', true);
      } catch (err) {
        autoSaveFailed = true; setStatus('Auto-save failed (kept as a local draft; retries on your next edit): ' + String(err.message || err), false);
      } finally { autoSaving = false; }
    }
    panel.querySelector('#lh-admin-refresh').onclick = () => { clearBuf(active); show(); setStatus('Buffer reloaded from the running course.'); };
    // The skin-gallery popup applies skins OUTSIDE this form. Propagate that into the cached Edit-Course
    // buffer (patch just the skin path, preserving any other in-progress course edits) so a later form
    // apply can't revert the skin to a stale buffer value. courseBuf===null already derives live, so skip.
    window.LHAdminSyncSkin = function (skinId) {
      if (courseBuf != null) {
        try {
          const obj = JSON.parse(courseBuf);
          obj.skin = Object.assign({}, obj.skin, { skinId });
          courseBuf = JSON.stringify(obj, null, 2);
        } catch (_e) { courseBuf = null; }   // unparseable in-progress edit → drop cache, re-derive live
      }
      if (active === 'course') show();
      refreshTabDots();
    };
    panel.querySelector('#lh-admin-validate').onclick = () => {
      const v = validateActive(); setStatus(v.ok ? 'Valid ✓' : 'Invalid: ' + v.errors.join('; '), v.ok);
    };
    let draftWriteOk = true; // false after declining to overwrite an unrestored draft
    function autoApply() {
      const v = validateActive();
      if (!v.ok) { setStatus('✎ editing — not applied yet: ' + v.errors[0], false); return; }
      if (pendingDraftAt) {
        if (window.confirm(`You have an UNRESTORED draft from ${pendingDraftAt}.\nContinuing will overwrite that draft with your new edits.\n\nOK = overwrite old draft\nCancel = keep it (your live edits continue but are NOT saved as draft)`)) {
          pendingDraftAt = null;
        } else { pendingDraftAt = null; draftWriteOk = false; }
      }
      const res = C.applyNormalized(v.merged);
      if (!res.ok) { setStatus('Not applied: ' + res.errors.join('; '), false); return; }
      refreshTabDots();
      const drafted = draftWriteOk && saveDraft();
      setStatus('Live ✓ — applied.' + (drafted ? ' Draft saved.' : (!draftWriteOk ? ' (old draft preserved — edits not drafted)' : (LS_OK ? '' : ' ⚠ no localStorage — download before leaving!'))), true);
    }

    // ---------- draft restore / discard ----------
    let pendingDraftAt = null;
    // write the draft/current state to the actual course files via the content API (dev/hub only)
    async function overwriteCourseFiles(state) {
      const base = C.S.baseline || {};
      const results = [];
      // OL-P2: page edits persist as a sparse OVERRIDE (diff vs the clean adapter base), NOT a base
      // overwrite. Only pages that changed this session are reconciled; reverting to base clears the
      // override. The base pages/<id>/page.json stays pristine so regeneration stays change-scoped.
      for (const id of Object.keys(state.pages)) {
        if (JSON.stringify(state.pages[id]) === JSON.stringify((base.pages || {})[id])) continue; // unchanged this session
        const ov = C.computeOverride && C.computeOverride(id);
        if (!ov) { results.push(`${id}: no clean base loaded — skipped`); continue; }
        const r = await fetch(`/api/course-content/${encodeURIComponent(state.courseId || 'htim')}/overrides/${encodeURIComponent(id)}`,
          { method: 'PUT', headers: { 'Content-Type': 'application/json', 'X-Editor-Token': editToken() || '' },
            body: JSON.stringify({ patch: ov.empty ? {} : ov.patch, baseHash: ov.baseHash, identity: ov.identity }) });
        results.push(`${id}: ${r.ok ? (ov.empty ? 'override cleared' : 'override saved') : 'FAILED ' + r.status}`);
      }
      if (state.theme !== base.theme || JSON.stringify(state.skin) !== JSON.stringify(base.skin) || state.defaultStyle !== base.defaultStyle || JSON.stringify(state.panel) !== JSON.stringify(base.panel)) {
        const r = await fetch(`/api/course-content/${encodeURIComponent(state.courseId || 'lighthouse-moments')}/course`,
          { method: 'PUT', headers: { 'Content-Type': 'application/json', 'X-Editor-Token': editToken() || '' }, body: JSON.stringify({ patch: { theme: state.theme, skin: state.skin, defaultStyle: state.defaultStyle, panel: state.panel || null } }) });
        results.push(`course.json: ${r.ok ? 'saved' : 'FAILED ' + r.status}`);
      }
      return results;
    }
    // "Overwrite course files" is only possible when the dev content-server is reachable
    // (overlay editor / hub context). In a shipped static course the probe fails fast and
    // the option is simply not offered.
    async function filesServerAvailable() {
      try {
        const ctl = new AbortController();
        const t = setTimeout(() => ctl.abort(), 1200);
        const r = await fetch(`/api/course-content/${encodeURIComponent(C.ACTIVE.courseId || 'htim')}/pages/${encodeURIComponent(curId)}`,
          { cache: 'no-store', signal: ctl.signal });
        clearTimeout(t);
        return r.ok;
      } catch (_e) { return false; }
    }
    async function draftDialog(when, draft) {
      const canWrite = await filesServerAvailable();
      const m = document.createElement('div'); m.id = 'lh-admin-draftmodal';
      m.className = 'lh-admin-modalwrap';
      m.innerHTML = '<div class="lh-admin-dlcard">'
        + `<h3>Saved edits found (${when})</h3>`
        + '<button id="lh-dr-resume" type="button" title="Load the draft into the running course and continue editing">▶ Resume editing draft</button>'
        + '<button id="lh-dr-keep" type="button" title="Run the published course; the draft stays saved and will NOT be overwritten by new edits">Keep draft, run published</button>'
        + (canWrite ? '<button id="lh-dr-overwrite" type="button" title="Write the draft into the actual course JSON files (dev server detected)">⬆ Overwrite course files with draft</button>' : '')
        + '<button id="lh-dr-delete" type="button" title="Delete the draft permanently and run the published course">🗑 Delete draft</button>'
        + '<button id="lh-dr-defaults" type="button" title="Discard the draft AND reset all presentation to defaults (content kept)">⤺ Reset to defaults</button>'
        + '</div>';
      const close = () => m.remove();
      m.querySelector('#lh-dr-resume').onclick = () => {
        close();
        const res = C.applyNormalized(draft.state);
        if (res.ok) { show(); setStatus('Draft restored ✓ (from ' + when + ').', true); }
        else setStatus('Draft could not be restored: ' + res.errors.join('; '), false);
      };
      m.querySelector('#lh-dr-keep').onclick = () => {
        close();
        pendingDraftAt = when;
        setStatus('Running published course — draft kept (new edits will NOT overwrite it).');
      };
      if (m.querySelector('#lh-dr-overwrite')) m.querySelector('#lh-dr-overwrite').onclick = async () => {
        close();
        const res = C.applyNormalized(draft.state);
        if (!res.ok) { setStatus('Draft invalid — not written: ' + res.errors.join('; '), false); return; }
        show();
        setStatus('Writing draft to course files…');
        try {
          const report = await overwriteCourseFiles(C.exportNormalized());
          const failed = report.some((r) => r.includes('FAILED'));
          if (!failed) {
            C.markSaved();
            try { localStorage.removeItem(DRAFT_KEY); } catch (_e) {}
            setStatus('Course files updated ✓ (' + report.join('; ') + ') — draft cleared.', true);
          } else setStatus('Partial save: ' + report.join('; '), false);
        } catch (err) { setStatus('Save failed (no dev server?): ' + String(err.message || err), false); }
      };
      m.querySelector('#lh-dr-delete').onclick = () => {
        close();
        try { localStorage.removeItem(DRAFT_KEY); } catch (_e) {}
        setStatus('Draft deleted — running published course.', true);
      };
      m.querySelector('#lh-dr-defaults').onclick = () => {
        if (!window.confirm('Reset to defaults? This discards the draft AND all styling customizations across the course.\n\nYour content (text, images, choices) is KEPT.')) return;
        close();
        try { localStorage.removeItem(DRAFT_KEY); } catch (_e) {}
        Object.keys(pageBufs).forEach((k) => delete pageBufs[k]); courseBuf = null;
        C.resetToDefaults(); show();
        setStatus('Reset to defaults — content kept, draft cleared.', true);
      };
      document.body.appendChild(m);
    }
    function maybeRestoreDraft() {
      if (!LS_OK) { setStatus('⚠ localStorage is disabled — edits cannot be saved as a draft. Download changes before leaving.', false); return; }
      let draft; try { draft = JSON.parse(localStorage.getItem(DRAFT_KEY)); } catch (_e) {}
      if (!draft || !draft.state) return;
      if (JSON.stringify(draft.state) === JSON.stringify(C.exportNormalized())) return;
      const when = (draft.savedAt || '').replace('T', ' ').slice(0, 16);
      draftDialog(when, draft);
    }
    panel.querySelector('#lh-admin-draft').onclick = () => {
      if (!window.confirm('Discard the local draft and restore the published course?')) return;
      if (LS_OK) try { localStorage.removeItem(DRAFT_KEY); } catch (_e) {}
      Object.keys(pageBufs).forEach((k) => delete pageBufs[k]); courseBuf = null;
      C.resetState(); show();
      setStatus('Draft discarded — published course restored.', true);
    };
    panel.querySelector('#lh-admin-resetdefault').onclick = () => {
      if (!window.confirm('Reset ALL presentation to defaults across the whole course?\n\n• theme, skin, text-box style, panel opacity/blur, full-bleed, text placement → defaults\n• panel falls back to the skin’s own default (beacon = 90%)\n\nYour CONTENT — text, images, choices, structure — is KEPT.\nThis discards your styling customizations.')) return;
      Object.keys(pageBufs).forEach((k) => delete pageBufs[k]); courseBuf = null;
      C.resetToDefaults(); show();
      const drafted = draftWriteOk && saveDraft();
      setStatus('Reset to defaults ✓ — content kept.' + (drafted ? ' Draft saved (Save/Export to make permanent).' : ''), true);
    };

    // ---------- downloads: current page / changed (zip) / all (zip) ----------
    function changedFiles() {
      const files = [];
      const base = C.S.baseline || {};
      const exp = C.exportNormalized();
      Object.keys(exp.pages).forEach((id) => {
        if (JSON.stringify(exp.pages[id]) !== JSON.stringify((base.pages || {})[id])) files.push({ name: `pages/${id}.json`, data: exp.pages[id] });
      });
      if (exp.theme !== base.theme || JSON.stringify(exp.skin) !== JSON.stringify(base.skin)) {
        files.push({ name: 'course.json', data: courseSourceObj() });
      }
      return files;
    }
    function allFiles() {
      const exp = C.exportNormalized();
      return [{ name: 'course.json', data: courseSourceObj() }]
        .concat(Object.keys(exp.pages).map((id) => ({ name: `pages/${id}.json`, data: exp.pages[id] })));
    }
    function saveBlob(blob, name) {
      const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; a.click(); URL.revokeObjectURL(a.href);
    }
    const ZIP_README = 'HTIM course content update\n==========================\n'
      + 'These files were exported from the course admin panel.\n\n'
      + 'To install: replace the files with the SAME names/paths inside the course package\n'
      + '(pages/<page-id>.json for page content, course.json for course-wide settings),\n'
      + 'then re-zip the package and re-upload it to your LMS.\n\n'
      + 'If the course shows a red validation message after your change, a file is invalid —\n'
      + 'restore the previous copy.\n';
    async function downloadZip(files, label) {
      if (!files.length) { setStatus('No ' + label + ' to download.', false); return; }
      if (window.JSZip) {
        const zip = new window.JSZip();
        zip.file('README.txt', ZIP_README);
        zip.file('export-manifest.txt', label + ' — exported ' + new Date().toISOString() + '\n\n' + files.map((f) => f.name).join('\n') + '\n');
        files.forEach((f) => zip.file(f.name, JSON.stringify(f.data, null, 2) + '\n'));
        const blob = await zip.generateAsync({ type: 'blob' });
        saveBlob(blob, `${C.ACTIVE.courseId || 'course'}-${label.replace(/\s+/g, '-')}.zip`);
        setStatus(`Downloaded ${files.length} file(s) as zip (${label}).`, true);
      } else {
        files.forEach((f) => saveBlob(new Blob([JSON.stringify(f.data, null, 2) + '\n'], { type: 'application/json' }), f.name.replace('/', '_')));
        setStatus(`JSZip unavailable — downloaded ${files.length} file(s) individually.`, true);
      }
    }
    // Complete client-side package: read the bundle's manifest.json (written by the build), fetch
    // EVERY listed file (binary-aware — html/js/css/fonts/graphics/videos), and re-zip them. Edits
    // are folded in: content-bundle.js is regenerated from the live (edited) content, and course.json
    // gets the current theme/skin. Falls back to data-only when there's no manifest (the dev course).
    // Editor files dropped from a learner copy; course.html gets its authoring tags stripped too.
    const EDITOR_FILES = ['runtime/admin.js', 'styles/admin.css', 'runtime/editor-bridge.js', 'vendor/jszip.min.js', 'local_course_editor.html', 'manifest.json'];
    const stripAuthoringHtml = (h) => h.split('\n').filter((l) => !/(styles\/admin\.css|runtime\/editor-bridge\.js|vendor\/jszip\.min\.js|runtime\/admin\.js|Authoring profile only)/i.test(l)).join('\n');
    // Re-zip the whole course. `learner` drops the editor for a lean LMS copy. Files are read via the
    // granted FOLDER HANDLE when available (works under file://, where fetch is blocked); else via the
    // manifest + fetch (http). Current edits are overlaid on content-bundle.js + course.json.
    async function downloadFullPackage(learner) {
      if (!window.JSZip) { setStatus('JSZip unavailable.', false); return; }
      let handleOk = dirHandle && (await verifyCourseFolder(dirHandle).catch(() => false)) && (await ensurePermission(dirHandle));
      if (!handleOk && location.protocol === 'file:') {
        setStatus('To zip a course opened as a local file, choose its folder…', false);
        if (!(await grantFolder())) return;
        handleOk = dirHandle && (await verifyCourseFolder(dirHandle).catch(() => false)) && (await ensurePermission(dirHandle));
        if (!handleOk) { setStatus('Folder unavailable — could not read files to zip.', false); return; }
      }
      let names, getBlob;
      if (handleOk) {
        names = []; const fh = {};
        const walk = async (dir, pre) => { for await (const [n, e] of dir.entries()) { const p = pre ? pre + '/' + n : n; if (e.kind === 'directory') await walk(e, p); else { names.push(p); fh[p] = e; } } };
        await walk(dirHandle, '');
        getBlob = (n) => fh[n].getFile();
      } else {
        let manifest; try { const r = await fetch('manifest.json', { cache: 'no-cache' }); manifest = r.ok ? await r.json() : null; } catch (_e) {}
        names = ((manifest && manifest.files) || []).filter(Boolean);
        if (!names.length) return downloadZip(allFiles(), 'all files (data only)');
        getBlob = async (n) => { const r = await fetch(n, { cache: 'no-cache' }); return r.ok ? r.blob() : null; };
      }
      const exp = C.exportNormalized();
      const themeId = exp.theme && (typeof exp.theme === 'string' ? exp.theme : exp.theme.themeId);
      const editOverride = '\n/* ---- in-course edits (override the baked values above) ---- */\n'
        + 'window.LH_CONTENT = ' + JSON.stringify(exp.pages, null, 2) + ';\n'
        + (themeId ? 'if (window.LH_COURSE) window.LH_COURSE.theme = ' + JSON.stringify({ themeId: themeId }) + ';\n' : '')
        + (exp.skin ? 'if (window.LH_COURSE) window.LH_COURSE.skin = ' + JSON.stringify(exp.skin) + ';\n' : '');
      setStatus(`Packaging ${names.length} files…`);
      const zip = new window.JSZip();
      let count = 0;
      for (const name of names) {
        if (name.split('/').some((s) => s.startsWith('.'))) continue;     // skip dotfiles (.DS_Store, etc.)
        if (learner && EDITOR_FILES.includes(name)) continue;             // lean copy: no editor
        try {
          const blob = await getBlob(name); if (!blob) continue;
          if (name === 'content/content-bundle.js') zip.file(name, (await blob.text()) + editOverride);
          else if (name === 'course.json') { const cj = JSON.parse(await blob.text()); if (themeId) cj.theme = { themeId: themeId }; if (exp.skin) cj.skin = exp.skin; zip.file(name, JSON.stringify(cj, null, 2) + '\n'); }
          else if (name === 'course.html' && learner) zip.file(name, stripAuthoringHtml(await blob.text()));
          else zip.file(name, await blob.arrayBuffer());
          count++;
        } catch (_e) { /* skip an unreadable file rather than abort the whole package */ }
      }
      const blob = await zip.generateAsync({ type: 'blob' });
      saveBlob(blob, `${C.ACTIVE.courseId || 'course'}-${learner ? 'learner' : 'full'}.zip`);
      setStatus(`Downloaded ${learner ? 'a learner copy (no editor)' : 'the complete course'} — ${count} files${handleOk ? ' from the folder' : ''}.`, true);
    }
    // Download modal (centered over the course; Cancel = close without downloading)
    function openDlModal() {
      let m = document.getElementById('lh-admin-dlmodal');
      if (m) { m.remove(); }
      m = document.createElement('div'); m.id = 'lh-admin-dlmodal';
      const changedCount = changedFiles().length;
      // The hub bakes nothing into the live dev course; an exported bundle sets window.LH_CONTENT.
      // So "no baked content" === we're on the hub, where the rebuild-Export endpoint exists.
      const isDev = !window.LH_CONTENT;
      m.innerHTML = '<div class="lh-admin-dlcard">'
        + '<h3>Download…</h3>'
        + `<button id="lh-dl-page" type="button">Current page <span class="lh-admin-dim">(${curId}.json)</span></button>`
        + `<button id="lh-dl-changed" type="button">All changed files <span class="lh-admin-dim">(${changedCount} file${changedCount === 1 ? '' : 's'}, .zip)</span></button>`
        + '<button id="lh-dl-all" type="button">All files <span class="lh-admin-dim">(complete, editable .zip)</span></button>'
        + '<button id="lh-dl-learner" type="button">Learner copy <span class="lh-admin-dim">(no editor, .zip)</span></button>'
        + (isDev ? '<button id="lh-dl-export" type="button">Export full course <span class="lh-admin-dim">(rebuild on hub, .zip)</span></button>' : '')
        + '<button id="lh-dl-cancel" type="button">Cancel</button>'
        + '</div>';
      const close = () => m.remove();
      m.onclick = (e) => { if (e.target === m) close(); };
      m.querySelector('#lh-dl-cancel').onclick = close;
      m.querySelector('#lh-dl-page').onclick = () => {
        close();
        saveBlob(new Blob([JSON.stringify(C.ACTIVE.pages[curId] || {}, null, 2) + '\n'], { type: 'application/json' }), `${curId}.json`);
        setStatus(bufferDirty('page') ? `Downloaded ${curId}.json (note: unapplied buffer edits NOT included — Apply first).` : `Downloaded ${curId}.json.`, true);
      };
      m.querySelector('#lh-dl-changed').onclick = () => { close(); downloadZip(changedFiles(), 'changed files'); };
      m.querySelector('#lh-dl-all').onclick = () => { close(); downloadFullPackage(false); };
      m.querySelector('#lh-dl-learner').onclick = () => { close(); downloadFullPackage(true); };
      const exportBtn = m.querySelector('#lh-dl-export');
      if (exportBtn) exportBtn.onclick = async () => {
        close();
        // Belt-and-suspenders: even if this button somehow rendered in an exported bundle, fail cleanly.
        if (window.LH_CONTENT) { setStatus('Export (rebuild) runs only on the hub authoring server.', false); return; }
        const courseId = C.ACTIVE.courseId || 'lighthouse-moments';
        try {
          // SAVE-BEFORE-EXPORT: the hub rebuild reads the SOURCE files, so persist the current edits
          // first — otherwise in-memory/draft-only edits (e.g. a theme change) are silently dropped
          // and you'd export the pre-edit build.
          setStatus('Saving your edits to the course source…');
          const report = await overwriteCourseFiles(C.exportNormalized());
          if (report.some((r) => r.includes('FAILED'))) { setStatus('Could not save all edits before export: ' + report.join('; '), false); return; }
          if (C.markSaved) C.markSaved();                              // rebaseline → clean (Save de-arms)
          try { localStorage.removeItem(DRAFT_KEY); } catch (_e) {}    // edits are in source now → nothing to resume
          setStatus('Building the full course on the hub… (a few seconds)');
          const resp = await fetch(`/api/course-content/${courseId}/export`, { method: 'GET' });
          if (!resp.ok) throw new Error('HTTP ' + resp.status);
          saveBlob(await resp.blob(), `${courseId}-course-full.zip`);
          setStatus('Saved your edits and downloaded the complete, runnable course (.zip).', true);
        } catch (e) {
          setStatus("Export needs the hub authoring server and wasn't reachable here. (" + e.message + ')', false);
        }
      };
      document.body.appendChild(m);
    }
    panel.querySelector('#lh-admin-download').onclick = openDlModal;

    // Hub/dev-server Save: persist live edits straight to the course JSON files. Reveal it only once the
    // content server answers (a static, server-less deploy leaves it hidden). On success we rebaseline
    // (clears S.dirty), drop every buffer (clears bufferDirty → no beforeunload prompt), and clear the
    // local draft — so the panel is in a clean "everything is on disk" state with no refresh needed.
    const saveHubBtn = panel.querySelector('#lh-admin-savehub');
    if (saveHubBtn) {
      // Probe the content server once: if reachable, turn on auto-save AND reveal the manual "save now".
      filesServerAvailable().then((ok) => { autoSaveEnabled = ok; if (ok) saveHubBtn.hidden = false; });
      saveHubBtn.onclick = async () => {
        saveHubBtn.disabled = true;
        setStatus('Saving your edits to the course files…');
        try {
          const report = await overwriteCourseFiles(C.exportNormalized());
          if (report.some((r) => r.includes('FAILED'))) { setStatus('Partial save: ' + report.join('; '), false); return; }
          if (C.markSaved) C.markSaved();                                   // rebaseline → S.dirty clears
          Object.keys(pageBufs).forEach((id) => delete pageBufs[id]); courseBuf = null; // clear buffers → bufferDirty clears
          pendingDraftAt = null; draftWriteOk = true;
          try { localStorage.removeItem(DRAFT_KEY); } catch (_e) {}
          show();
          setStatus('Saved to course files ✓' + (report.length ? ' (' + report.join('; ') + ')' : ' — nothing had changed') + '.', true);
        } catch (err) {
          setStatus('Save failed (content server not reachable?): ' + String(err.message || err), false);
        } finally { saveHubBtn.disabled = false; }
      };
    }

    // ---- File System Access (Chromium): edit the DOWNLOADED course in place ----
    // The baked bundle's single source of truth at runtime is content/content-bundle.js, so saving
    // edits = regenerating that one file from live state and writing it back through the granted handle.
    const saveBtn = panel.querySelector('#lh-admin-save');
    let dirHandle = null;
    function fsBakeBundle() {
      const exp = C.exportNormalized();
      const themeId = exp.theme && (typeof exp.theme === 'string' ? exp.theme : exp.theme.themeId);
      const course = Object.assign({}, window.LH_COURSE || {});
      if (themeId) course.theme = { themeId: themeId };
      if (exp.skin) course.skin = exp.skin;
      if (exp.logo) { course.logo = exp.logo; course.logoAlt = exp.logoAlt || ''; } else { delete course.logo; delete course.logoAlt; }
      return '/* GENERATED by the in-course editor — baked course content. */\n'
        + "window.LH_CONTENT_BASE = 'content';\n"
        + 'window.LH_CONTENT = ' + JSON.stringify(exp.pages, null, 2) + ';\n'
        + 'window.LH_COURSE = ' + JSON.stringify(course, null, 2) + ';\n'
        + 'window.LH_CHAPTERS = ' + JSON.stringify(window.LH_CHAPTERS || {}, null, 2) + ';\n'
        + (window.LH_SKINS ? 'window.LH_SKINS = ' + JSON.stringify(window.LH_SKINS, null, 2) + ';\n' : '');
    }
    // tiny IndexedDB get/put so the granted folder handle survives reloads (pick once, not every time)
    // Folder-handle store, keyed by courseScope (location + ?course=) so each course keeps its own
    // handle — in the hub all courses share one location, so location alone would ping-pong the handle.
    function idb(op, val) {
      return new Promise((resolve) => {
        // Never hang the editor: IndexedDB can be blocked/slow (notably under file://). If it doesn't
        // answer fast, treat it as "no stored handle" so the folder prompt still shows.
        let done = false; const fin = (v) => { if (!done) { done = true; resolve(v); } };
        setTimeout(() => fin(null), 1500);
        let req; try { req = indexedDB.open('lh-admin', 1); } catch (_e) { return fin(null); }
        req.onupgradeneeded = () => { try { req.result.createObjectStore('h'); } catch (_e) {} };
        req.onerror = () => fin(null);
        req.onsuccess = () => {
          try {
            const tx = req.result.transaction('h', op === 'get' ? 'readonly' : 'readwrite');
            const r = op === 'get' ? tx.objectStore('h').get(courseScope) : tx.objectStore('h').put(val, courseScope);
            r.onsuccess = () => fin(op === 'get' ? r.result : true);
            r.onerror = () => fin(null);
          } catch (_e) { fin(null); }
        };
      });
    }
    function refreshSaveDot() {
      if (!saveBtn) return;
      const unsaved = !!(C.S && C.S.dirty);
      saveBtn.textContent = unsaved ? '💾 Save •' : '💾 Save';
      // Disabled when clean, enabled when there are unsaved edits — so the button visibly
      // "arms" on a change and greys back out the moment a save lands (clear save feedback).
      saveBtn.disabled = !unsaved;
      saveBtn.title = unsaved ? 'You have edits not yet written to the course files' : 'No unsaved changes — Save activates when you edit something';
    }
    // With a granted handle we can READ the bundled logo (File System Access bypasses the file:// CORS
    // block on mask images) and re-expose it as a data: URI mask — so the real default logo renders
    // locally instead of the placeholder. Silently no-ops if the file isn't readable yet.
    async function refreshLogoFromHandle() {
      if (!dirHandle) return;
      try {
        const assets = await dirHandle.getDirectoryHandle('assets');
        const file = await (await assets.getFileHandle('htim-logo-white.png')).getFile();
        const dataUri = await new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.onerror = rej; fr.readAsDataURL(file); });
        document.documentElement.style.setProperty('--lh-logo-mask', 'url("' + dataUri + '")');
        document.documentElement.classList.add('lh-logo-fromhandle');
      } catch (_e) { /* not readable (no permission / not found) — keep the placeholder */ }
    }
    const verifyCourseFolder = async (h) => { try { await h.getDirectoryHandle('content'); return true; } catch (_e) { return false; } };
    // Read the picked folder's courseId (from its course.json) — to reject picking a DIFFERENT course's folder.
    const folderCourseId = async (h) => { try { const f = await (await h.getFileHandle('course.json')).getFile(); return (JSON.parse(await f.text()) || {}).courseId; } catch (_e) { return undefined; } };
    // Grant write access to the course folder. If we already remember a valid folder, just re-request
    // permission (one click, no re-pick); otherwise show the picker. Browser security has no way to
    // derive this from the URL — the user must pick it once. Returns true on success.
    let grantFailReason = null; // 'cancel' | 'blocked' | 'badfolder' | 'error' — lets callers message right
    async function grantFolder() {
      grantFailReason = null;
      try {
        if (dirHandle && (await verifyCourseFolder(dirHandle).catch(() => false))) {
          if (await ensurePermission(dirHandle)) { refreshLogoFromHandle(); return true; }
        }
        // `id` makes Chrome reopen at the last directory used for this picker; if we still hold a
        // (possibly stale-permission) handle, `startIn` points the dialog straight at that folder —
        // so re-picking opens where you were last, not the OS default home.
        const pick = { id: 'lh-course', mode: 'readwrite' };
        if (dirHandle) { try { pick.startIn = dirHandle; } catch (_e) {} }
        const h = await window.showDirectoryPicker(pick);
        if (!(await verifyCourseFolder(h))) { grantFailReason = 'badfolder'; setStatus('That folder has no "content" subfolder — pick the folder that contains course.html.', false); return false; }
        // Guard against picking a sibling copy / a different course: the folder name should match where
        // this course is running (URL leaf), and its courseId should match THIS course.
        if (courseLeaf && h.name && h.name !== courseLeaf) {
          grantFailReason = 'wrongfolder';
          setStatus('That folder ("' + h.name + '") isn\'t where this course is running ("' + courseLeaf + '") — pick the folder this course.html is in.', false);
          return false;
        }
        const pid = await folderCourseId(h);
        if (pid && C.ACTIVE.courseId && pid !== C.ACTIVE.courseId) {
          grantFailReason = 'wrongcourse';
          setStatus('That folder is a different course ("' + pid + '"), not "' + C.ACTIVE.courseId + '" — pick this course\'s folder.', false);
          return false;
        }
        dirHandle = h; await idb('put', h); refreshLogoFromHandle();
        return true;
      } catch (e) {
        if (e && e.name === 'AbortError') { grantFailReason = 'cancel'; return false; } // user dismissed the picker
        // Blocked: managed/work machines can disable File System Access via Chrome enterprise policy
        // (or the user denied it). We can't pre-detect that silently, so we catch it here and say so.
        if (e && (e.name === 'SecurityError' || e.name === 'NotAllowedError' || /disabled|blocked|not allowed|policy/i.test((e && e.message) || ''))) {
          grantFailReason = 'blocked';
          setStatus('Folder access is blocked in this browser — it may be disabled by your organization\'s policy (managed/work machines often are), or it was denied. Saving to files isn\'t available here.', false);
          return false;
        }
        grantFailReason = 'error'; setStatus('Could not open the folder: ' + ((e && e.message) || e), false); return false;
      }
    }
    async function ensurePermission(h) {
      try {
        if (!h.queryPermission) return true;
        let p = await h.queryPermission({ mode: 'readwrite' });
        if (p !== 'granted' && h.requestPermission) p = await h.requestPermission({ mode: 'readwrite' });
        return p === 'granted';
      } catch (_e) { return false; }
    }
    async function saveToDisk() {
      if (!dirHandle || !(await verifyCourseFolder(dirHandle).catch(() => false))) {
        if (!(await grantFolder())) return;
      }
      try {
        if (!(await ensurePermission(dirHandle))) { setStatus('Write permission was denied for the folder.', false); return; }
        const contentDir = await dirHandle.getDirectoryHandle('content', { create: true });
        const fh = await contentDir.getFileHandle('content-bundle.js', { create: true });
        const w = await fh.createWritable();
        await w.write(fsBakeBundle());
        await w.close();
        if (C.markSaved) C.markSaved();
        refreshSaveDot();
        refreshLogoFromHandle(); // now that we have read access, light up the real logo (esp. under file://)
        setStatus('Saved ✓ to ' + dirHandle.name + '/content/content-bundle.js. Reload the course to see it.', true);
      } catch (e) {
        setStatus('Save failed: ' + ((e && e.message) || e), false);
      }
    }
    if (saveBtn) {
      saveBtn.onclick = saveToDisk;
      refreshSaveDot();
      C.subscribeRendererEvents((ev) => { if (ev === 'RENDERED' || ev === 'STATE_UPDATED') refreshSaveDot(); });
    }
    // No "don't show again": the prompt is driven purely by STATE — shown unless we already hold a
    // usable (remembered + valid + permitted) course folder. So it's absent once connected, and
    // returns if the folder was never picked, went stale, or lost permission.
    (async () => {
      // Only baked bundles edit-to-disk. The dev/hub course (served, no baked content) saves via the
      // server, so the folder prompt must never appear there — regardless of browser/context.
      if (!window.LH_CONTENT) return;
      if (saveBtn) {
        // The handle is stored PER COURSE (idb keyed by courseScope), so what we read here was granted
        // from this exact course.html — already name+courseId checked at pick. Just confirm it's still
        // valid + permitted; a different location has no record here, so it falls through to a prompt.
        const h = await idb('get');
        if (h && typeof h.getDirectoryHandle === 'function' && (await verifyCourseFolder(h).catch(() => false))) {
          dirHandle = h;
          let perm = 'prompt';
          try { perm = h.queryPermission ? await h.queryPermission({ mode: 'readwrite' }) : 'granted'; } catch (_e) {}
          if (perm === 'granted') { refreshLogoFromHandle(); return; } // already usable → no prompt
        }
      }
      showEditingNotice(); // no usable folder (or a non-editable context) → show the prompt/advice
    })();

    // Entry prompt. Editable case (Chrome + file://): the button IS the folder picker / reconnect.
    function showEditingNotice() {
      if (document.getElementById('lh-admin-editnotice')) return;
      const isFile = location.protocol === 'file:';
      const editableHere = canEditToDisk() && isFile;
      const reconnect = editableHere && !!dirHandle; // folder remembered but needs a one-click re-allow
      let title, body;
      if (canEditToDisk()) {
        if (!isFile) return; // localhost/https → full fidelity, nothing to say
        title = 'Local Course Edit Mode';
        body = reconnect
          ? 'Reconnect your course folder to keep editing — Chrome just needs you to re-allow it. '
            + 'Tip: pick <b>“Allow on every visit”</b> and Chrome reconnects automatically next time — even in a new tab — with no prompt.'
          : 'Choose your course folder (the one containing <code>course.html</code>). '
            + 'When Chrome asks, <b>“Allow on every visit”</b> lets it reconnect automatically next time (including new tabs).';
      } else if (isChromium()) {
        title = 'Open the course as a file to edit';
        body = 'Saving to files needs a secure context, which this web address isn\'t. To edit and save, open the course <b>as a file</b>: in Chrome press <b>Ctrl+O</b> (<b>Cmd+O</b> on Mac) and choose <code>course.html</code> — or right-click it and "Open with → Chrome".'
          + '<br><br>(The course still runs fine here; only editing/saving is unavailable.)';
      } else {
        title = 'The editor needs Chrome or Edge';
        body = 'This browser can\'t save edits to files — the File System Access API is Chromium-only. Open the course in <b>Chrome</b> or <b>Edge</b> to edit.'
          + '<br><br>The course itself runs in every browser — this only affects the admin editor.';
      }
      const btnLabel = editableHere ? (reconnect ? '🔓 Reconnect folder' : '📁 Choose course folder') : 'Got it';
      const m = document.createElement('div'); m.id = 'lh-admin-editnotice'; m.className = 'lh-admin-modalwrap';
      m.innerHTML = '<div class="lh-admin-dlcard" style="width:min(560px,94vw); text-align:left">'
        + '<h3 style="font-size:1.35rem; margin:0 0 10px">' + title + '</h3>'
        + '<div class="lh-admin-dim" style="line-height:1.5; font-size:1.1rem">' + body + '</div>'
        + '<button id="lh-en-go" type="button">' + btnLabel + '</button>'
        + '</div>';
      m.onclick = (e) => { if (e.target === m) m.remove(); };
      m.querySelector('#lh-en-go').onclick = async () => {
        if (!editableHere) { m.remove(); return; }
        const ok = await grantFolder();
        m.remove();
        if (ok) setStatus('Folder connected ✓ — saving enabled and the real logo loaded.', true);
        else if (grantFailReason === 'cancel') window.alert('Saving your edits and the real logo stay disabled until you choose the folder. You can do it anytime with the 💾 Save button.');
        // 'blocked' / 'badfolder' / 'error' already showed a clear status line — no extra alert.
      };
      document.body.appendChild(m);
    }

    window.addEventListener('beforeunload', (e) => {
      // On the hub, edits auto-save to disk — so only warn if a save actually FAILED. Off the hub
      // (no content server) fall back to the buffer-dirty check (the Download workflow). Any pending
      // unflushed edit is still safe in the localStorage draft regardless.
      const unsaved = autoSaveFailed || (!autoSaveEnabled && (bufferDirty('page') || bufferDirty('course')));
      if (unsaved) { e.preventDefault(); e.returnValue = ''; }
    });

    // ---------- text size / dock / drag / close ----------
    const fsSel = panel.querySelector('#lh-admin-fs');
    const applyFs = (v) => { panel.style.setProperty('--lh-admin-fs', v); fsSel.value = v; };
    applyFs(['0.8rem', '1rem', '1.2rem', '1.4rem'].includes(prefs.fs) ? prefs.fs : '1rem');
    fsSel.onchange = () => { applyFs(fsSel.value); savePrefs(Object.assign(loadPrefs(), { fs: fsSel.value })); };

    const dockBtn = panel.querySelector('#lh-admin-dock');
    const applyDock = (docked) => {
      document.body.classList.toggle('lh-admin-docked', docked);
      dockBtn.textContent = docked ? '⇤ Float' : '⇥ Dock';
      if (docked) { panel.style.left = panel.style.top = panel.style.right = panel.style.bottom = ''; panel.style.width = panel.style.height = ''; }
    };
    applyDock(!!prefs.docked);
    dockBtn.onclick = () => { const d = !document.body.classList.contains('lh-admin-docked'); applyDock(d); savePrefs(Object.assign(loadPrefs(), { docked: d })); };

    const head = panel.querySelector('#lh-admin-head');
    head.addEventListener('pointerdown', (ev) => {
      if (document.body.classList.contains('lh-admin-docked')) return;
      if (ev.target.closest('button, select')) return;
      const rect = panel.getBoundingClientRect();
      const dx = ev.clientX - rect.left, dy = ev.clientY - rect.top;
      const move = (e) => {
        panel.style.left = Math.max(0, Math.min(window.innerWidth - 80, e.clientX - dx)) + 'px';
        panel.style.top = Math.max(0, Math.min(window.innerHeight - 40, e.clientY - dy)) + 'px';
        panel.style.right = 'auto'; panel.style.bottom = 'auto';
      };
      const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
      window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
    });
    // The ✎ chip is a PERMANENT toggle (always visible): click to hide/show the panel.
    // Buffers and dock state survive hiding.
    let wasDocked = false;
    const chip = document.createElement('button');
    chip.id = 'lh-admin-reopen'; chip.type = 'button';
    chip.title = 'Toggle the admin editing panel'; chip.textContent = '✎';
    chip.onclick = () => {
      const hidden = panel.style.display === 'none';
      if (hidden) {
        panel.style.display = '';
        if (wasDocked) document.body.classList.add('lh-admin-docked');
        chip.classList.add('lh-admin-on');
        savePrefs(Object.assign(loadPrefs(), { panelHidden: false })); // remember: shown
      } else {
        wasDocked = document.body.classList.contains('lh-admin-docked');
        document.body.classList.remove('lh-admin-docked');
        panel.style.display = 'none';
        chip.classList.remove('lh-admin-on');
        savePrefs(Object.assign(loadPrefs(), { panelHidden: true }));  // remember: hidden across refreshes
      }
    };
    chip.classList.add('lh-admin-on');
    document.body.appendChild(chip);
    // Restore the panel's last hidden/shown state across refreshes (so "preview without the panel"
    // sticks — no need to drop &admin). The ✎ chip stays, ready to bring it back.
    if (loadPrefs().panelHidden) {
      wasDocked = !!loadPrefs().docked;
      document.body.classList.remove('lh-admin-docked');
      panel.style.display = 'none';
      chip.classList.remove('lh-admin-on');
    }

    show();
    setStatus(LS_OK ? `Editing ${curId}.` : '⚠ localStorage is disabled — drafts cannot be saved in this browser.', LS_OK ? undefined : false);
    maybeRestoreDraft();
  }

  // Populate the skin dropdown from the catalog (open set). Mutates SKINS in place so the
  // field's `options: SKINS` reference picks it up; falls back to the built-in three.
  function applyCatalog(cat) {
    if (cat && Array.isArray(cat.skins) && cat.skins.length) {
      SKINS.length = 0;
      cat.skins.forEach((s) => { SKINS.push(s.id); SKIN_LABELS[s.id] = s.label || s.id; });
    }
  }
  function loadSkinCatalog() {
    // Baked bundle: the build emits window.LH_SKINS, so the full skin list works offline (file://) too.
    if (window.LH_SKINS) { applyCatalog(window.LH_SKINS); return Promise.resolve(); }
    return fetch('skins/catalog.json', { cache: 'no-cache' })
      .then((r) => r.ok ? r.json() : null)
      .then(applyCatalog)
      .catch(() => {});
  }
  // The editor's direct save-to-disk needs File System Access (a secure context + Chromium). Gate on
  // the CAPABILITY for behaviour; a light browser sniff only picks the RIGHT advice (wrong browser vs
  // wrong context). The COURSE itself is unaffected — it runs in every browser.
  const canEditToDisk = () => 'showDirectoryPicker' in window;
  function isChromium() {
    try { const b = navigator.userAgentData && navigator.userAgentData.brands; if (b && b.some((x) => /Chromium/i.test(x.brand))) return true; } catch (_e) {}
    return /\bChrome\//.test(navigator.userAgent || '');
  }
  // (The entry notice lives inside buildPanel — see showEditingNotice there — so its button can call
  // grantFolder directly, and it's shown/hidden purely from folder state. canEditToDisk/isChromium shared.)
  function init() {
    if (qp('embed') === '1') return;
    if (!ready()) { setTimeout(init, 150); return; }
    // build only AFTER the catalog loads, so the Skin dropdown has all skins (not the 3-skin fallback)
    Promise.all([loadSkinCatalog(), gate()]).then(([, ok]) => {
      if (!ok || document.getElementById('lh-admin')) return;
      // Make the browser tab obviously the editor (not the learner runtime) so authors can
      // tell editing tabs apart at a glance.
      try {
        const lc = window.LHCourse;
        const ttl = (lc && lc.S && lc.S.course && lc.S.course.title) || 'Course';
        document.title = '✎ Editing — ' + ttl;
      } catch (e) {}
      buildPanel(); // builds the panel and shows the entry notice
      mountConflictBanner(); // OL-P3: surface override base-drift conflicts on the affected page
    });
  }

  // OL-P3 interactive conflict surface: a self-contained banner shown when the CURRENT page has an
  // override whose base drifted (storyboard changed since the edit). Offers accept-base / keep-edit /
  // re-edit. Deliberately independent of the form machinery (low blast radius).
  function mountConflictBanner() {
    const C = window.LHCourse;
    let bar = document.getElementById('lh-admin-conflict');
    if (!bar) {
      bar = document.createElement('div'); bar.id = 'lh-admin-conflict';
      bar.style.cssText = 'position:fixed;top:64px;left:50%;transform:translateX(-50%);z-index:60;'
        + 'max-width:min(720px,92vw);background:#3a2a12;border:1px solid #d9a441;border-radius:12px;'
        + 'padding:12px 16px;color:#fde9c8;font:14px Inter,system-ui,sans-serif;box-shadow:0 8px 30px rgba(0,0,0,.4);display:none;';
      document.body.appendChild(bar);
    }
    async function putOverride(pid, body) {
      return fetch(`/api/course-content/${encodeURIComponent(C.ACTIVE.courseId || 'htim')}/overrides/${encodeURIComponent(pid)}`,
        { method: 'PUT', headers: { 'Content-Type': 'application/json', 'X-Editor-Token': editToken() || '' }, body: JSON.stringify(body) });
    }
    function update() {
      const conflicts = C.getOverrideConflicts ? C.getOverrideConflicts() : {};
      const pid = C.getSnapshot().pageId;
      if (!conflicts[pid]) { bar.style.display = 'none'; return; }
      bar.style.display = 'block';
      bar.innerHTML = '<b>⚠ This page was edited against older content.</b> The storyboard changed since '
        + 'your edit, so your override may be stale. '
        + '<div style="margin-top:10px;display:flex;gap:8px;flex-wrap:wrap;">'
        + '<button data-act="base" type="button">Accept new (my edit is archived, undoable)</button>'
        + '<button data-act="keep" type="button">Keep my edit (archives the upstream version)</button>'
        + '<button data-act="reedit" type="button">Re-edit</button></div>';
      bar.querySelectorAll('button').forEach((b) => {
        b.style.cssText = 'padding:6px 12px;border-radius:8px;border:1px solid #d9a441;background:#1c2940;color:#eaf0f7;cursor:pointer;font-size:.85rem;';
      });
      bar.querySelector('[data-act="base"]').onclick = async () => {
        await putOverride(pid, { patch: {}, reason: 'accepted upstream change' }); // archive-not-delete: server snapshots my edit to overrides_archive.json (restorable) before reverting to fresh base
        location.reload();
      };
      bar.querySelector('[data-act="keep"]').onclick = async () => {
        const e = C.acknowledgeConflict(pid);          // re-stamp _baseHash to current base (in memory + below on disk)
        // T2: keep-my-edit atomically overrides + silently drops upstream changes. archiveBase snapshots the
        // current upstream page first (server-side) so the dropped content stays recoverable, THEN re-stamp.
        if (e) await putOverride(pid, { patch: e.patch, baseHash: e.baseHash, reason: 'kept after base change', archiveBase: true });
        update();                                      // conflict cleared → banner hides
      };
      bar.querySelector('[data-act="reedit"]').onclick = () => { bar.style.display = 'none'; }; // edit + Save re-stamps
    }
    // Orphan notice (course-level, A2 option-b): pages you edited that were REMOVED upstream on a rebuild.
    // Their edits are otherwise silently inert — surface them once + offer to archive (recoverable).
    (function mountOrphanNotice() {
      const orphans = C.getOrphanedOverrides ? C.getOrphanedOverrides() : {};
      const ids = Object.keys(orphans);
      if (!ids.length) return;
      let ob = document.getElementById('lh-admin-orphan');
      if (!ob) {
        ob = document.createElement('div'); ob.id = 'lh-admin-orphan';
        ob.style.cssText = bar.style.cssText.replace('top:64px', 'top:118px').replace('display:none', 'display:block');
        document.body.appendChild(ob);
      }
      ob.style.display = 'block';
      const list = ids.map((id) => `<code>${id}</code>`).join(', ');
      ob.innerHTML = `<b>⚠ ${ids.length} page(s) you edited were removed from the course upstream.</b> `
        + `Your edits are preserved, not lost: ${list}. `
        + '<div style="margin-top:10px;display:flex;gap:8px;flex-wrap:wrap;">'
        + '<button data-act="archive" type="button">Archive these edits (recoverable)</button>'
        + '<button data-act="dismiss" type="button">Dismiss for now</button></div>';
      ob.querySelectorAll('button').forEach((b) => { b.style.cssText = 'padding:6px 12px;border-radius:8px;border:1px solid #d9a441;background:#1c2940;color:#eaf0f7;cursor:pointer;font-size:.85rem;'; });
      ob.querySelector('[data-act="archive"]').onclick = async () => {
        for (const id of ids) { await putOverride(id, { patch: {}, reason: 'orphaned: page removed upstream' }); } // archive-not-delete
        ob.innerHTML = `<b>✓ Archived ${ids.length} orphaned edit(s).</b> Recoverable from overrides_archive.json (restore endpoint).`;
        setTimeout(() => { ob.style.display = 'none'; }, 4000);
      };
      ob.querySelector('[data-act="dismiss"]').onclick = () => { ob.style.display = 'none'; };
    })();
    C.subscribeRendererEvents((ev) => { if (ev === 'RENDERED' || ev === 'STATE_UPDATED') update(); });
    update();
  }
  if (document.readyState !== 'loading') init(); else document.addEventListener('DOMContentLoaded', init);
})();
