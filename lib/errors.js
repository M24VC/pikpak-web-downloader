export const ERROR_MESSAGES = Object.freeze({
  AUTH_REQUIRED: '請先登入 PikPak 網頁版，再重新整理頁面。',
  TOKEN_EXPIRED: '登入狀態已過期，請重新整理 PikPak 頁面後再試。',
  CAPTCHA_REQUIRED: 'PikPak 要求完成瀏覽器驗證，請在網頁上完成驗證或重新整理後再試。',
  CAPTCHA_CHALLENGE: 'PikPak 要求完成瀏覽器驗證，請在網頁上完成驗證後再試。',
  RATE_LIMITED: '請求太頻繁，請稍後再試。',
  QUOTA_EXCEEDED: '此檔案目前無法取得下載連結，可能受帳號流量額度或分享限制。',
  NO_DOWNLOAD_LINK: 'PikPak 未提供此檔案的下載連結（可能受額度或分享限制）。',
  FILE_NOT_FOUND: '檔案不存在或已被移動。',
  PERMISSION_DENIED: '沒有權限存取此檔案。',
  SHARE_NOT_FOUND: '分享連結不存在或已失效。',
  SHARE_EXPIRED: '分享連結已過期。',
  SHARE_UNAVAILABLE: '分享連結目前無法使用。',
  PASS_CODE_REQUIRED: '此分享需要密碼。',
  PASS_CODE_WRONG: '分享密碼不正確。',
  UNSUPPORTED_PAGE: '目前只支援 PikPak「全部檔案」、最近添加與分享頁面。請切換到「全部檔案」頁面後再試。',
  MOTRIX_UNREACHABLE: '無法連線到 Motrix，請確認 Motrix 已開啟並檢查 RPC 埠與密鑰。',
  MOTRIX_RPC_ERROR: 'Motrix 回應錯誤，請檢查 Motrix 的 RPC 設定。',
  NO_SELECTION: '請先選取要下載的檔案或資料夾。',
  NO_FILES: '選取的項目沒有可下載的檔案。',
  TOO_MANY_FILES: '檔案數量超過上限（5000 個），請分批下載。',
  TOO_DEEP: '資料夾層級過深，已停止掃描。',
  DEVICE_ID_MISSING: 'PikPak 裝置識別碼缺失，請重新整理頁面後再試。',
  TAB_REQUIRED: '請保持 PikPak 分頁開啟，再試一次。',
  INVALID_ARGUMENT: 'PikPak 請求參數無效。',
  SERVER_ERROR: 'PikPak 伺服器暫時無法使用，請稍後再試。',
  NETWORK: '連線失敗，請檢查網路後再試。',
  UNKNOWN: '發生未知錯誤，請稍後再試。'
});

export class PikPakError extends Error {
  constructor(message, options = {}) {
    const code = options.code || 'UNKNOWN';
    super(message || ERROR_MESSAGES[code] || ERROR_MESSAGES.UNKNOWN);
    this.name = 'PikPakError';
    this.code = code;
    this.status = Number(options.status) || 0;
    this.apiError = options.apiError || '';
    this.apiErrorCode = options.apiErrorCode ?? null;
    this.pauseQueue = Boolean(options.pauseQueue);
    this.needsPassCode = Boolean(options.needsPassCode);
    this.technical = options.technical || '';
  }
}

export function createError(code, options = {}) {
  return new PikPakError(options.message || ERROR_MESSAGES[code] || ERROR_MESSAGES.UNKNOWN, {
    ...options,
    code
  });
}

export function createNetworkError(cause) {
  const isTimeout = cause?.name === 'TimeoutError' || cause?.name === 'AbortError';
  return new PikPakError(
    isTimeout ? 'PikPak 回應逾時，請檢查網路後再試。' : ERROR_MESSAGES.NETWORK,
    { code: 'NETWORK', pauseQueue: true, technical: cause?.message || '' }
  );
}

function collectDetails(data) {
  const details = Array.isArray(data?.details) ? data.details : [];
  return details
    .map((item) => {
      if (typeof item === 'string') return item;
      return item?.detail || item?.message || '';
    })
    .filter(Boolean)
    .join(' ');
}

export function mapApiError(status, data, action = '') {
  const statusNum = Number(status) || 0;
  const rawError = typeof data?.error === 'string'
    ? data.error
    : data?.error?.reason || data?.error?.status || '';
  const description = data?.error_description || data?.error?.message || '';
  const errorCode = data?.error_code ?? data?.error?.code ?? null;
  const detailText = collectDetails(data);
  const haystack = `${rawError} ${description} ${detailText}`.toLowerCase();
  const technical = [action, rawError, errorCode].filter((part) => part !== '' && part != null).join(' · ');

  if (haystack.includes('device_id is empty')) {
    return createError('DEVICE_ID_MISSING', { status: statusNum, apiError: rawError, apiErrorCode: errorCode, technical });
  }

  if (errorCode === 9 || /captcha/.test(haystack)) {
    return createError('CAPTCHA_REQUIRED', {
      status: statusNum,
      apiError: rawError,
      apiErrorCode: errorCode,
      pauseQueue: true,
      technical
    });
  }

  if (
    statusNum === 401 ||
    errorCode === 16 ||
    rawError === 'unauthenticated' ||
    /unauthenticated|token expired|invalid token|token has been revoked/.test(haystack)
  ) {
    return createError('TOKEN_EXPIRED', {
      status: statusNum,
      apiError: rawError,
      apiErrorCode: errorCode,
      pauseQueue: true,
      technical
    });
  }

  if (
    statusNum === 429 ||
    /rate[_ ]?limit|too many requests|too frequently/.test(haystack)
  ) {
    return createError('RATE_LIMITED', {
      status: statusNum,
      apiError: rawError,
      apiErrorCode: errorCode,
      pauseQueue: true,
      technical
    });
  }

  if (/quota|daily_download_size_exceeded|monthly_download_size_exceeded|download_size_exceeded|traffic limit/.test(haystack)) {
    return createError('QUOTA_EXCEEDED', {
      status: statusNum,
      apiError: rawError,
      apiErrorCode: errorCode,
      technical
    });
  }

  if (statusNum === 404 || rawError === 'not_found' || /file[_ ]not[_ ]found|not found/.test(haystack)) {
    return createError('FILE_NOT_FOUND', {
      status: statusNum,
      apiError: rawError,
      apiErrorCode: errorCode,
      technical
    });
  }

  if (statusNum === 403 || rawError === 'permission_denied' || /permission denied|access denied|forbidden/.test(haystack)) {
    return createError('PERMISSION_DENIED', {
      status: statusNum,
      apiError: rawError,
      apiErrorCode: errorCode,
      technical
    });
  }

  if (rawError === 'invalid_argument') {
    return createError('INVALID_ARGUMENT', {
      status: statusNum,
      apiError: rawError,
      apiErrorCode: errorCode,
      technical
    });
  }

  if (statusNum >= 500) {
    return createError('SERVER_ERROR', {
      status: statusNum,
      apiError: rawError,
      apiErrorCode: errorCode,
      pauseQueue: true,
      technical
    });
  }

  return createError('UNKNOWN', {
    message: statusNum ? `PikPak 請求失敗（HTTP ${statusNum}）。` : ERROR_MESSAGES.UNKNOWN,
    status: statusNum,
    apiError: rawError,
    apiErrorCode: errorCode,
    technical
  });
}

export function mapShareStatus(status, statusText = '') {
  const normalized = String(status || '').toUpperCase();
  if (normalized === 'PASS_CODE_EMPTY') {
    return createError('PASS_CODE_REQUIRED', { needsPassCode: true });
  }
  if (normalized === 'PASS_CODE_ERROR') {
    return createError('PASS_CODE_WRONG', { needsPassCode: true });
  }
  if (normalized === 'NOT_FOUND') {
    return createError('SHARE_NOT_FOUND', { technical: statusText });
  }
  if (normalized === 'EXPIRED') {
    return createError('SHARE_EXPIRED', { technical: statusText });
  }
  const safeText = typeof statusText === 'string' && statusText.length <= 80 ? statusText.trim() : '';
  return createError('SHARE_UNAVAILABLE', {
    message: safeText ? `分享連結目前無法使用：${safeText}` : ERROR_MESSAGES.SHARE_UNAVAILABLE,
    technical: [normalized, safeText].filter(Boolean).join(' · ')
  });
}

export function toPublicError(error) {
  if (error instanceof PikPakError) {
    return {
      code: error.code,
      message: error.message,
      pauseQueue: error.pauseQueue,
      needsPassCode: error.needsPassCode
    };
  }
  if (error?.name === 'TimeoutError' || error?.name === 'AbortError') {
    return {
      code: 'NETWORK',
      message: 'PikPak 回應逾時，請檢查網路後再試。',
      pauseQueue: true,
      needsPassCode: false
    };
  }
  return {
    code: 'UNKNOWN',
    message: ERROR_MESSAGES.UNKNOWN,
    pauseQueue: false,
    needsPassCode: false
  };
}
