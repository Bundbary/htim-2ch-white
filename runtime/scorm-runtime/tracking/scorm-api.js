// Reading a custom property (window.API / API_1484_11) OR .parent on a CROSS-ORIGIN frame throws a
// SecurityError. SCORM Cloud (and other LMSs) nest the SCO in frames that can be cross-origin, so an
// unguarded walk throws the moment it hits one → the API is never found → hasAPI:false, tracking never
// reaches the LMS. The standard SCORM API-discovery algorithm guards every cross-frame access; do that.
function safeGet(win, prop) { try { return win ? win[prop] : undefined; } catch (_e) { return undefined; } }

function findScormApiByName(startWindow = globalThis.window, apiName, maxDepth = 8) {
  const walk = (start) => {
    let current = start;
    for (let depth = 0; current && depth < maxDepth; depth += 1) {
      const api = safeGet(current, apiName);
      if (api) return api;
      const parent = safeGet(current, 'parent');
      if (!parent || parent === current) break;
      current = parent;
    }
    return null;
  };
  return walk(startWindow) || walk(safeGet(startWindow, 'opener')) || null;
}

export function findScorm12Api(startWindow = globalThis.window, maxDepth = 8) {
  return findScormApiByName(startWindow, 'API', maxDepth);
}

export function findScorm2004Api(startWindow = globalThis.window, maxDepth = 8) {
  return findScormApiByName(startWindow, 'API_1484_11', maxDepth);
}

export class ScormApiError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = 'ScormApiError';
    this.details = details;
  }
}

export function callScorm(api, method, ...args) {
  if (!api || typeof api[method] !== 'function') {
    throw new ScormApiError(`SCORM API method unavailable: ${method}`);
  }
  const value = api[method](...args);
  const getLastError = api.LMSGetLastError ?? api.GetLastError;
  const getDiagnostic = api.LMSGetDiagnostic ?? api.GetDiagnostic;
  const getErrorString = api.LMSGetErrorString ?? api.GetErrorString;
  const code = typeof getLastError === 'function' ? getLastError.call(api) : '0';
  if (value === 'false' || value === false || (code && code !== '0')) {
    const diagnostic = typeof getDiagnostic === 'function' ? getDiagnostic.call(api, code) : '';
    const errorString = typeof getErrorString === 'function' ? getErrorString.call(api, code) : '';
    throw new ScormApiError(`SCORM ${method} failed`, { method, args, value, code, errorString, diagnostic });
  }
  return value;
}
