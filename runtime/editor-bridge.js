/*
 * LH course — editor bridge (AUTHORING PROFILE ONLY; learner build omits this file).
 * Owns ALL postMessage traffic. Translates LH_EDITOR_COMMAND -> the formal runtime seam API on
 * window.LHCourse, and forwards runtime events out as LH_RENDERER_EVENT. Protocol: lh-control-v1.
 *
 * The bridge calls ONLY these runtime API functions (the seam contract — see EDITOR-SEAM.md):
 *   getSnapshot() applyPatch(patch) gotoPage(id) resetState()
 *   exportNormalized() validateNormalized(obj) applyNormalized(obj)
 *   subscribeRendererEvents(fn) setEditorSession(id)
 */
(function () {
  const PROTOCOL = 'lh-control-v1';

  function api() { return window.LHCourse; }

  function post(target, origin, event, extra) {
    try {
      target.postMessage(Object.assign({
        type: 'LH_RENDERER_EVENT', protocol: PROTOCOL, event,
        sessionId: (api() && api().S && api().S.editorSession) || undefined
      }, extra || {}), origin || '*');
    } catch (_e) {}
  }
  // unsolicited events (READY/RENDERED on internal renders) go to the embedding parent
  function postToParent(event, extra) {
    if (window.parent && window.parent !== window) post(window.parent, '*', event, extra);
  }

  function wrapSnap() { return { snapshot: api().getSnapshot() }; }

  window.addEventListener('message', (e) => {
    const C = api(); if (!C) return;
    const msg = e.data;
    if (!msg || msg.type !== 'LH_EDITOR_COMMAND') return;
    if (e.origin && e.origin !== location.origin) return;          // dev: same-origin editor only
    if (msg.protocol && msg.protocol !== PROTOCOL) {
      post(e.source, e.origin, 'ERROR', { message: `protocol mismatch: ${msg.protocol}`, requestId: msg.requestId });
      return;
    }
    const reqId = msg.requestId ? { requestId: msg.requestId } : {};
    try {
      switch (msg.command) {
        case 'HELLO_EDITOR':
          C.setEditorSession(msg.sessionId);
          post(e.source, e.origin, 'READY', Object.assign({ sessionId: msg.sessionId, capabilities: ['patch-state', 'request-state', 'export-json', 'diagnostics'] }, reqId, wrapSnap()));
          break;
        case 'GET_STATE':
          post(e.source, e.origin, 'STATE_SNAPSHOT', Object.assign({ state: C.exportNormalized() }, reqId, wrapSnap()));
          break;
        case 'PATCH_COURSE_STATE': {
          const r = C.applyPatch(msg.patch || {});
          post(e.source, e.origin, 'STATE_UPDATED', Object.assign({ dirty: r.dirty }, reqId, { snapshot: r.snapshot }));
          break;
        }
        case 'GOTO_PAGE': {
          C.gotoPage(msg.pageId);
          post(e.source, e.origin, 'STATE_UPDATED', Object.assign({}, reqId, wrapSnap()));
          break;
        }
        case 'EXPORT_JSON':
          post(e.source, e.origin, 'EXPORT_READY', Object.assign({ json: C.exportNormalized() }, reqId));
          break;
        case 'VALIDATE_STATE': {
          const v = C.validateNormalized(msg.state || msg.json);
          post(e.source, e.origin, 'VALIDATION_RESULT', Object.assign({ ok: v.ok, errors: v.errors }, reqId));
          break;
        }
        case 'APPLY_JSON_TEXT': {
          let parsed, perr;
          try { parsed = typeof msg.json === 'string' ? JSON.parse(msg.json) : msg.json; } catch (err) { perr = String(err.message || err); }
          if (perr) { post(e.source, e.origin, 'VALIDATION_RESULT', Object.assign({ ok: false, errors: ['parse: ' + perr] }, reqId)); break; }
          const res = C.applyNormalized(parsed);
          post(e.source, e.origin, res.ok ? 'STATE_UPDATED' : 'VALIDATION_RESULT', Object.assign({ ok: res.ok, errors: res.errors, dirty: C.S.dirty }, reqId, res.ok ? wrapSnap() : {}));
          break;
        }
        case 'RESET_STATE': {
          const snap = C.resetState();
          post(e.source, e.origin, 'STATE_UPDATED', Object.assign({ dirty: false }, reqId, { snapshot: snap }));
          break;
        }
        default:
          post(e.source, e.origin, 'ERROR', Object.assign({ message: `unknown command ${msg.command}` }, reqId));
      }
    } catch (err) {
      post(e.source, e.origin, 'ERROR', Object.assign({ message: String(err && err.message || err) }, reqId));
    }
  });

  // forward internal runtime events (READY at boot, RENDERED on every render) to the parent
  function attach() {
    const C = api();
    if (!C || !C.subscribeRendererEvents) { setTimeout(attach, 100); return; }
    C.subscribeRendererEvents((event, extra) => postToParent(event, extra));
  }
  attach();
})();
