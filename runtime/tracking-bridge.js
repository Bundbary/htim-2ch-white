/*
 * LH course — tracking bridge (yoga2, producer side 5a/5b/5c). Emits lifecycle TrackingEvents
 * through the EXISTING tracking seam (scorm-runtime/src/tracking) — does not reimplement it.
 *
 * Mapping (consensus / tracking-interface-v5): page → object.type "scene" + context.sceneId.
 * id = crypto.randomUUID() (v5 §2); sequence = per-registration monotonic. Verbs are the locked
 * 15-verb vocabulary only. Navigation rides the lifecycle path (experienced/progressed), not a click.
 */
import {
  Tracker, ScormAdapter, XapiAdapter, MemoryXapiQueue,
  findScorm12Api, findScorm2004Api, parseXapiLaunch, makeFetchXapiSender
} from './scorm-runtime/index.js';

const registration = (crypto.randomUUID ? crypto.randomUUID() : `reg-${Date.now()}`);
let sequence = 0;

const tracker = new Tracker();

// Console/buffer adapter — the in-memory buffer is always kept (window.LHTracker.log());
// console output is gated behind window.LH_DEBUG so delivered builds stay silent.
const buffer = [];
tracker.register({
  name: 'console',
  handle: (e) => { buffer.push(e); if (window.LH_DEBUG) { try { console.debug('[track]', e.sequence, e.verb, e.object.type, e.object.id); } catch (_x) {} } return { ok: true }; }
});

// Real adapters when their runtime is present (no-op locally without an LMS/LRS).
let lmsConnected = false;
try {
  if (findScorm12Api() || findScorm2004Api()) { tracker.register(new ScormAdapter({ windowRef: window })); lmsConnected = true; }
} catch (_e) { /* no SCORM API */ }
try {
  const launch = parseXapiLaunch(location.search);
  if (launch && launch.endpoint && launch.statementsUrl) {
    tracker.register(new XapiAdapter({
      actor: launch.actor, queue: new MemoryXapiQueue({ sender: makeFetchXapiSender({ statementsUrl: launch.statementsUrl, auth: launch.auth }) })
    }));
    lmsConnected = true;
  }
} catch (_e) { /* no xAPI launch */ }
// No LMS to talk to (e.g. previewing, or no SCORM/xAPI host): log it; events still buffer locally.
if (!lmsConnected) { try { console.info('[lh-course] No LMS detected (SCORM/xAPI) — tracking events are buffered locally only.'); } catch (_e) {} }

function build(verb, object, source, context, result) {
  const ev = {
    id: (crypto.randomUUID ? crypto.randomUUID() : `${registration}-${sequence + 1}`),
    sequence: ++sequence,
    verb,
    object,
    context: Object.assign({ registration }, context),
    source,
    timestamp: new Date().toISOString()
  };
  if (result) ev.result = result;
  return ev;
}

function emit(verb, objectType, objectId, ctx, opts = {}) {
  const context = { courseId: ctx.courseId, chapterId: ctx.chapterId, sceneId: ctx.sceneId };
  return tracker.emit(build(verb, { id: objectId, type: objectType, name: opts.name }, opts.source || 'lifecycle', context, opts.result));
}

let courseInitialized = false;
let courseTerminated = false;

window.LHTracker = {
  registration,
  // course lifecycle (once)
  courseStart(courseId) { if (courseInitialized) return; courseInitialized = true; return emit('initialized', 'course', courseId, { courseId, chapterId: courseId, sceneId: courseId }); },
  // page reached — the "navigation occurred" lifecycle event (page→scene)
  pageExperienced(ctx, name) { return emit('experienced', 'scene', ctx.sceneId, ctx, { name }); },
  // forward progress
  progressed(ctx, name) { return emit('progressed', 'scene', ctx.sceneId, ctx, { name }); },
  // learner answered a practice/decision interaction on a scene
  answered(ctx, name, correct) { return emit('answered', 'scene', ctx.sceneId, ctx, { name, source: 'interaction', result: { success: !!correct } }); },
  completed(courseId) { return emit('completed', 'course', courseId, { courseId, chapterId: courseId, sceneId: courseId }, { result: { completion: true } }); },
  // session close → adapter calls LMSFinish / Terminate (SCORM) and closes the SCO. Fire ONCE, last,
  // on pagehide (boot.js) — mirrors engage-mount.js. Must be the final event (adapter rejects post-finish).
  terminate(courseId) { if (courseTerminated) return; courseTerminated = true; return emit('terminated', 'course', courseId, { courseId, chapterId: courseId, sceneId: courseId }); },

  // ---- assessment lifecycle (roundtable v7 §18.C) ----
  // The assessment module emits high-level INTENT through the runtime's emitTracking hook; the producer
  // stamps the canonical TrackingEvent (id/sequence/registration/context) so the module never learns id
  // or sequence policy. intent = { verb, object:{type,id,name?}, result?, source?, affectsCompletion? }.
  // affectsCompletion → context.extensions.affectsCompletion (the 5d/5e adapters use it to write SCORM 1.2
  // lesson_status passed|failed, not merely completed — SCORM 1.2 has one lesson_status slot).
  assessmentEvent(intent, ctx) {
    const context = { courseId: ctx.courseId, chapterId: ctx.chapterId, sceneId: ctx.sceneId };
    // Forward adapter hints from the intent into context.extensions (F2): affectsCompletion (SCORM 1.2
    // pass/fail) + scormInteractionType (e.g. 'choice' for MC, so the adapter writes the right interaction
    // type instead of the fill-in fallback). The engine supplies the values; the producer just passes them.
    const ext = Object.assign({}, intent.extensions);
    if (intent.affectsCompletion) ext.affectsCompletion = true;
    if (intent.scormInteractionType) ext.scormInteractionType = intent.scormInteractionType;
    if (Object.keys(ext).length) context.extensions = ext;
    return tracker.emit(build(intent.verb, Object.assign({ type: 'quiz' }, intent.object || {}),
      intent.source || 'interaction', context, intent.result)); // source ∈ interaction|lifecycle|media
  },
  // convenience wrappers (used by the shared fixture + direct callers; same canonical stamping)
  assessmentAttempted(ctx, id, name) { return this.assessmentEvent({ verb: 'attempted', object: { type: 'quiz', id, name } }, ctx); },
  assessmentAnswered(ctx, q) { return this.assessmentEvent({ verb: 'answered', object: { type: 'interaction', id: q.id, name: q.name }, result: { success: !!q.correct, response: q.response } }, ctx); },
  assessmentScored(ctx, id, name, score) { return this.assessmentEvent({ verb: 'scored', object: { type: 'quiz', id, name }, result: { score } }, ctx); },
  assessmentPassed(ctx, id, name) { return this.assessmentEvent({ verb: 'passed', object: { type: 'quiz', id, name }, result: { success: true }, affectsCompletion: true }, ctx); },
  assessmentFailed(ctx, id, name) { return this.assessmentEvent({ verb: 'failed', object: { type: 'quiz', id, name }, result: { success: false }, affectsCompletion: true }, ctx); },
  assessmentCompleted(ctx, id, name) { return this.assessmentEvent({ verb: 'completed', object: { type: 'quiz', id, name }, result: { completion: true }, affectsCompletion: true }, ctx); },
  log() { return buffer.slice(); }
};

try { window.dispatchEvent(new Event('lh-tracker-ready')); } catch (_e) {}
