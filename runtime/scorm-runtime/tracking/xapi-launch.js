export function safeJsonParse(value, fallback = undefined) {
  if (!value) return fallback;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

export function normalizeLrsStatementsUrl(endpoint) {
  if (!endpoint) return null;
  const trimmed = endpoint.trim();
  if (!trimmed) return null;
  const withoutSlash = trimmed.replace(/\/+$/, '');
  return /\/statements$/i.test(withoutSlash) ? withoutSlash : `${withoutSlash}/statements`;
}


export function normalizeXapiActor(actor) {
  if (!actor || typeof actor !== 'object') return actor;
  const normalized = { ...actor };

  if (Array.isArray(normalized.name)) normalized.name = normalized.name[0];

  if (Array.isArray(normalized.mbox)) normalized.mbox = normalized.mbox[0];
  if (Array.isArray(normalized.mbox_sha1sum)) normalized.mbox_sha1sum = normalized.mbox_sha1sum[0];
  if (Array.isArray(normalized.openid)) normalized.openid = normalized.openid[0];

  if (Array.isArray(normalized.account)) normalized.account = normalized.account[0];
  if (normalized.account && typeof normalized.account === 'object') {
    normalized.account = {
      homePage: normalized.account.homePage || normalized.account.accountServiceHomePage,
      name: normalized.account.name || normalized.account.accountName,
    };
  }

  return normalized;
}

export function parseXapiLaunch(search = '') {
  const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
  const endpoint = params.get('endpoint') || params.get('lrs_endpoint');
  const auth = params.get('auth') || params.get('authorization');
  const actor = normalizeXapiActor(safeJsonParse(params.get('actor'), { account: { homePage: 'https://agent-commons.local', name: 'demo-learner' } }));
  const registration = params.get('registration') || params.get('state') || undefined;
  const activityId = params.get('activity_id') || params.get('activityId') || 'https://agent-commons.local/scorm-runtime-test-xapi';
  return {
    endpoint,
    statementsUrl: normalizeLrsStatementsUrl(endpoint),
    auth,
    actor,
    registration,
    activityId,
  };
}

export function makeFetchXapiSender({ statementsUrl, auth, fetchRef = globalThis.fetch } = {}) {
  if (!statementsUrl) return null;
  if (typeof fetchRef !== 'function') throw new TypeError('fetch is required for xAPI HTTP sender');
  return async function sendXapiStatement(statement) {
    const headers = {
      'Content-Type': 'application/json',
      'X-Experience-API-Version': '1.0.3',
    };
    if (auth) headers.Authorization = auth;
    const response = await fetchRef(statementsUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify(statement),
      credentials: 'omit',
    });
    if (!response.ok) {
      const text = await response.text().catch(() => '');
      throw new Error(`xAPI POST failed: ${response.status} ${response.statusText} ${text}`.trim());
    }
    return { ok: true, status: response.status };
  };
}
