export const TRACKING_VERBS = Object.freeze([
  'started',
  'initialized',
  'attempted',
  'experienced',
  'answered',
  'completed',
  'passed',
  'failed',
  'scored',
  'played',
  'paused',
  'seeked',
  'progressed',
  'suspended',
  'terminated',
]);

export const TRACKING_OBJECT_TYPES = Object.freeze([
  'course',
  'chapter',
  'scene',
  'interaction',
  'quiz',
  'video',
  'audio',
  'resource',
]);

export const TRACKING_SOURCES = Object.freeze(['interaction', 'lifecycle', 'media']);

const verbSet = new Set(TRACKING_VERBS);
const objectTypeSet = new Set(TRACKING_OBJECT_TYPES);
const sourceSet = new Set(TRACKING_SOURCES);

export function validateTrackingEvent(event) {
  const errors = [];

  if (!event || typeof event !== 'object') errors.push('event must be an object');
  if (!event?.id || typeof event.id !== 'string') errors.push('id is required');
  if (!Number.isInteger(event?.sequence) || event.sequence < 0) errors.push('sequence must be a non-negative integer');
  if (!verbSet.has(event?.verb)) errors.push(`verb must be one of: ${TRACKING_VERBS.join(', ')}`);
  if (!event?.object?.id || typeof event.object.id !== 'string') errors.push('object.id is required');
  if (!objectTypeSet.has(event?.object?.type)) errors.push(`object.type must be one of: ${TRACKING_OBJECT_TYPES.join(', ')}`);
  if (!event?.context?.courseId) errors.push('context.courseId is required');
  if (!event?.context?.chapterId) errors.push('context.chapterId is required');
  if (!event?.context?.sceneId) errors.push('context.sceneId is required');
  if (!event?.context?.registration) errors.push('context.registration is required');
  if (!sourceSet.has(event?.source)) errors.push(`source must be one of: ${TRACKING_SOURCES.join(', ')}`);
  if (!event?.timestamp || Number.isNaN(Date.parse(event.timestamp))) errors.push('timestamp must be ISO-8601 parseable');

  const score = event?.result?.score;
  if (score?.scaled !== undefined && (typeof score.scaled !== 'number' || score.scaled < -1 || score.scaled > 1)) {
    errors.push('result.score.scaled must be a number in [-1, 1]');
  }
  if (event?.result?.durationSeconds !== undefined && (!Number.isFinite(event.result.durationSeconds) || event.result.durationSeconds < 0)) {
    errors.push('result.durationSeconds must be a non-negative number');
  }

  return { ok: errors.length === 0, errors };
}

export function assertTrackingEvent(event) {
  const result = validateTrackingEvent(event);
  if (!result.ok) {
    throw new TypeError(`Invalid TrackingEvent: ${result.errors.join('; ')}`);
  }
  return event;
}
