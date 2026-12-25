import { md5 } from './md5.js';
import { createError, createNetworkError, mapApiError } from './errors.js';

export const WEB_CLIENT = Object.freeze({
  clientId: 'YUMx5nI8ZU8Ap8pm',
  clientVersion: '2.0.0',
  packageName: 'mypikpak.com',
  salts: Object.freeze([
    'C9qPpZLN8ucRTaTiUMWYS9cQvWOE',
    '+r6CQVxjzJV6LCV',
    'F',
    'pFJRC',
    '9WXYIDGrwTCz2OiVlgZa90qpECPD6olt',
    '/750aCr4lm/Sly/c',
    'RB+DT/gZCrbV',
    '',
    'CyLsf7hdkIRxRm215hl',
    '7xHvLi2tOYP0Y92b',
    'ZGTXXxu8E/MIWaEDB+Sm/',
    '1UI3',
    'E7fP5Pfijd+7K+t6Tg/NhuLq0eEUVChpJSkrKxpO',
    'ihtqpG6FMt65+Xk+tWUH2',
    'NhXXU9rg4XXdzo7u5o'
  ])
});

export const CAPTCHA_INIT_URL = 'https://user.mypikpak.com/v1/shield/captcha/init';

const CAPTCHA_RETRY_DELAYS_MS = [250, 750];
const RETRYABLE_HTTP_STATUS = new Set([502, 503, 504]);

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function isAccessTokenExpired(auth, now = Date.now()) {
  const expiresAt = Number(auth?.accessTokenExpiresAt || 0);
  if (!expiresAt) return false;
  return now >= expiresAt - 30_000;
}

export function buildAuthHeaders(auth = {}, { includeAuth = 'if-valid', now = Date.now() } = {}) {
  const headers = {
    accept: 'application/json',
    'accept-language': 'zh-TW,zh;q=0.9,en;q=0.8',
    'x-device-id': String(auth.deviceId || ''),
    'x-client-id': WEB_CLIENT.clientId
  };

  const hasToken = Boolean(auth.accessToken);
  const shouldInclude = includeAuth === true || (includeAuth === 'if-valid' && hasToken && !isAccessTokenExpired(auth, now));
  if (shouldInclude && hasToken) {
    headers.authorization = `${auth.tokenType || 'Bearer'} ${auth.accessToken}`;
  }
  return headers;
}

export function buildCaptchaSign(deviceId, timestamp, config = WEB_CLIENT) {
  let sign = `${config.clientId}${config.clientVersion}${config.packageName}${deviceId}${timestamp}`;
  for (const salt of config.salts) {
    sign = md5(sign + salt);
  }
  return `1.${sign}`;
}

async function readJsonResponse(response) {
  const text = await response.text();
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    return { raw: text.slice(0, 300) };
  }
}

export async function initCaptchaToken({
  action,
  auth,
  existingToken = '',
  fetchImpl = fetch,
  now = Date.now,
  timeoutMs = 20_000
}) {
  const deviceId = String(auth?.deviceId || '').trim();
  if (!deviceId) {
    throw createError('DEVICE_ID_MISSING');
  }

  const timestamp = String(now());
  const meta = {
    captcha_sign: buildCaptchaSign(deviceId, timestamp),
    client_version: WEB_CLIENT.clientVersion,
    package_name: WEB_CLIENT.packageName,
    user_id: String(auth?.userId || ''),
    timestamp
  };
  const body = {
    client_id: WEB_CLIENT.clientId,
    action: String(action || ''),
    device_id: deviceId,
    captcha_token: String(existingToken || ''),
    meta
  };
  const headers = buildAuthHeaders(auth, { includeAuth: 'if-valid', now });
  headers['content-type'] = 'application/json; charset=utf-8';

  let response = null;
  let data = null;
  for (let attempt = 0; attempt <= CAPTCHA_RETRY_DELAYS_MS.length; attempt += 1) {
    const canRetry = attempt < CAPTCHA_RETRY_DELAYS_MS.length;
    const init = {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      cache: 'no-store',
      credentials: 'omit'
    };
    if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
      init.signal = AbortSignal.timeout(timeoutMs);
    }

    try {
      response = await fetchImpl(CAPTCHA_INIT_URL, init);
      if (canRetry && RETRYABLE_HTTP_STATUS.has(response.status)) {
        await sleep(CAPTCHA_RETRY_DELAYS_MS[attempt]);
        continue;
      }
      data = await readJsonResponse(response);
      break;
    } catch (error) {
      const isTimeout = error?.name === 'TimeoutError' || error?.name === 'AbortError';
      if (!canRetry || isTimeout) throw createNetworkError(error);
      await sleep(CAPTCHA_RETRY_DELAYS_MS[attempt]);
    }
  }
  if (!response || !data) {
    throw createNetworkError(new Error('Empty captcha response'));
  }

  if (!response.ok || data?.error) {
    throw mapApiError(response.status, data, 'captcha/init');
  }
  if (data?.url) {
    throw createError('CAPTCHA_CHALLENGE');
  }
  if (!data?.captcha_token) {
    throw createError('CAPTCHA_REQUIRED');
  }

  const expiresIn = Math.max(30, Number(data.expires_in) || 240);
  return {
    token: String(data.captcha_token),
    expiresIn,
    expiresAt: now() + expiresIn * 1000
  };
}


