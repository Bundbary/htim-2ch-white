/* coreview-bridge.js — preview-only screen-anchor seam (preview=edit §B / co-review).
 *
 * When our course is embedded in Engage's co-review iframe, the comment sidebar anchors comments to the
 * CURRENT screen by listening for this exact message (yoga1's contract, engage-coreview-iframe-contract):
 *
 *   window.parent.postMessage({ type:'courseware:screen', screenId, screenIndex, screenTitle?, blockIndex? }, '*')
 *
 * This is a clean LOCAL ADAPTER (yoga1's refinement): the sidebar reads this stable SEAM, never our runtime's
 * internal object shape — so it can't break when the runtime changes. boot.js stays postMessage-free by design;
 * this bridge subscribes to the formal LHCourse render events and emits.
 *
 * PREVIEW / AUTHORING ONLY — the build STRIPS this from the learner/SCORM package (a delivered SCO must NOT
 * carry preview messaging; Engage's tests assert SCORM output has no `courseware:screen`). It also no-ops
 * entirely unless embedded (window.parent !== window).
 */
(function () {
  if (typeof window === 'undefined' || window.parent === window) return; // only when embedded in a parent frame
  function start() {
    var C = window.LHCourse;
    if (!C || !C.subscribeRendererEvents || !C.getSnapshot) { setTimeout(start, 50); return; }
    var last;
    function emit() {
      try {
        var snap = C.getSnapshot() || {};
        if (snap.pageId === last) return;                 // only on actual screen change
        last = snap.pageId;
        var title;
        try { var ps = C.getPages && C.getPages(); if (ps && ps[snap.index]) title = ps[snap.index].title; } catch (_e) {}
        window.parent.postMessage({
          type: 'courseware:screen',
          screenId: snap.pageId || null,
          screenIndex: (typeof snap.index === 'number' ? snap.index : 0),
          screenTitle: title || undefined,
          blockIndex: null
        }, '*');
      } catch (_e) {}
    }
    C.subscribeRendererEvents(function (ev) { if (ev === 'RENDERED' || ev === 'STATE_UPDATED') emit(); });
    emit(); // initial screen on load
  }
  start();
})();
