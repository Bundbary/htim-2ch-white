/*
 * engage-mount.js — SDI Engage mount adapter for the LH course engine.
 *
 * Exposes window.Course.mount(rootEl, module) — the SAME contract SDI Engage's own player
 * (courseware-runtime/components/course.js) exposes — so OUR engine can drop into Engage's
 * rendering seams: the co-review iframe, the per-chapter client-preview, the assembled-preview,
 * and the SCORM package index.html. (Integration contract mapped in
 * docs/team-comms/engage-pipeline-courseV2-findings + the renderer-seam research.)
 *
 *   module = { id, title, screens[], schemaVersion, interactionModel?, brandName?, brandLogo? }
 *
 * - rich_page screens render via window.LHRich (richpage.js, with the Engage field reconciliation).
 * - framing / other screen types get a readable fallback for now (full mapping is the next pass).
 * - SCORM (window.scormInit/scormBookmark/scormSetScore/scormSetComplete/scormFinish) and xAPI
 *   (window.XAPI.viewed/emit/terminated) host globals are called WHEN PRESENT, no-op otherwise.
 * - Returns the runtime handle { current, screens, byId } the Engage co-review preview wrapper reads;
 *   that wrapper is responsible for preview-only screen-change postMessage emission so SCORM packages
 *   stay free of co-review-only messaging code.
 *
 * Paged navigation (one screen at a time). Standalone-safe: with no host globals it just renders.
 */
(function () {
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }

  // host integration — call a window global only if the host provided it
  function host(name) { var fn = window[name]; if (typeof fn === 'function') { try { return fn.apply(window, Array.prototype.slice.call(arguments, 1)); } catch (_e) {} } }
  function xapi(method, arg) { var x = window.XAPI; if (x && typeof x[method] === 'function') { try { x[method](arg); } catch (_e) {} } }

  // apply our presentation axes (skin × theme); brand TOKENS come from the host brand.css when embedded
  function applyShell() {
    var b = document.body;
    if (!/\bskin-/.test(b.className)) b.classList.add('skin-beacon');
    if (!/\btheme-/.test(b.className)) b.classList.add('theme-htim-primary');
    // When our CSS is bundled (the Engage-embedded build inlines core+richpage+skin into one
    // stylesheet), don't fetch a separate skins/<id>.css — there's no static skins dir there.
    if (window.LH_SKIN_BUNDLED) return;
    var skin = (b.className.match(/skin-([a-z0-9-]+)/) || [])[1] || 'beacon';
    if (!document.getElementById('lh-skin-css')) {
      var l = document.createElement('link'); l.id = 'lh-skin-css'; l.rel = 'stylesheet'; l.href = 'skins/' + skin + '.css'; document.head.appendChild(l);
    }
  }

  // host inlines base64/URLs into media.src for previews + portable packages; logical names pass through
  function resolveImg(src) { return src; }

  // Engage fills framing prose (onScreenText/body) with trusted HTML; render as-is, else wrap plain text.
  function prose(s) { s = String(s == null ? '' : s); return /<(p|ul|ol|li|strong|em|b|i|br|blockquote|h[1-6])\b/i.test(s) ? s : (s ? '<p>' + esc(s).replace(/\n/g, '<br>') + '</p>' : ''); }
  function bullets(arr) { return (arr && arr.length) ? '<ul class="rb-takeaways">' + arr.map(function (t) { return '<li>' + esc(t) + '</li>'; }).join('') + '</ul>' : ''; }

  // Body HTML for the course-level / chapter-transition framing screens that composeOneCourse emits
  // around the rich_page objective pages (shapes verified against the live composed HTIM course).
  function framingBody(s) {
    var t = s.type;
    if (t === 'chapter_open') return '<p class="rb-kicker">Chapter' + (s.chapterNumber ? ' ' + s.chapterNumber : '') + '</p>'
      + '<h2 class="rb-frame-h">' + esc(s.title || '') + '</h2>' + prose(s.onScreenText) + bullets(s.takeaways);
    if (t === 'chapter_close') return '<p class="rb-kicker">Chapter complete</p>'
      + '<h2 class="rb-frame-h">' + esc(s.title || '') + '</h2>' + prose(s.onScreenText) + bullets(s.takeaways)
      + (s.commit ? '<p class="rb-leadin">' + esc(s.commit.label || 'Your commitment') + '</p><textarea class="rb-input" rows="2" data-journal="' + esc(s.commit.journalVar || '') + '" placeholder="Type your commitment…"></textarea>' : '');
    if (t === 'between_chapter') return '<p class="rb-kicker">Next up</p>' + prose(s.onScreenText);
    if (t === 'course_conclusion') return '<h2 class="rb-frame-h">' + esc(s.heading || 'Bringing it all together') + '</h2>' + prose(s.body)
      + (s.callbackHeadline ? '<blockquote class="rb-pullquote">' + esc(s.callbackHeadline) + '</blockquote>' : '')
      + (s.throughLineQuestion ? '<p class="rb-objective"><span>The question we opened with:</span> ' + esc(s.throughLineQuestion) + '</p>' : '') + prose(s.throughLineResolution);
    if (t === 'completion') return '<h2 class="rb-frame-h">Course complete</h2>'
      + (s.certificate && s.certificate.enabled ? '<div class="rb-model"><p class="rb-model-t">' + esc(s.certificate.title || 'Certificate') + '</p><p>Your completion has been recorded.</p></div>' : '<p>Your completion has been recorded.</p>');
    if (t === 'final_assessment') return '<h2 class="rb-frame-h">' + esc(s.title || 'Final assessment') + '</h2>'
      + (s.bank || []).map(function (it, i) {
        var opts = (it.options || []).map(function (o) { return '<button class="rb-opt rb-opt-graded" type="button"><span class="rb-opt-label">' + esc(o.label || o.text) + '</span></button>'; }).join('');
        return '<fieldset class="rb rb-check"><legend class="rb-question">' + (i + 1) + '. ' + esc(it.stem || '') + '</legend><div class="rb-graded">' + opts + '</div></fieldset>';
      }).join('');
    // course-intro types (not in the HTIM course but supported for completeness)
    if (t === 'course_open') return '<p class="rb-kicker">Welcome</p><h2 class="rb-frame-h">' + esc(s.headline || s.title || '') + '</h2>' + prose(s.body)
      + (s.bigIdea ? '<blockquote class="rb-pullquote">' + esc(s.bigIdea) + '</blockquote>' : '') + (s.throughLineQuestion ? '<p class="rb-objective">' + esc(s.throughLineQuestion) + '</p>' : '');
    if (t === 'course_objectives') return '<h2 class="rb-frame-h">' + esc(s.heading || 'By the end of this course, you will be able to:') + '</h2>' + bullets(s.items);
    if (t === 'course_howto') return '<h2 class="rb-frame-h">' + esc(s.heading || 'How this course works') + '</h2>' + prose(s.body);
    if (t === 'course_map') return '<h2 class="rb-frame-h">' + esc(s.heading || "What's ahead") + '</h2>'
      + ((s.chapters || []).length ? '<ol class="rb-steps">' + s.chapters.map(function (ch) { return '<li><div><b>' + esc(ch.label || ch.title || '') + '</b>' + (ch.approxMinutes ? '<p>' + esc(ch.approxMinutes) + ' min</p>' : '') + '</div></li>'; }).join('') + '</ol>' : '');
    return '<p class="rb-screen-title">' + esc(s.title || s.type || '') + '</p>' + prose(s.onScreenText);
  }

  // render a framing screen with the same chrome shell LHRich uses (so styling + nav are consistent)
  function framingFallback(screen, rt) {
    rt.root.innerHTML = '<article class="lh-page lh-richpage"><header class="lh-header">'
      + '<div class="lh-brand"><span class="lh-logo" role="img" aria-label="Logo"></span><span class="lh-brand-text" role="img" aria-label="Logo">🖼️</span></div>'
      + '<div class="lh-chapter">' + esc(rt.chapterTitle || '') + '</div>'
      + '<div class="lh-progress">' + (rt.index + 1) + ' / ' + rt.screens.length + '</div>'
      + '<button class="lh-menu" type="button">Course menu</button></header>'
      + '<main class="lh-rich"><section class="rb rb-frame">' + framingBody(screen) + '</section></main>'
      + '<div class="lh-rich-advance"><button class="lh-cta" type="button">Continue</button></div></article>';
  }

  function wireNav(rt) {
    var last = rt.index >= rt.screens.length - 1;
    var cta = rt.root.querySelector('.lh-cta');
    if (cta) {
      cta.textContent = last ? 'Finish' : 'Continue';
      cta.addEventListener('click', function () { last ? finish(rt) : go(rt, rt.index + 1); });
    }
    if (rt.index > 0) {
      var adv = rt.root.querySelector('.lh-rich-advance');
      if (adv) {
        var back = document.createElement('button'); back.type = 'button'; back.className = 'lh-cta lh-cta-back'; back.textContent = '‹ Back';
        back.addEventListener('click', function () { go(rt, rt.index - 1); });
        adv.insertBefore(back, adv.firstChild);
      }
    }
  }

  function renderScreen(rt) {
    var screen = rt.screens[rt.index] || {};
    if (screen.type === 'rich_page' && window.LHRich) {
      window.LHRich.render({ title: screen.title, blocks: screen.blocks || [] }, rt.root, {
        resolveImg: resolveImg, progressLabel: (rt.index + 1) + ' / ' + rt.screens.length, chapterTitle: rt.chapterTitle,
      });
    } else {
      framingFallback(screen, rt);
    }
    wireNav(rt);
    try { window.scrollTo(0, 0); } catch (_e) {}
    host('scormBookmark', screen.id);   // resume point
    xapi('viewed', screen);             // drop-off funnel
  }

  function go(rt, i) { if (i < 0 || i >= rt.screens.length) return; rt.index = i; rt.current = (rt.screens[i] || {}).id; renderScreen(rt); }

  function finish(rt) { host('scormSetComplete'); xapi('terminated'); host('scormFinish'); }

  window.Course = {
    // returns the runtime handle (current/screens/byId) the Engage preview wrapper reads
    mount: function (rootEl, module) {
      module = module || {};
      applyShell();
      host('scormInit', { mastery: module.masteryScore || 80 });
      var rt = {
        root: rootEl, screens: Array.isArray(module.screens) ? module.screens : [],
        byId: {}, index: 0, current: null, chapterTitle: module.title || '', module: module,
      };
      rt.screens.forEach(function (s) { if (s && s.id) rt.byId[s.id] = s; });
      window.addEventListener('pagehide', function () { xapi('terminated'); host('scormFinish'); }, { once: true });
      go(rt, 0);
      return rt;
    },
  };
})();
