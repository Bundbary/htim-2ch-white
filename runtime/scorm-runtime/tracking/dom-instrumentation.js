import { assertTrackingEvent } from './tracking-event.js';

function parseBoolean(value) {
  if (value === undefined) return undefined;
  if (value === 'true') return true;
  if (value === 'false') return false;
  return undefined;
}

function parseNumber(value) {
  if (value === undefined || value === '') return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function defaultEventId({ registration, source, verb, objectId, sequence }) {
  return `${registration}:${source}:${verb}:${objectId}:${sequence}`;
}

export function eventFromTrackedNode(node, options = {}) {
  if (!node?.dataset) throw new TypeError('tracked node with dataset is required');

  const sequence = typeof options.sequence === 'function' ? options.sequence() : options.sequence;
  const context = typeof options.context === 'function'
    ? options.context(node)
    : typeof options.getContext === 'function'
      ? options.getContext(node)
      : options.context;
  if (!context) throw new TypeError('tracking context is required');

  const dataset = node.dataset;
  const source = dataset.trackSource || 'interaction';
  const objectId = dataset.trackObjectId || dataset.trackId;
  const score = {};
  const raw = parseNumber(dataset.trackScoreRaw);
  const min = parseNumber(dataset.trackScoreMin);
  const max = parseNumber(dataset.trackScoreMax);
  const scaled = parseNumber(dataset.trackScoreScaled);
  if (raw !== undefined) score.raw = raw;
  if (min !== undefined) score.min = min;
  if (max !== undefined) score.max = max;
  if (scaled !== undefined) score.scaled = scaled;

  const result = {};
  const success = parseBoolean(dataset.trackSuccess);
  const completion = parseBoolean(dataset.trackCompletion);
  const durationSeconds = parseNumber(dataset.trackDurationSeconds)
    ?? (typeof options.durationSeconds === 'function' ? options.durationSeconds(node) : undefined);
  if (dataset.trackResponse !== undefined) result.response = dataset.trackResponse;
  if (dataset.trackUseValueAsResponse === 'true' && node.value !== undefined) result.response = String(node.value);
  if (success !== undefined) result.success = success;
  if (completion !== undefined) result.completion = completion;
  if (Object.keys(score).length) result.score = score;
  if (durationSeconds !== undefined) result.durationSeconds = durationSeconds;

  const affectsCompletion = parseBoolean(dataset.trackAffectsCompletion);
  const scormExtensions = {
    ...(dataset.trackScormInteractionType ? { scormInteractionType: dataset.trackScormInteractionType } : {}),
    ...(dataset.trackScormResponse !== undefined ? { scormResponse: dataset.trackScormResponse } : {}),
  };
  const event = {
    id: dataset.trackEventId || defaultEventId({
      registration: context.registration,
      source,
      verb: dataset.trackVerb,
      objectId,
      sequence,
    }),
    sequence,
    verb: dataset.trackVerb,
    object: {
      id: objectId,
      type: dataset.trackObjectType || 'resource',
      ...(dataset.trackObjectName ? { name: dataset.trackObjectName } : {}),
    },
    ...(Object.keys(result).length ? { result } : {}),
    context: {
      ...context,
      ...(affectsCompletion !== undefined || Object.keys(scormExtensions).length
        ? { extensions: { ...(context.extensions ?? {}), ...(affectsCompletion !== undefined ? { affectsCompletion } : {}), ...scormExtensions } }
        : {}),
      ...(dataset.trackResumeKey || dataset.trackResumeState
        ? {
            resume: {
              ...(dataset.trackResumeKey ? { key: dataset.trackResumeKey } : {}),
              ...(dataset.trackResumeState ? { state: safeJson(dataset.trackResumeState) } : {}),
            },
          }
        : {}),
    },
    source,
    timestamp: typeof options.now === 'function' ? options.now() : new Date().toISOString(),
  };

  return assertTrackingEvent(event);
}

function safeJson(value) {
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

export function installDomTracking({ windowRef = globalThis.window, tracker, getContext, sequence, now, durationSeconds, debounceMs = 250 } = {}) {
  if (!windowRef?.addEventListener) throw new TypeError('windowRef with addEventListener is required');
  if (!tracker?.emit) throw new TypeError('tracker with emit(event) is required');

  let localSequence = 0;
  const nextSequence = typeof sequence === 'function'
    ? sequence
    : () => {
        localSequence += 1;
        return localSequence;
      };

  const recentEmissions = new Map();

  const handleDomEvent = async (domEvent) => {
    const node = domEvent?.target?.closest?.('[data-track]');
    if (!node) return;
    const debounceKey = `${domEvent.type}:${node.dataset.trackObjectId || node.dataset.trackId || ''}:${node.value ?? node.dataset.trackResponse ?? ''}`;
    const nowMs = Date.now();
    const lastMs = recentEmissions.get(debounceKey) ?? 0;
    if (debounceMs > 0 && nowMs - lastMs < debounceMs) return;
    recentEmissions.set(debounceKey, nowMs);
    const trackingEvent = eventFromTrackedNode(node, {
      getContext,
      sequence: nextSequence,
      now,
      durationSeconds,
    });
    await tracker.emit(trackingEvent);
  };

  windowRef.addEventListener('click', handleDomEvent);
  windowRef.addEventListener('change', handleDomEvent);
  return () => {
    windowRef.removeEventListener('click', handleDomEvent);
    windowRef.removeEventListener('change', handleDomEvent);
  };
}
