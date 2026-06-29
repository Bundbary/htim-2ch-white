export const RESUME_STATE_VERSION = 1;
export const DEFAULT_RESUME_STATE_ID = 'scorm-xapi-runtime-test-resume';

function nowIso() {
  return new Date().toISOString();
}

function clone(value) {
  return value == null ? value : JSON.parse(JSON.stringify(value));
}

function scoreValue(score) {
  if (!score) return undefined;
  if (typeof score.scaled === 'number') return Math.round(score.scaled * 100);
  if (typeof score.raw === 'number') return score.raw;
  return undefined;
}

function statusForEvent(event) {
  if (event.result?.success === true) return 'passed';
  if (event.result?.success === false) return 'failed';
  if (event.result?.completion === true || event.verb === 'completed') return 'completed';
  if (event.verb === 'progressed' || event.verb === 'started') return 'recorded';
  return 'recorded';
}

export function createResumeState(overrides = {}) {
  return {
    version: RESUME_STATE_VERSION,
    updatedAt: nowIso(),
    location: '',
    progress: 0,
    score: null,
    totalTimeSeconds: 0,
    passCount: 0,
    failCount: 0,
    tests: [],
    lastEvents: [],
    ...clone(overrides),
  };
}

export function normalizeResumeState(value) {
  if (!value || typeof value !== 'object') return createResumeState();
  const state = createResumeState(value);
  state.tests = Array.isArray(value.tests) ? value.tests.map((item) => ({ ...item })) : [];
  state.lastEvents = Array.isArray(value.lastEvents) ? value.lastEvents.slice(-8).map((item) => ({ ...item })) : [];
  const summary = summarizeResumeState(state);
  state.passCount = summary.passCount;
  state.failCount = summary.failCount;
  return state;
}

export function parseResumeState(serialized) {
  if (!serialized || typeof serialized !== 'string') return createResumeState();
  try {
    return normalizeResumeState(JSON.parse(serialized));
  } catch {
    return createResumeState({ parseError: true, raw: serialized.slice(0, 500) });
  }
}

export function serializeResumeState(state) {
  return JSON.stringify(normalizeResumeState(state));
}

export function summarizeResumeState(state) {
  const tests = Array.isArray(state?.tests) ? state.tests : [];
  return tests.reduce((summary, test) => {
    if (test.status === 'passed') summary.passCount += 1;
    if (test.status === 'failed') summary.failCount += 1;
    return summary;
  }, { passCount: 0, failCount: 0 });
}

export function updateResumeStateFromEvent(previousState, event) {
  const state = normalizeResumeState(previousState);
  const key = event.context?.resume?.key || event.object?.id || event.id;
  const updatedAt = event.timestamp || nowIso();
  const resultScore = scoreValue(event.result?.score);
  const item = {
    id: key,
    objectId: event.object?.id,
    name: event.object?.name || event.object?.id || key,
    verb: event.verb,
    status: statusForEvent(event),
    score: resultScore,
    response: event.result?.response,
    timestamp: updatedAt,
  };

  const existingIndex = state.tests.findIndex((test) => test.id === key);
  if (existingIndex >= 0) state.tests[existingIndex] = { ...state.tests[existingIndex], ...item };
  else state.tests.push(item);

  if (event.context?.resume?.key) state.location = event.context.resume.key;
  if (event.verb === 'progressed') state.progress = Math.max(state.progress || 0, 0.5);
  if (event.result?.completion === true || event.verb === 'completed') state.progress = 1;
  if (resultScore !== undefined) state.score = resultScore;
  if (typeof event.result?.durationSeconds === 'number') state.totalTimeSeconds = Math.max(state.totalTimeSeconds || 0, event.result.durationSeconds);
  state.updatedAt = updatedAt;
  state.lastEvents = [
    ...(state.lastEvents || []),
    { id: event.id, verb: event.verb, objectId: event.object?.id, durationSeconds: event.result?.durationSeconds, timestamp: updatedAt },
  ].slice(-8);

  return normalizeResumeState(state);
}

export function makeLocalStorageResumeStore({ storageKey = DEFAULT_RESUME_STATE_ID, storage = globalThis.localStorage } = {}) {
  return {
    label: 'localStorage fallback',
    async get() {
      return parseResumeState(storage?.getItem(storageKey));
    },
    async put(state) {
      storage?.setItem(storageKey, serializeResumeState(state));
      return { ok: true, target: storageKey };
    },
  };
}

export function makeScorm12ResumeStore({ api, key = 'cmi.suspend_data', locationKey = 'cmi.core.lesson_location' } = {}) {
  return {
    label: 'SCORM cmi.suspend_data',
    async get() {
      const serialized = api?.LMSGetValue ? api.LMSGetValue(key) : '';
      const state = parseResumeState(serialized);
      if (!state.location && api?.LMSGetValue) state.location = api.LMSGetValue(locationKey) || '';
      return state;
    },
    async put(state) {
      const normalized = normalizeResumeState(state);
      const serialized = serializeResumeState(normalized);
      const suspendOk = api?.LMSSetValue ? api.LMSSetValue(key, serialized) : 'false';
      if (normalized.location && api?.LMSSetValue) api.LMSSetValue(locationKey, normalized.location);
      const commitOk = api?.LMSCommit ? api.LMSCommit('') : 'false';
      return { ok: suspendOk === 'true' && commitOk === 'true', bytes: new TextEncoder().encode(serialized).length };
    },
  };
}

export function makeScorm2004ResumeStore({ api, key = 'cmi.suspend_data', locationKey = 'cmi.location' } = {}) {
  return {
    label: 'SCORM 2004 cmi.suspend_data',
    async get() {
      const serialized = api?.GetValue ? api.GetValue(key) : '';
      const state = parseResumeState(serialized);
      if (!state.location && api?.GetValue) state.location = api.GetValue(locationKey) || '';
      return state;
    },
    async put(state) {
      const normalized = normalizeResumeState(state);
      const serialized = serializeResumeState(normalized);
      const suspendOk = api?.SetValue ? api.SetValue(key, serialized) : 'false';
      if (normalized.location && api?.SetValue) api.SetValue(locationKey, normalized.location);
      const commitOk = api?.Commit ? api.Commit('') : 'false';
      return { ok: suspendOk === 'true' && commitOk === 'true', bytes: new TextEncoder().encode(serialized).length };
    },
  };
}

export function makeScormResumeStore({ api, version = 'auto' } = {}) {
  if (version === '2004' || api?.Initialize) return makeScorm2004ResumeStore({ api });
  return makeScorm12ResumeStore({ api });
}

function stateEndpointFromStatementsUrl(statementsUrl) {
  if (!statementsUrl) return '';
  return statementsUrl.replace(/\/statements\/?$/i, '/activities/state');
}

export function makeXapiStateStore({ statementsUrl, auth, activityId, agent, registration, stateId = DEFAULT_RESUME_STATE_ID, fetchImpl = globalThis.fetch } = {}) {
  const endpoint = stateEndpointFromStatementsUrl(statementsUrl);
  const params = new URLSearchParams({
    activityId,
    agent: JSON.stringify(agent),
    stateId,
  });
  if (registration) params.set('registration', registration);
  const url = endpoint ? `${endpoint}?${params.toString()}` : '';
  const headers = {
    'X-Experience-API-Version': '1.0.3',
    ...(auth ? { Authorization: auth } : {}),
  };
  return {
    label: 'xAPI State API',
    url,
    async get() {
      if (!url || !fetchImpl) return createResumeState();
      const response = await fetchImpl(url, { method: 'GET', headers });
      if (response.status === 404 || response.status === 204) return createResumeState();
      if (!response.ok) throw new Error(`xAPI State GET failed: HTTP ${response.status}`);
      return normalizeResumeState(await response.json());
    },
    async put(state) {
      if (!url || !fetchImpl) return { ok: false, skipped: true };
      const response = await fetchImpl(url, {
        method: 'PUT',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: serializeResumeState(state),
      });
      return { ok: response.ok, status: response.status, url };
    },
  };
}
