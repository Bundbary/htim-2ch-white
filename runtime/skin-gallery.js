/*
 * Skin gallery (yoga2 — authoring profile only; sibling of admin.js).
 *
 * A popup that renders the CURRENT course page across every skin in skins/catalog.json as
 * live, scaled course.html iframes (?embed=1) — the showroom trick, but over the running
 * course and the page you're actually on. Click a tile to APPLY that skin to the course
 * (live via LHCourse.applyPatch + persisted to course.json via the content API). Skins are
 * the single source of truth for look; this is how you pick among them.
 *
 * Public: window.LHSkinGallery.open() / .close(). The Skin row in admin.js adds the launcher;
 * it's also safe to call from anywhere (it reads everything it needs from window.LHCourse).
 */
(function () {
  const C = window.LHCourse;
  if (!C) return;                                  // runtime not present → nothing to compare
  const ID = 'lh-skingallery';
  const SIZES = { Small: 0.30, Medium: 0.42, Large: 0.56 };
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  function injectStyle() {
    if (document.getElementById(ID + '-css')) return;
    const css = document.createElement('style'); css.id = ID + '-css';
    css.textContent = `
#${ID}{position:fixed;inset:0;z-index:2147483600;display:flex;flex-direction:column;
  font-family:Inter,system-ui,sans-serif;color:#eaf0f7;background:rgba(6,11,18,.94);backdrop-filter:blur(6px)}
#${ID}[hidden]{display:none}
#${ID} .sg-head{flex:0 0 auto;display:flex;align-items:center;gap:16px;flex-wrap:wrap;
  padding:14px clamp(14px,3vw,30px);border-bottom:1px solid rgba(255,255,255,.12);background:rgba(8,14,22,.9)}
#${ID} .sg-head h2{margin:0;font-family:"Source Serif 4",Georgia,serif;font-size:1.2rem;font-weight:700}
#${ID} .sg-sub{opacity:.62;font-size:.8rem}
#${ID} .sg-sub b{opacity:.9;font-weight:600}
#${ID} .sg-spacer{flex:1 1 auto}
#${ID} .sg-head label{opacity:.7;font-size:.8rem;margin-right:5px}
#${ID} select,#${ID} .sg-x{background:#131c28;color:inherit;border:1px solid rgba(255,255,255,.2);
  border-radius:7px;padding:5px 9px;font:inherit;cursor:pointer}
#${ID} .sg-x{font-size:1.05rem;line-height:1;padding:6px 11px}
#${ID} .sg-x:hover{background:#1d2a3a;border-color:#7fb4ff}
#${ID} main{flex:1 1 auto;overflow:auto;padding:clamp(14px,3vw,30px)}
#${ID} .sg-fam{margin:22px 0 11px;font-size:.74rem;letter-spacing:.14em;text-transform:uppercase;opacity:.5;
  border-bottom:1px solid rgba(255,255,255,.1);padding-bottom:6px}
#${ID} .sg-fam:first-child{margin-top:0}
#${ID} .sg-fam.themed{opacity:1;color:#cfe3ff;border-bottom-color:rgba(127,180,255,.4)}
#${ID} .sg-fam .n{display:block;margin-top:4px;font-size:.7rem;letter-spacing:0;text-transform:none;opacity:.6;font-weight:400}
#${ID} .sg-grid{display:grid;gap:18px;grid-template-columns:repeat(auto-fill,minmax(calc(var(--sg-pw)*var(--sg-scale)*1px),1fr))}
#${ID} .sg-card{position:relative;background:#101824;border:1px solid rgba(255,255,255,.12);border-radius:11px;
  overflow:hidden;cursor:pointer;transition:border-color .14s,transform .14s,box-shadow .14s}
#${ID} .sg-card:hover{border-color:#7fb4ff;transform:translateY(-3px);box-shadow:0 12px 28px rgba(0,0,0,.45)}
#${ID} .sg-card.current{border-color:#2A9D8F;box-shadow:0 0 0 2px rgba(42,157,143,.5)}
#${ID} .sg-prev{width:calc(var(--sg-pw)*var(--sg-scale)*1px);height:calc(var(--sg-ph)*var(--sg-scale)*1px);
  overflow:hidden;position:relative;background:#060c14}
#${ID} .sg-prev iframe{width:calc(var(--sg-pw)*1px);height:calc(var(--sg-ph)*1px);border:0;
  transform:scale(var(--sg-scale));transform-origin:top left;pointer-events:none}
#${ID} .sg-badge{position:absolute;top:7px;left:7px;z-index:2;font-size:.62rem;font-weight:700;letter-spacing:.04em;
  padding:3px 7px;border-radius:6px;background:rgba(42,157,143,.92);color:#fff}
#${ID} .sg-themed{position:absolute;top:7px;right:7px;z-index:2;font-size:.58rem;font-weight:700;
  padding:3px 6px;border-radius:6px;background:rgba(127,180,255,.22);color:#cfe3ff;border:1px solid rgba(127,180,255,.4)}
#${ID} .sg-open{position:absolute;top:7px;right:7px;z-index:3;font-size:.62rem;font-weight:600;color:#cfe3ff;
  background:rgba(8,14,22,.8);padding:3px 7px;border-radius:6px;text-decoration:none;opacity:0;transition:opacity .14s}
#${ID} .sg-card:hover .sg-open{opacity:1}
#${ID} .sg-meta{padding:9px 12px 12px}
#${ID} .sg-meta .nm{font-weight:700;font-size:.92rem}
#${ID} .sg-meta .bl{opacity:.6;font-size:.74rem;line-height:1.4;margin-top:3px}
#${ID} .sg-toast{position:fixed;left:50%;bottom:26px;transform:translateX(-50%);z-index:2147483601;
  padding:10px 18px;border-radius:9px;font-size:.86rem;font-weight:600;background:#13233A;border:1px solid rgba(255,255,255,.18);
  box-shadow:0 10px 30px rgba(0,0,0,.5);opacity:0;transition:opacity .2s,transform .2s;pointer-events:none}
#${ID} .sg-toast.show{opacity:1;transform:translateX(-50%) translateY(-4px)}
#${ID} .sg-toast.ok{border-color:rgba(42,157,143,.7)}
#${ID} .sg-toast.warn{border-color:rgba(233,196,66,.7)}
`;
    document.head.appendChild(css);
  }

  function ctx() {
    const qs = new URLSearchParams(location.search);
    const snap = (C.getSnapshot && C.getSnapshot()) || {};
    return {
      course: qs.get('course') || (C.ACTIVE && C.ACTIVE.courseId) || 'lighthouse-moments',
      page: snap.pageId || '',
      theme: snap.theme || (C.ACTIVE && C.ACTIVE.theme) || 'htim-primary',
      style: snap.style || '',
      skin: snap.skinId || (C.ACTIVE && C.ACTIVE.skin && C.ACTIVE.skin.skinId) || 'beacon',
    };
  }

  function previewSrc(skinId, c) {
    const p = new URLSearchParams({ course: c.course, embed: '1', page: c.page, skin: skinId, theme: c.theme });
    if (c.style) p.set('style', c.style);
    return 'course.html?' + p.toString();
  }
  function fullSrc(skinId, c) {
    const p = new URLSearchParams({ course: c.course, page: c.page, skin: skinId, theme: c.theme });
    if (c.style) p.set('style', c.style);
    return 'course.html?' + p.toString();
  }

  let toastT = null;
  function toast(root, msg, kind) {
    let t = root.querySelector('.sg-toast');
    if (!t) { t = document.createElement('div'); t.className = 'sg-toast'; root.appendChild(t); }
    t.className = 'sg-toast' + (kind ? ' ' + kind : '');
    t.textContent = msg;
    requestAnimationFrame(() => t.classList.add('show'));
    if (toastT) clearTimeout(toastT);
    toastT = setTimeout(() => t.classList.remove('show'), 2600);
  }

  // Apply a skin: live via applyPatch, then persist the course-level skin to disk (content API,
  // hub/dev only). On a successful save we rebaseline ONLY the skin field so the popup never marks
  // unrelated in-flight page edits as saved; if there's no content server we apply for the session.
  async function applySkin(skinId, root, label) {
    C.applyPatch({ skin: { skinId } });
    const c = ctx();
    let saved = false;
    try {
      const r = await fetch('/api/course-content/' + encodeURIComponent(c.course) + '/course',
        { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ patch: { skin: { skinId } } }) });
      saved = r.ok;
    } catch (_e) { saved = false; }
    if (saved && C.S && C.S.baseline) {
      C.S.baseline.skin = { skinId };   // surgical rebaseline: skin is no longer "dirty"
      C.applyPatch({});                 // re-render + recomputeDirty (reflects only other edits)
    }
    // keep the admin's Edit-Course form/buffer in sync (no-op if admin isn't loaded)
    if (typeof window.LHAdminSyncSkin === 'function') window.LHAdminSyncSkin(skinId);
    markCurrent(root, skinId);
    refreshPreviews(root, skinId);
    toast(root, (saved ? '✓ Applied & saved: ' : '✓ Applied (session only — no content server): ') + label,
      saved ? 'ok' : 'warn');
  }

  function markCurrent(root, skinId) {
    root.querySelectorAll('.sg-card').forEach((card) => {
      const on = card.dataset.skin === skinId;
      card.classList.toggle('current', on);
      let b = card.querySelector('.sg-badge');
      if (on && !b) { b = document.createElement('div'); b.className = 'sg-badge'; b.textContent = '● Current'; card.appendChild(b); }
      else if (!on && b) b.remove();
    });
  }

  // After applying, the underlying page re-rendered with the new skin; reload the thumbnails so
  // every preview reflects the now-current page state (answers/reveals/etc. stay per-iframe).
  function refreshPreviews(root, _skinId) {
    const c = ctx();
    root.querySelectorAll('.sg-card').forEach((card) => {
      const f = card.querySelector('iframe');
      if (f) f.src = previewSrc(card.dataset.skin, c);
    });
  }

  function cardFor(s, c) {
    const card = document.createElement('div');
    card.className = 'sg-card' + (s.id === c.skin ? ' current' : '');
    card.dataset.skin = s.id;
    card.innerHTML =
      (s.id === c.skin ? '<div class="sg-badge">● Current</div>' : (s.themed ? '<div class="sg-themed">HTIM-themed</div>' : ''))
      + '<a class="sg-open" href="' + esc(fullSrc(s.id, c)) + '" target="_blank" rel="noopener" title="Open ' + esc(s.label) + ' full-screen">open ↗</a>'
      + '<div class="sg-prev"><iframe loading="lazy" src="' + esc(previewSrc(s.id, c)) + '" title="' + esc(s.label) + '"></iframe></div>'
      + '<div class="sg-meta"><div class="nm">' + esc(s.label) + '</div><div class="bl">' + esc(s.blurb || '') + '</div></div>';
    // click anywhere on the tile (except the open-link) applies the skin
    card.addEventListener('click', (e) => {
      if (e.target.closest('.sg-open')) return;
      applySkin(s.id, document.getElementById(ID), s.label);
    });
    return card;
  }

  function familyGroup(root, labelHtml, list, themed, c) {
    const h = document.createElement('div'); h.className = 'sg-fam' + (themed ? ' themed' : ''); h.innerHTML = labelHtml;
    root.querySelector('main').appendChild(h);
    const grid = document.createElement('div'); grid.className = 'sg-grid';
    list.forEach((s) => grid.appendChild(cardFor(s, c)));
    root.querySelector('main').appendChild(grid);
  }

  function renderGrid(root, skins, c) {
    const main = root.querySelector('main'); main.innerHTML = '';
    const themed = skins.filter((s) => s.themed);
    if (themed.length) familyGroup(root, 'HTIM-themed — built for this brand'
      + '<span class="n">These three follow the course theme/palette. Start here for an on-brand look.</span>', themed, true, c);
    const rest = skins.filter((s) => !s.themed);
    const byFam = {};
    rest.forEach((s) => { (byFam[s.family || 'Other'] = byFam[s.family || 'Other'] || []).push(s); });
    let first = true;
    Object.keys(byFam).forEach((fam) => {
      familyGroup(root, fam + (first ? '<span class="n">Built-in palette — these carry their own colors regardless of theme.</span>' : ''), byFam[fam], false, c);
      first = false;
    });
  }

  let SKINS = null, escHandler = null;

  async function open() {
    injectStyle();
    const c = ctx();
    let root = document.getElementById(ID);
    if (!root) {
      root = document.createElement('div'); root.id = ID;
      root.innerHTML =
        '<div class="sg-head">'
        + '<h2>Compare skins</h2>'
        + '<div class="sg-sub">Page <b>' + esc(c.page || '—') + '</b> · theme <b>' + esc(c.theme) + '</b> · click a tile to apply</div>'
        + '<div class="sg-spacer"></div>'
        + '<span><label>Size</label><select class="sg-size"><option>Small</option><option selected>Medium</option><option>Large</option></select></span>'
        + '<button class="sg-x" title="Close (Esc)">✕</button>'
        + '</div><main><p style="opacity:.6">Loading skins…</p></main>';
      document.body.appendChild(root);
      root.querySelector('.sg-x').addEventListener('click', close);
      root.querySelector('.sg-size').addEventListener('change', (e) => {
        root.style.setProperty('--sg-scale', SIZES[e.target.value] || 0.42);
      });
      escHandler = (e) => { if (e.key === 'Escape') close(); };
      document.addEventListener('keydown', escHandler);
    }
    root.hidden = false;
    root.style.setProperty('--sg-pw', 1280);
    root.style.setProperty('--sg-ph', 800);
    root.style.setProperty('--sg-scale', SIZES.Medium);
    // refresh the head context (page/theme can change between opens)
    const sub = root.querySelector('.sg-sub');
    if (sub) sub.innerHTML = 'Page <b>' + esc(c.page || '—') + '</b> · theme <b>' + esc(c.theme) + '</b> · click a tile to apply';
    try {
      if (!SKINS) {
        const cat = await fetch('skins/catalog.json', { cache: 'no-cache' }).then((r) => r.json());
        SKINS = (cat.skins || []).filter((s) => !String(s.id).startsWith('_'));
      }
      renderGrid(root, SKINS, c);
    } catch (e) {
      root.querySelector('main').innerHTML = '<p style="color:#f88">Could not load skins/catalog.json: ' + esc(e) + '</p>';
    }
  }

  function close() {
    const root = document.getElementById(ID);
    if (root) root.hidden = true;
  }

  window.LHSkinGallery = { open, close };
})();
