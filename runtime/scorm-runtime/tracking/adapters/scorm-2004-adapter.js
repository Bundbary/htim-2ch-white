import { assertTrackingEvent } from '../tracking-event.js';
import { callScorm, findScorm2004Api, ScormApiError } from '../scorm-api.js';
import { formatIsoDuration } from '../time.js';
import { serializeResumeForScorm } from './scorm-12-adapter.js';

export const SCORM_2004_SUSPEND_DATA_LIMIT_BYTES = 64000;

function scorm2004InteractionTypeFor(event) {
  if (event.context?.extensions?.scormInteractionType) return event.context.extensions.scormInteractionType;
  const response = event.result?.response;
  if (typeof response === 'number' || (typeof response === 'string' && response.trim() !== '' && Number.isFinite(Number(response)))) return 'numeric';
  return 'fill-in';
}

function scorm2004InteractionResponseFor(event) {
  return event.context?.extensions?.scormResponse ?? event.result?.response;
}

function scorm2004InteractionResultFor(event) {
  if (event.result?.success === true) return 'correct';
  if (event.result?.success === false) return 'incorrect';
  return 'neutral';
}

export class Scorm2004Adapter {
  constructor({ api = null, windowRef = null, autoInitialize = true, suspendDataLimitBytes = SCORM_2004_SUSPEND_DATA_LIMIT_BYTES } = {}) {
    this.api = api;
    this.windowRef = windowRef;
    this.autoInitialize = autoInitialize;
    this.suspendDataLimitBytes = suspendDataLimitBytes;
    this.initialized = false;
    this.finished = false;
    this.events = [];
    this.lastCompletionStatus = null;
    this.lastSuccessStatus = null;
    this.interactionIndex = 0;
  }

  get name() {
    return 'scorm-2004';
  }

  resolveApi() {
    if (!this.api) this.api = findScorm2004Api(this.windowRef ?? globalThis.window);
    if (!this.api) throw new ScormApiError('SCORM 2004 API not found');
    return this.api;
  }

  initialize() {
    if (this.initialized) return;
    callScorm(this.resolveApi(), 'Initialize', '');
    this.initialized = true;
  }

  setValue(key, value) {
    if (!this.initialized) {
      if (this.autoInitialize) this.initialize();
      else throw new ScormApiError('SCORM adapter not initialized');
    }
    callScorm(this.resolveApi(), 'SetValue', key, String(value));
  }

  commit() {
    if (!this.initialized) {
      if (this.autoInitialize) this.initialize();
      else throw new ScormApiError('Cannot commit before SCORM initialize');
    }
    callScorm(this.resolveApi(), 'Commit', '');
  }

  finish() {
    if (!this.initialized) {
      if (this.autoInitialize) this.initialize();
      else throw new ScormApiError('Cannot finish before SCORM initialize');
    }
    if (this.finished) return;
    callScorm(this.resolveApi(), 'Terminate', '');
    this.finished = true;
  }

  async handle(event) {
    assertTrackingEvent(event);
    if (this.finished) throw new ScormApiError('Cannot handle events after SCORM finish');
    if (this.autoInitialize && !this.initialized) this.initialize();

    this.events.push({ id: event.id, verb: event.verb, sequence: event.sequence });

    if (event.result?.durationSeconds !== undefined) {
      this.setValue('cmi.session_time', formatIsoDuration(event.result.durationSeconds));
    }

    if (event.result?.score || event.verb === 'scored') {
      const score = event.result?.score ?? {};
      if (score.raw !== undefined) this.setValue('cmi.score.raw', score.raw);
      if (score.min !== undefined) this.setValue('cmi.score.min', score.min);
      if (score.max !== undefined) this.setValue('cmi.score.max', score.max);
      if (score.scaled !== undefined) this.setValue('cmi.score.scaled', score.scaled);
    }

    if (event.verb === 'answered') {
      this.writeInteraction(event);
    }

    const completionStatus = this.completionStatusFor(event);
    if (completionStatus) {
      this.lastCompletionStatus = completionStatus;
      this.setValue('cmi.completion_status', completionStatus);
    }

    const successStatus = this.successStatusFor(event);
    if (successStatus) {
      this.lastSuccessStatus = successStatus;
      this.setValue('cmi.success_status', successStatus);
    }

    if (event.context.resume) {
      const { serialized } = serializeResumeForScorm({
        registration: event.context.registration,
        key: event.context.resume.key,
        state: event.context.resume.state,
        eventId: event.id,
        sequence: event.sequence,
      }, this.suspendDataLimitBytes);
      this.setValue('cmi.suspend_data', serialized);
      if (event.context.resume.key) this.setValue('cmi.location', event.context.resume.key);
    }

    if (event.verb === 'suspended') {
      this.setValue('cmi.exit', 'suspend');
    } else if (event.verb === 'terminated') {
      this.setValue('cmi.exit', 'normal');
    }

    if (event.verb === 'terminated') {
      this.commit();
      this.finish();
    } else if (['progressed', 'answered', 'scored', 'completed', 'passed', 'failed', 'suspended'].includes(event.verb)) {
      this.commit();
    }
  }

  writeInteraction(event) {
    const index = this.interactionIndex;
    this.interactionIndex += 1;
    const base = `cmi.interactions.${index}`;
    this.setValue(`${base}.id`, event.object.id);
    this.setValue(`${base}.type`, scorm2004InteractionTypeFor(event));
    const response = scorm2004InteractionResponseFor(event);
    if (response !== undefined) this.setValue(`${base}.learner_response`, response);
    this.setValue(`${base}.result`, scorm2004InteractionResultFor(event));
    this.setValue(`${base}.timestamp`, event.timestamp);
    if (event.result?.durationSeconds !== undefined) this.setValue(`${base}.latency`, formatIsoDuration(event.result.durationSeconds));
  }

  affectsCourseCompletion(event) {
    return event.source === 'lifecycle'
      || event.object?.type === 'course'
      || event.context?.extensions?.affectsCompletion === true;
  }

  completionStatusFor(event) {
    if (!this.affectsCourseCompletion(event)) return null;
    if (event.verb === 'completed' || event.verb === 'passed' || event.verb === 'failed' || event.result?.completion === true) return 'completed';
    if (event.result?.completion === false) return 'incomplete';
    return null;
  }

  successStatusFor(event) {
    if (!this.affectsCourseCompletion(event)) return null;
    if (event.verb === 'passed' || event.result?.success === true) return 'passed';
    if (event.verb === 'failed' || event.result?.success === false) return 'failed';
    return null;
  }

  status() {
    return {
      name: this.name,
      initialized: this.initialized,
      finished: this.finished,
      eventsHandled: this.events.length,
      lastCompletionStatus: this.lastCompletionStatus,
      lastSuccessStatus: this.lastSuccessStatus,
    };
  }
}
