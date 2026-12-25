import { buildAuthHeaders, initCaptchaToken, isAccessTokenExpired } from './captcha.js';
import { createError, createNetworkError, mapApiError, mapShareStatus } from './errors.js';
import { normalizeEntry } from './files.js';

export const DRIVE_API_BASE = 'https://api-drive.mypikpak.com/drive/v1';
export const USER_API_BASE = 'https://user.mypikpak.com';

const captchaCache = new Map();
const CAPTCHA_EXPIRY_MARGIN_MS = 30_000;
const NETWORK_RETRY_DELAYS_MS = [250, 750];
const RETRYABLE_HTTP_STATUS = new Set([502, 503, 504]);

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function invalidateCaptcha(action) {
  if (action) captchaCache.delete(action);
  else captchaCache.clear();
}

export function resetCaptchaCache() {
  captchaCache.clear();
}

export { isAccessTokenExpired };

function buildQuery(params = {}) {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null) continue;
    if (typeof value === 'object') {
      search.set(key, JSON.stringify(value));
    } else {
      search.set(key, String(value));
    }
  }
  return search.toString();
}

async function getCaptchaToken(action, auth, { force = false, fetchImpl = fetch, now = Date.now } = {}) {
  const cached = captchaCache.get(action);
  if (!force && cached && cached.expiresAt > now() + CAPTCHA_EXPIRY_MARGIN_MS) {
    return cached.token;
  }

  const pageToken = String(auth?.captchaToken || '').trim();
  const pageExpiresAt = Number(auth?.captchaExpiresAt || 0);
  if (!force && pageToken && (!pageExpiresAt || pageExpiresAt > now() + CAPTCHA_EXPIRY_MARGIN_MS)) {
    captchaCache.set(action, {
      token: pageToken,
      expiresAt: pageExpiresAt || now() + 240_000
    });
    return pageToken;
  }

  const result = await initCaptchaToken({
    action,
    auth,
    existingToken: force ? '' : pageToken,
    fetchImpl,
    now
  });
  captchaCache.set(action, { token: result.token, expiresAt: result.expiresAt });
  return result.token;
}

async function apiRequest({
  path,
  method = 'GET',
  params,
  body,
  action,
  auth = {},
  requireAuth = false,
  includeAuth = 'if-valid',
  headers = {},
  retryOnCaptcha = true,
  fetchImpl = fetch,
  timeoutMs = 30_000
}) {
  const normalizedMethod = String(method || 'GET').toUpperCase();
  const normalizedAction = action || `${normalizedMethod}:${path}`;
  const query = buildQuery(params);
  const url = `${DRIVE_API_BASE}${path}${query ? `?${query}` : ''}`;

  if (requireAuth) {
    if (!auth?.accessToken) throw createError('AUTH_REQUIRED', { pauseQueue: true });
    if (isAccessTokenExpired(auth)) throw createError('TOKEN_EXPIRED', { pauseQueue: true });
  }

  const execute = async (forceCaptcha) => {
    const captchaToken = await getCaptchaToken(normalizedAction, auth, { force: forceCaptcha, fetchImpl });
    const requestHeaders = {
      ...buildAuthHeaders(auth, { includeAuth: requireAuth ? true : includeAuth }),
      'x-captcha-token': captchaToken,
      ...headers
    };
    const hasContentType = Object.keys(requestHeaders).some((key) => key.toLowerCase() === 'content-type');
    if (body !== undefined && !hasContentType) {
      requestHeaders['content-type'] = 'application/json; charset=utf-8';
    }

    const buildInit = () => {
      const init = {
        method: normalizedMethod,
        headers: requestHeaders,
        cache: 'no-store',
        credentials: 'omit'
      };
      if (body !== undefined) init.body = JSON.stringify(body);
      if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
        init.signal = AbortSignal.timeout(timeoutMs);
      }
      return init;
    };

    let response = null;
    let text = '';
    for (let attempt = 0; attempt <= NETWORK_RETRY_DELAYS_MS.length; attempt += 1) {
      const canRetry = attempt < NETWORK_RETRY_DELAYS_MS.length;
      try {
        response = await fetchImpl(url, buildInit());
      } catch (error) {
        const isTimeout = error?.name === 'TimeoutError' || error?.name === 'AbortError';
        if (!canRetry || isTimeout) throw createNetworkError(error);
        await sleep(NETWORK_RETRY_DELAYS_MS[attempt]);
        continue;
      }

      if (canRetry && RETRYABLE_HTTP_STATUS.has(response.status)) {
        await sleep(NETWORK_RETRY_DELAYS_MS[attempt]);
        continue;
      }

      try {
        text = await response.text();
        break;
      } catch (error) {
        const isTimeout = error?.name === 'TimeoutError' || error?.name === 'AbortError';
        if (!canRetry || isTimeout) throw createNetworkError(error);
        await sleep(NETWORK_RETRY_DELAYS_MS[attempt]);
      }
    }

    let data = {};
    let invalidJson = false;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        invalidJson = true;
        data = {};
      }
    }

    if (!response.ok || data?.error) {
      const apiError = mapApiError(response.status, data, normalizedAction);
      if (retryOnCaptcha && apiError.code === 'CAPTCHA_REQUIRED') {
        captchaCache.delete(normalizedAction);
        return { retryCaptcha: true };
      }
      throw apiError;
    }

    if (invalidJson) {
      throw createError('UNKNOWN', { message: 'PikPak 回傳了無法解析的資料，請稍後再試。' });
    }
    return { data };
  };

  const first = await execute(false);
  if (first.retryCaptcha) {
    const second = await execute(true);
    if (second.retryCaptcha) {
      throw createError('CAPTCHA_REQUIRED', { pauseQueue: true });
    }
    return second.data;
  }
  return first.data;
}

export async function getDriveEntry(fileId, auth, { usage = 'FETCH', fetchImpl = fetch } = {}) {
  const id = String(fileId || '').trim();
  if (!id) throw createError('FILE_NOT_FOUND');
  return apiRequest({
    path: `/files/${encodeURIComponent(id)}`,
    method: 'GET',
    params: { usage, 'unzip_password': '' },
    action: `GET:/drive/v1/files/${id}`,
    auth,
    requireAuth: true,
    fetchImpl
  });
}

export async function listDriveFolder(parentId, auth, { fetchImpl = fetch } = {}) {
  const items = [];
  let pageToken = '';
  for (let page = 0; page < 50; page += 1) {
    const params = {
      thumbnail_size: 'SIZE_MEDIUM',
      limit: 500,
      parent_id: parentId || '',
      with_audit: true,
      filters: {
        trashed: { eq: false },
        phase: { eq: 'PHASE_TYPE_COMPLETE' }
      }
    };
    if (pageToken) params.page_token = pageToken;

    const data = await apiRequest({
      path: '/files',
      method: 'GET',
      params,
      action: 'GET:/drive/v1/files',
      auth,
      requireAuth: true,
      fetchImpl
    });
    const files = Array.isArray(data.files) ? data.files : [];
    for (const file of files) {
      const normalized = normalizeEntry(file, parentId || null);
      if (normalized) items.push(normalized);
    }
    pageToken = String(data.next_page_token || '');
    if (!pageToken) break;
    if (page === 49 && pageToken) {
      throw createError('TOO_MANY_FILES', { message: '單一資料夾的檔案數量過多，請分批下載。' });
    }
  }
  return items;
}

export async function listDriveRecent(auth, { fetchImpl = fetch } = {}) {
  const items = [];
  const seen = new Set();
  let pageToken = '';
  for (let page = 0; page < 20; page += 1) {
    const params = {
      thumbnail_size: 'SIZE_MEDIUM',
      limit: 100
    };
    if (pageToken) params.page_token = pageToken;

    const data = await apiRequest({
      path: '/events',
      method: 'GET',
      params,
      action: 'GET:/drive/v1/events',
      auth,
      requireAuth: true,
      fetchImpl
    });
    const events = Array.isArray(data.events) ? data.events : [];
    for (const event of events) {
      const resource = event?.reference_resource || event?.file || event;
      const normalized = normalizeEntry(resource, resource?.parent_id ?? null);
      if (normalized && !seen.has(normalized.id)) {
        seen.add(normalized.id);
        items.push(normalized);
      }
    }
    pageToken = String(data.next_page_token || '');
    if (!pageToken) break;
  }
  return items;
}

export async function resolveShare(shareId, passCode = '', auth = {}, { fetchImpl = fetch } = {}) {
  const id = String(shareId || '').trim();
  if (!id) throw createError('SHARE_NOT_FOUND');
  const params = {
    share_id: id,
    limit: 100,
    thumbnail_size: 'SIZE_LARGE',
    order: 6,
    folders_first: true
  };
  const code = String(passCode || '').trim();
  if (code) params.pass_code = code;

  const data = await apiRequest({
    path: '/share',
    method: 'GET',
    params,
    action: 'GET:/drive/v1/share',
    auth,
    requireAuth: false,
    includeAuth: 'if-valid',
    fetchImpl
  });
  const status = String(data.share_status || '').toUpperCase();
  if (status === 'PASS_CODE_EMPTY' || status === 'PASS_CODE_ERROR') {
    return { ...data, needsPassCode: true, status };
  }
  if (status && status !== 'OK') {
    throw mapShareStatus(status, data.share_status_text || '');
  }
  return { ...data, needsPassCode: false, status: status || 'OK' };
}

export async function listShareFolder(shareId, parentId, passCodeToken, auth = {}, { fetchImpl = fetch } = {}) {
  const id = String(shareId || '').trim();
  if (!id) throw createError('SHARE_NOT_FOUND');
  const items = [];
  let pageToken = '';
  for (let page = 0; page < 50; page += 1) {
    const params = {
      share_id: id,
      limit: 100,
      thumbnail_size: 'SIZE_LARGE',
      order: 6,
      folders_first: true
    };
    if (parentId) params.parent_id = parentId;
    if (passCodeToken) params.pass_code_token = passCodeToken;
    if (pageToken) params.page_token = pageToken;

    const data = await apiRequest({
      path: '/share/detail',
      method: 'GET',
      params,
      action: 'GET:/drive/v1/share/detail',
      auth,
      requireAuth: false,
      includeAuth: 'if-valid',
      fetchImpl
    });
    const status = String(data.share_status || '').toUpperCase();
    if (status === 'PASS_CODE_EMPTY') throw createError('PASS_CODE_REQUIRED', { needsPassCode: true });
    if (status === 'PASS_CODE_ERROR') throw createError('PASS_CODE_WRONG', { needsPassCode: true });
    if (status && status !== 'OK') throw mapShareStatus(status, data.share_status_text || '');

    const files = Array.isArray(data.files) ? data.files : [];
    for (const file of files) {
      const normalized = normalizeEntry(file, parentId || null);
      if (normalized) items.push(normalized);
    }
    pageToken = String(data.next_page_token || '');
    if (!pageToken) break;
    if (page === 49 && pageToken) {
      throw createError('TOO_MANY_FILES', { message: '單一資料夾的檔案數量過多，請分批下載。' });
    }
  }
  return items;
}

export async function getShareFileInfo(shareId, fileId, passCodeToken, auth = {}, { fetchImpl = fetch } = {}) {
  const id = String(shareId || '').trim();
  const targetId = String(fileId || '').trim();
  if (!id) throw createError('SHARE_NOT_FOUND');
  if (!targetId) throw createError('FILE_NOT_FOUND');
  const params = {
    share_id: id,
    file_id: targetId,
    with_audit: true,
    thumbnail_size: 'SIZE_LARGE'
  };
  if (passCodeToken) params.pass_code_token = passCodeToken;

  const data = await apiRequest({
    path: '/share/file_info',
    method: 'GET',
    params,
    action: 'GET:/drive/v1/share/file_info',
    auth,
    requireAuth: false,
    includeAuth: 'if-valid',
    fetchImpl
  });
  return data.file_info || data;
}

export function pickDownloadUrl(fileInfo) {
  const direct = typeof fileInfo?.web_content_link === 'string' ? fileInfo.web_content_link.trim() : '';
  if (direct) return direct;

  const medias = Array.isArray(fileInfo?.medias) ? fileInfo.medias : [];
  let best = null;
  for (let index = 0; index < medias.length; index += 1) {
    const media = medias[index];
    const url = typeof media?.link === 'string' ? media.link : media?.link?.url;
    if (!url || typeof url !== 'string') continue;
    let score = 10 - index;
    if (media?.is_origin === true) score += 100;
    if (/original/i.test(String(media?.media_name || ''))) score += 50;
    if (media?.need_more_quota === false) score += 5;
    if (!best || score > best.score) best = { url: url.trim(), score };
  }
  if (best?.url) return best.url;

  const limitStatus = String(fileInfo?.params?.limit_status || '');
  if (medias.some((media) => media?.need_more_quota) || /quota|traffic|limit/i.test(limitStatus)) {
    throw createError('QUOTA_EXCEEDED');
  }
  throw createError('NO_DOWNLOAD_LINK');
}


