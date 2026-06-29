import { assertTrackingEvent } from '../tracking-event.js';
import { formatIsoDuration } from '../time.js';
import { MemoryXapiQueue } from '../xapi-queue.js';

const EXTENSION_BASE_IRI = 'https://sdi-clarity.example/xapi/extensions/';
const EVENT_ID_EXTENSION = `${EXTENSION_BASE_IRI}trackingEventId`;

function isAbsoluteIri(value) {
  return /^[a-z][a-z0-9+.-]*:/i.test(value);
}

export function normalizeXapiExtensions(extensions = {}) {
  return Object.fromEntries(
    Object.entries(extensions).map(([key, value]) => [
      isAbsoluteIri(key) ? key : `${EXTENSION_BASE_IRI}${encodeURIComponent(key)}`,
      value,
    ]),
  );
}

function fnv1a32(input) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

export function eventIdToUuid(eventId) {
  const source = String(eventId);
  const hex = [0, 1, 2, 3].map((salt) => fnv1a32(`${salt}:${source}`).toString(16).padStart(8, '0')).join('');
  const versioned = `${hex.slice(0, 12)}5${hex.slice(13, 16)}8${hex.slice(17)}`;
  return `${versioned.slice(0, 8)}-${versioned.slice(8, 12)}-${versioned.slice(12, 16)}-${versioned.slice(16, 20)}-${versioned.slice(20, 32)}`;
}

const VERB_IRIS = Object.freeze({
  started: 'http://adlnet.gov/expapi/verbs/launched',
  initialized: 'http://adlnet.gov/expapi/verbs/initialized',
  attempted: 'http://adlnet.gov/expapi/verbs/attempted',
  experienced: 'http://adlnet.gov/expapi/verbs/experienced',
  answered: 'http://adlnet.gov/expapi/verbs/answered',
  completed: 'http://adlnet.gov/expapi/verbs/completed',
  passed: 'http://adlnet.gov/expapi/verbs/passed',
  failed: 'http://adlnet.gov/expapi/verbs/failed',
  scored: 'http://adlnet.gov/expapi/verbs/scored',
  played: 'https://w3id.org/xapi/video/verbs/played',
  paused: 'https://w3id.org/xapi/video/verbs/paused',
  seeked: 'https://w3id.org/xapi/video/verbs/seeked',
  progressed: 'http://adlnet.gov/expapi/verbs/progressed',
  suspended: 'http://adlnet.gov/expapi/verbs/suspended',
  terminated: 'http://adlnet.gov/expapi/verbs/terminated',
});

export function eventToXapiStatement(event, {
  actor,
  authority = undefined,
  activityBaseIri = 'https://sdi-clarity.example/htim',
  courseActivityIri = activityBaseIri,
  useCourseActivityForCourseCompletion = true,
} = {}) {
  assertTrackingEvent(event);
  if (!actor) throw new TypeError('xAPI actor is required by adapter config');

  const isRootCourseCompletion = useCourseActivityForCourseCompletion
    && event.verb === 'completed'
    && event.object.type === 'course'
    && event.result?.completion === true;
  const objectId = isRootCourseCompletion
    ? courseActivityIri
    : event.object.id.startsWith('http')
      ? event.object.id
      : `${activityBaseIri}/${event.object.id}`;
  const objectType = isRootCourseCompletion
    ? 'http://adlnet.gov/expapi/activities/course'
    : `https://sdi-clarity.example/xapi/activity-types/${event.object.type}`;

  const statement = {
    id: eventIdToUuid(event.id),
    actor,
    verb: {
      id: VERB_IRIS[event.verb],
      display: { 'en-US': event.verb },
    },
    object: {
      id: objectId,
      definition: {
        type: objectType,
        name: event.object.name ? { 'en-US': event.object.name } : undefined,
      },
    },
    context: {
      registration: event.context.registration,
      contextActivities: {
        parent: [{ id: `${activityBaseIri}/${event.context.chapterId}` }],
        grouping: [{ id: courseActivityIri }],
      },
      extensions: {
        'https://sdi-clarity.example/xapi/extensions/sceneId': event.context.sceneId,
        'https://sdi-clarity.example/xapi/extensions/source': event.source,
        'https://sdi-clarity.example/xapi/extensions/sequence': event.sequence,
        [EVENT_ID_EXTENSION]: event.id,
        ...normalizeXapiExtensions(event.context.extensions ?? {}),
      },
    },
    timestamp: event.timestamp,
  };

  if (authority) statement.authority = authority;

  if (event.result) {
    statement.result = {};
    if (event.result.success !== undefined) statement.result.success = event.result.success;
    if (event.result.completion !== undefined) statement.result.completion = event.result.completion;
    if (event.result.score) statement.result.score = { ...event.result.score };
    if (event.result.response !== undefined) statement.result.response = event.result.response;
    if (event.result.durationSeconds !== undefined) statement.result.duration = formatIsoDuration(event.result.durationSeconds);
  }

  return statement;
}

export class XapiAdapter {
  constructor({
    actor,
    authority = undefined,
    activityBaseIri = 'https://sdi-clarity.example/htim',
    courseActivityIri = activityBaseIri,
    queue = null,
    autoDrain = false,
    useCourseActivityForCourseCompletion = true,
  } = {}) {
    this.actor = actor;
    this.authority = authority;
    this.activityBaseIri = activityBaseIri;
    this.courseActivityIri = courseActivityIri;
    this.queue = queue ?? new MemoryXapiQueue();
    this.autoDrain = autoDrain;
    this.useCourseActivityForCourseCompletion = useCourseActivityForCourseCompletion;
    this.statementsQueued = 0;
  }

  get name() {
    return 'xapi';
  }

  async handle(event) {
    const statement = eventToXapiStatement(event, {
      actor: this.actor,
      authority: this.authority,
      activityBaseIri: this.activityBaseIri,
      courseActivityIri: this.courseActivityIri,
      useCourseActivityForCourseCompletion: this.useCourseActivityForCourseCompletion,
    });
    const result = this.queue.enqueue(statement);
    if (result.enqueued) this.statementsQueued += 1;
    if (this.autoDrain) return { ...result, drainResults: await this.queue.drain() };
    return result;
  }

  async drain() {
    return this.queue.drain();
  }

  status() {
    return { name: this.name, statementsQueued: this.statementsQueued, queue: this.queue.status() };
  }
}
