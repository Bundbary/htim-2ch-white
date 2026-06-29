import { assertTrackingEvent } from '../tracking-event.js';
import { callScorm, findScorm12Api, ScormApiError } from '../scorm-api.js';
import { formatScormTime } from '../time.js';

export const SCORM_SUSPEND_DATA_LIMIT_BYTES = 4096;

function utf8Bytes(value) {
  if (typeof Buffer !== 'undefined') return Buffer.byteLength(value, 'utf8');
  return new TextEncoder().encode(value).length;
}

export function serializeResumeForScorm(resume, limitBytes = SCORM_SUSPEND_DATA_LIMIT_BYTES) {
  const serialized = JSON.stringify(resume ?? {});
  const bytes = utf8Bytes(serialized);
  if (bytes > limitBytes) {
    throw new RangeError(`SCORM suspend_data payload ${bytes} bytes exceeds ${limitBytes} byte limit`);
  }
  return { serialized, bytes };
}

function scormInteractionTypeFor(event) {
  if (event.context?.extensions?.scormInteractionType) return event.context.extensions.scormInteractionType;
  const response = event.result?.response;
  if (typeof response === 'number' || (typeof response === 'string' && response.trim() !== '' && Number.isFinite(Number(response)))) return 'numeric';
  return 'fill-in';
}

function scormInteractionResponseFor(event) {
  return event.context?.extensions?.scormResponse ?? event.result?.response;
}

function scormInteractionResultFor(event) {
  if (event.result?.success === true) return 'correct';
  if (event.result?.success === false) return 'wrong';
  return 'neutral';
}

function scormInteractionTimeFor(timestamp) {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return '00:00:00';
  return [date.getUTCHours(), date.getUTCMinutes(), date.getUTCSeconds()]
    .map((part) => String(part).padStart(2, '0'))
    .join(':');
}

export class Scorm12Adapter {
  constructor({ api = null, windowRef = null, autoInitialize = true, suspendDataLimitBytes = SCORM_SUSPEND_DATA_LIMIT_BYTES } = {}) {
    this.api = api;
    this.windowRef = windowRef;
    this.autoInitialize = autoInitialize;
    this.suspendDataLimitBytes = suspendDataLimitBytes;
    this.initialized = false;
    this.finished = false;
    this.events = [];
    this.lastStatus = null;
    this.interactionIndex = 0;
  }

  get name() {
    return 'scorm-1.2';
  }

  resolveApi() {
    if (!this.api) this.api = findScorm12Api(this.windowRef ?? globalThis.window);
    if (!this.api) throw new ScormApiError('SCORM 1.2 API not found');
    return this.api;
  }

  initialize() {
    if (this.initialized) return;
    callScorm(this.resolveApi(), 'LMSInitialize', '');
    this.initialized = true;
  }

  setValue(key, value) {
    if (!this.initialized) {
      if (this.autoInitialize) this.initialize();
      else throw new ScormApiError('SCORM adapter not initialized');
    }
    callScorm(this.resolveApi(), 'LMSSetValue', key, String(value));
  }

  commit() {
    if (!this.initialized) {
      if (this.autoInitialize) this.initialize();
      else throw new ScormApiError('Cannot commit before SCORM initialize');
    }
    callScorm(this.resolveApi(), 'LMSCommit', '');
  }

  finish() {
    if (!this.initialized) {
      if (this.autoInitialize) this.initialize();
      else throw new ScormApiError('Cannot finish before SCORM initialize');
    }
    if (this.finished) return;
    callScorm(this.resolveApi(), 'LMSFinish', '');
    this.finished = true;
  }

  async handle(event) {
    assertTrackingEvent(event);
    if (this.finished) throw new ScormApiError('Cannot handle events after SCORM finish');
    if (this.autoInitialize && !this.initialized) this.initialize();

    this.events.push({ id: event.id, verb: event.verb, sequence: event.sequence });

    if (event.result?.durationSeconds !== undefined) {
      this.setValue('cmi.core.session_time', formatScormTime(event.result.durationSeconds));
    }

    if (event.result?.score?.raw !== undefined || event.verb === 'scored') {
      const raw = event.result?.score?.raw ?? Math.round((event.result?.score?.scaled ?? 0) * 100);
      this.setValue('cmi.core.score.raw', raw);
      if (event.result?.score?.min !== undefined) this.setValue('cmi.core.score.min', event.result.score.min);
      if (event.result?.score?.max !== undefined) this.setValue('cmi.core.score.max', event.result.score.max);
    }

    if (event.verb === 'answered') {
      this.writeInteraction(event);
    }

    const status = this.lessonStatusFor(event);
    if (status) {
      this.lastStatus = status;
      this.setValue('cmi.core.lesson_status', status);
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
      if (event.context.resume.key) this.setValue('cmi.core.lesson_location', event.context.resume.key);
    }

    if (event.verb === 'suspended') {
      this.setValue('cmi.core.exit', 'suspend');
    } else if (event.verb === 'terminated') {
      this.setValue('cmi.core.exit', '');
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
    this.setValue(`${base}.type`, scormInteractionTypeFor(event));
    const response = scormInteractionResponseFor(event);
    if (response !== undefined) this.setValue(`${base}.student_response`, response);
    this.setValue(`${base}.result`, scormInteractionResultFor(event));
    this.setValue(`${base}.time`, scormInteractionTimeFor(event.timestamp));
    if (event.result?.durationSeconds !== undefined) this.setValue(`${base}.latency`, formatScormTime(event.result.durationSeconds));
  }

  affectsCourseCompletion(event) {
    return event.source === 'lifecycle'
      || event.object?.type === 'course'
      || event.context?.extensions?.affectsCompletion === true;
  }

  lessonStatusFor(event) {
    if (!this.affectsCourseCompletion(event)) return null;
    if (event.verb === 'passed') return 'passed';
    if (event.verb === 'failed') return 'failed';
    if ((event.verb === 'completed' || event.result?.completion === true) && ['passed', 'failed'].includes(this.lastStatus)) return null;
    if (event.verb === 'completed') return 'completed';
    if (event.result?.completion === true) return 'completed';
    return null;
  }

  status() {
    return {
      name: this.name,
      initialized: this.initialized,
      finished: this.finished,
      eventsHandled: this.events.length,
      lastStatus: this.lastStatus,
    };
  }
}
