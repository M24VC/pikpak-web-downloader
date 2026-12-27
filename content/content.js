(() => {
  'use strict';

  if (globalThis.__PPD_CONTENT_LOADED__) return;
  globalThis.__PPD_CONTENT_LOADED__ = true;

  const WEB_CLIENT_ID = 'YUMx5nI8ZU8Ap8pm';

  const ICONS = {
    download: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v12"/><path d="m7 10 5 5 5-5"/><path d="M5 21h14"/></svg>',
    cloud: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 18h10a4 4 0 0 0 .8-7.92A5.5 5.5 0 0 0 7.1 8.5 4.75 4.75 0 0 0 7 18Z"/><path d="M12 11v5"/><path d="m9.5 13.5 2.5 2.5 2.5-2.5"/></svg>',
    folder: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.5 7.5A2.5 2.5 0 0 1 6 5h4l2 2h6A2.5 2.5 0 0 1 20.5 9.5v7A2.5 2.5 0 0 1 18 19H6a2.5 2.5 0 0 1-2.5-2.5Z"/></svg>',
    file: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 3.5h6l4.5 4.5v11A1.5 1.5 0 0 1 16 20.5H7A1.5 1.5 0 0 1 5.5 19V5A1.5 1.5 0 0 1 7 3.5Z"/><path d="M13 3.5V8h4.5"/></svg>',
    refresh: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 11a8 8 0 0 0-14.7-4.3L4 8"/><path d="M4 4v4h4"/><path d="M4 13a8 8 0 0 0 14.7 4.3L20 16"/><path d="M20 20v-4h-4"/></svg>',
    close: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="m6 6 12 12"/><path d="m18 6-12 12"/></svg>'
  };

  const state = {
    host: null,
    shadow: null,
    els: null,
    panelOpen: false,
    scanning: false,
    busy: false,
    items: [],
    selected: new Set(),
    search: '',
    context: null,
    rootName: 'PikPak',
    shareTitle: '',
    shareId: '',
    passCode: '',
    passCodeToken: '',
    needsPassCode: false,
    unsupportedMessage: '',
    errorMessage: '',
    queue: null,
    queueTimer: null,
    queueSeq: 0,
    queuePending: false,
    lastUrl: location.href,
    pendingRescan: false,
    settings: {
      preserveFolders: true,
      rootFolder: 'PikPak',
      downloader: 'browser',
      concurrency: '',
      autoRetry: '2',
      motrixPort: '16800',
      motrixSecret: '',
      motrixDir: '',
      motrixConnections: ''
    },
    toastTimer: null,
    reloadNoticeShown: false,
    retryWatchUntil: 0
  };

  function formatBytes(bytes) {
    const value = Number(bytes);
    if (!Number.isFinite(value) || value <= 0) return '0 B';
    const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
    let size = value;
    let index = 0;
    while (size >= 1024 && index < units.length - 1) {
      size /= 1024;
      index += 1;
    }
    const digits = index === 0 ? 0 : size >= 100 ? 0 : size >= 10 ? 1 : 2;
    return `${size.toFixed(digits)} ${units[index]}`;
  }

  function decodeJwtPayload(token) {
    try {
      const parts = String(token || '').split('.');
      if (parts.length < 2) return null;
      const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
      const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
      const json = decodeURIComponent(Array.prototype.map.call(atob(padded), (char) => {
        return `%${char.charCodeAt(0).toString(16).padStart(2, '0')}`;
      }).join(''));
      return JSON.parse(json);
    } catch {
      return null;
    }
  }

  function parseExpiry(value) {
    if (!value) return 0;
    if (typeof value === 'number') return value < 1e12 ? value * 1000 : value;
    const numeric = Number(value);
    if (Number.isFinite(numeric) && numeric > 0) return numeric < 1e12 ? numeric * 1000 : numeric;
    const parsed = Date.parse(String(value));
    return Number.isFinite(parsed) ? parsed : 0;
  }

  function readAuth() {
    const result = {
      accessToken: '',
      tokenType: 'Bearer',
      userId: '',
      deviceId: '',
      clientId: WEB_CLIENT_ID,
      captchaToken: '',
      captchaExpiresAt: 0,
      accessTokenExpiresAt: 0
    };

    try {
      const storage = window.localStorage;
      const keys = [];
      for (let i = 0; i < storage.length; i += 1) {
        const key = storage.key(i);
        if (key) keys.push(key);
      }

      const credentialKeys = keys.filter((key) => key.startsWith('credentials'));
      let bestCredential = null;
      let bestExpiry = -1;
      const preferredKey = credentialKeys.find((key) => key === `credentials_${WEB_CLIENT_ID}`)
        || credentialKeys.find((key) => key.includes(WEB_CLIENT_ID));

      const readCredential = (key) => {
        try {
          const parsed = JSON.parse(storage.getItem(key) || 'null');
          if (!parsed || typeof parsed !== 'object' || !parsed.access_token) return null;
          const jwt = decodeJwtPayload(parsed.access_token);
          const expiresAt = parseExpiry(parsed.expires_at || parsed.expiresAt)
            || (jwt?.exp ? Number(jwt.exp) * 1000 : 0);
          return {
            key,
            accessToken: String(parsed.access_token),
            tokenType: String(parsed.token_type || parsed.tokenType || 'Bearer'),
            userId: String(parsed.sub || jwt?.sub || ''),
            expiresAt
          };
        } catch {
          return null;
        }
      };

      if (preferredKey) {
        bestCredential = readCredential(preferredKey);
        if (bestCredential) bestExpiry = bestCredential.expiresAt || 0;
      }
      if (!bestCredential) {
        for (const key of credentialKeys) {
          const credential = readCredential(key);
          if (!credential) continue;
          if (!bestCredential || (credential.expiresAt || 0) > bestExpiry) {
            bestCredential = credential;
            bestExpiry = credential.expiresAt || 0;
          }
        }
      }

      if (bestCredential) {
        result.accessToken = bestCredential.accessToken;
        result.tokenType = bestCredential.tokenType;
        result.userId = bestCredential.userId;
        result.accessTokenExpiresAt = bestCredential.expiresAt || 0;
      }

      const rawDevice = storage.getItem('deviceid') || storage.getItem('_deviceid') || '';
      result.deviceId = String(rawDevice).split('.').pop().slice(0, 32);

      const captchaKeys = keys.filter((key) => key.startsWith('captcha_'));
      const captchaKey = captchaKeys.find((key) => key === `captcha_${WEB_CLIENT_ID}`) || captchaKeys[0];
      if (captchaKey) {
        try {
          const captcha = JSON.parse(storage.getItem(captchaKey) || 'null');
          if (captcha && typeof captcha === 'object') {
            result.captchaToken = String(captcha.captcha_token || '');
            result.captchaExpiresAt = parseExpiry(captcha.expires_at || captcha.expiresAt);
          }
        } catch {
          // Ignore malformed captcha storage.
        }
      }
    } catch {
      // localStorage may be blocked in rare privacy modes.
    }

    return result;
  }

  function fallbackContext() {
    const url = new URL(location.href);
    const parts = url.pathname.split('/').filter(Boolean);
    const context = {
      url: location.href,
      origin: location.origin,
      pathname: url.pathname,
      routeName: '',
      pageType: 'other',
      mode: 'unsupported',
      shareId: '',
      parentId: null,
      passCodeToken: '',
      shareStatus: '',
      title: ''
    };

    if (parts[0] === 's' && parts[1]) {
      return { ...context, pageType: 'share', mode: 'share', shareId: parts[1] };
    }

    const driveParts = parts[0] === 'drive' ? parts.slice(1) : parts;
    const section = String(driveParts[0] || '').toLowerCase();
    if (section === 'all') {
      const segment = driveParts[1];
      let parentId = null;
      if (segment && !['files', 'folders'].includes(segment)) {
        try {
          parentId = decodeURIComponent(segment);
        } catch {
          parentId = segment;
        }
      }
      return { ...context, pageType: 'drive', mode: 'drive-all', parentId: parentId || null };
    }
    if (section === 'recent') {
      return { ...context, pageType: 'drive', mode: 'drive-recent', parentId: null };
    }
    return context;
  }

  function requestPageContext() {
    return new Promise((resolve) => {
      let settled = false;
      const requestId = crypto.randomUUID();
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        window.removeEventListener('message', onMessage);
        resolve(fallbackContext());
      }, 1200);

      function onMessage(event) {
        if (event.source !== window) return;
        const message = event.data;
        if (!message || message.source !== 'ppd-bridge' || message.type !== 'PPD_CONTEXT' || message.requestId !== requestId) return;
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        window.removeEventListener('message', onMessage);
        resolve(message.context || fallbackContext());
      }

      window.addEventListener('message', onMessage);
      window.postMessage({ source: 'ppd-content', type: 'PPD_GET_CONTEXT', requestId }, '*');
    });
  }

  async function getContextWithAuth() {
    const context = await requestPageContext();
    return { ...context, auth: readAuth() };
  }

  const RUNTIME_CHANNEL_CLOSED_PATTERN = /message channel closed|message port closed|receiving end does not exist/i;
  const RUNTIME_CONTEXT_INVALIDATED_PATTERN = /extension context invalidated|context invalidated/i;

  function classifyRuntimeError(rawMessage) {
    const message = String(rawMessage || '').trim() || '擴充功能通訊失敗';
    if (RUNTIME_CONTEXT_INVALIDATED_PATTERN.test(message)) return { code: 'CONTEXT_INVALIDATED', message };
    if (RUNTIME_CHANNEL_CLOSED_PATTERN.test(message)) return { code: 'CHANNEL_CLOSED', message };
    return { code: 'RUNTIME_ERROR', message };
  }

  function createRuntimeError(rawMessage) {
    const info = classifyRuntimeError(rawMessage);
    const error = new Error(info.message);
    error.code = info.code;
    return error;
  }

  function describeRuntimeError(error, fallback = '擴充功能通訊失敗，請再試一次。') {
    const code = error?.code || classifyRuntimeError(error?.message).code;
    if (code === 'CONTEXT_INVALIDATED') return '擴充功能已重新載入，請重新整理此頁面（F5）後再試。';
    if (code === 'CHANNEL_CLOSED') return '背景服務連線中斷（可能正在重新啟動），請再試一次。';
    return error?.message || fallback;
  }

  function sendRuntimeMessage(message) {
    return new Promise((resolve, reject) => {
      if (!chrome.runtime?.id) {
        reject(createRuntimeError('Extension context invalidated.'));
        return;
      }
      try {
        chrome.runtime.sendMessage(message, (response) => {
          try {
            const lastError = chrome.runtime.lastError;
            if (lastError) {
              reject(createRuntimeError(lastError.message));
              return;
            }
            resolve(response);
          } catch (error) {
            reject(error);
          }
        });
      } catch (error) {
        reject(createRuntimeError(error?.message));
      }
    });
  }

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  // UI 事件專用：Service Worker 正在喚醒或訊息通道暫時中斷時，不讓 Promise 變成未捕捉的 rejection，
  // 而是回傳 { ok:false, error } 讓按鈕可以顯示提示；通道中斷這類可重試的錯誤會自動再送一次。
  async function requestBackground(message, { retries = 0, retryDelayMs = 350 } = {}) {
    let lastError = null;
    for (let attempt = 0; attempt <= retries; attempt += 1) {
      try {
        const response = await sendRuntimeMessage(message);
        if (response === undefined || response === null) {
          return { ok: false, error: { code: 'NO_RESPONSE', message: '背景服務沒有回應，請再試一次。' } };
        }
        return response;
      } catch (error) {
        lastError = error;
        const transient = error?.code === 'CHANNEL_CLOSED';
        if (!transient || attempt >= retries || !chrome.runtime?.id) break;
        await sleep(retryDelayMs);
      }
    }
    const info = classifyRuntimeError(lastError?.message);
    return {
      ok: false,
      error: {
        code: info.code,
        message: describeRuntimeError(lastError, '擴充功能通訊失敗，請再試一次。')
      }
    };
  }

  function buildTemplate() {
    return `
      <div class="ppd-root" data-theme="light">
        <button class="ppd-fab" type="button" aria-label="開啟 PikPak 下載器" aria-expanded="false">
          <span class="ppd-fab-icon">${ICONS.download}</span>
          <span class="ppd-fab-label">PikPak 下載器</span>
          <span class="ppd-fab-badge" hidden>0</span>
        </button>
        <section class="ppd-panel" hidden role="dialog" aria-modal="false" aria-label="PikPak 下載器">
          <header class="ppd-header">
            <div class="ppd-brand">
              <div class="ppd-logo" aria-hidden="true">${ICONS.cloud}</div>
              <div>
                <h2 class="ppd-title">PikPak 下載器</h2>
                <p class="ppd-subtitle">正在讀取頁面資訊…</p>
              </div>
            </div>
            <div class="ppd-header-actions">
              <button class="ppd-icon-btn ppd-refresh" type="button" title="重新整理" aria-label="重新整理">${ICONS.refresh}</button>
              <button class="ppd-icon-btn ppd-close" type="button" title="關閉" aria-label="關閉">${ICONS.close}</button>
            </div>
          </header>
          <div class="ppd-body">
            <div class="ppd-alert" role="status" aria-live="polite" hidden></div>
            <div class="ppd-passcode" hidden>
              <label class="ppd-passcode-label" for="ppd-passcode-input">此分享需要密碼</label>
              <div class="ppd-passcode-row">
                <input id="ppd-passcode-input" class="ppd-input ppd-passcode-input" type="text" inputmode="numeric" autocomplete="off" maxlength="12" placeholder="輸入分享密碼">
                <button class="ppd-btn ppd-btn-primary ppd-unlock" type="button">解鎖</button>
              </div>
            </div>
            <div class="ppd-toolbar">
              <label class="ppd-check-all"><input type="checkbox" class="ppd-select-all"><span>全選</span></label>
              <div class="ppd-search"><input class="ppd-input ppd-search-input" type="search" placeholder="搜尋檔名…" aria-label="搜尋檔名"></div>
              <button class="ppd-btn ppd-btn-primary ppd-download-selected" type="button" disabled>下載選取</button>
            </div>
            <div class="ppd-summary"><span class="ppd-summary-main">尚未載入</span><span class="ppd-summary-sub"></span></div>
            <div class="ppd-file-list" role="list" aria-label="檔案清單"></div>
            <div class="ppd-empty" hidden>
              <div class="ppd-empty-icon">${ICONS.cloud}</div>
              <div class="ppd-empty-title">正在準備…</div>
              <div class="ppd-empty-text">請稍候。</div>
            </div>
            <div class="ppd-queue" hidden>
              <div class="ppd-queue-head">
                <span class="ppd-queue-title">下載佇列</span>
                <span class="ppd-queue-counts"></span>
              </div>
              <div class="ppd-progress" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0"><div class="ppd-progress-bar"></div></div>
              <div class="ppd-alert ppd-queue-paused" data-kind="warning" hidden></div>
              <div class="ppd-queue-list"></div>
              <div class="ppd-queue-actions">
                <button class="ppd-btn ppd-btn-ghost ppd-btn-danger ppd-cancel-all" type="button">取消全部</button>
                <button class="ppd-btn ppd-btn-ghost ppd-retry-failed" type="button">重試失敗</button>
                <button class="ppd-btn ppd-btn-ghost ppd-clear-done" type="button">清除已結束</button>

                <button class="ppd-btn ppd-btn-ghost ppd-open-folder" type="button">開啟下載資料夾</button>
              </div>
            </div>
            <div class="ppd-footer">
              <div class="ppd-folder-setting">
                <label class="ppd-folder-label" for="ppd-root-folder-input">下載資料夾</label>
                <div class="ppd-folder-field">
                  <span class="ppd-folder-prefix">下載 /</span>
                  <input id="ppd-root-folder-input" class="ppd-input ppd-root-folder-input" type="text" maxlength="120" placeholder="PikPak" spellcheck="false" autocomplete="off" aria-label="自訂下載子資料夾">
                </div>
                <span class="ppd-folder-hint">相對於瀏覽器預設下載資料夾，可用「/」分層，例如：影片/PikPak</span>
              </div>
              <div class="ppd-engine-setting">
                <label class="ppd-folder-label" for="ppd-engine-select">下載引擎</label>
                <select id="ppd-engine-select" class="ppd-select ppd-engine-select">
                  <option value="browser">瀏覽器下載（預設）</option>
                  <option value="motrix">Motrix 下載器（多線程）</option>
                </select>
              </div>
              <div class="ppd-engine-setting">
                <label class="ppd-folder-label" for="ppd-concurrency-input">同時下載數</label>
                <div class="ppd-concurrency-row">
                  <input id="ppd-concurrency-input" class="ppd-input ppd-concurrency-input" type="number" inputmode="numeric" min="1" max="10" step="1" placeholder="自動" autocomplete="off" aria-label="同時下載數量">
                  <span class="ppd-folder-hint ppd-concurrency-hint">留空 = 自動（瀏覽器預設 2 個）</span>
                </div>
              </div>
              <div class="ppd-engine-setting">
                <label class="ppd-folder-label" for="ppd-auto-retry-input">失敗自動重試</label>
                <div class="ppd-concurrency-row">
                  <input id="ppd-auto-retry-input" class="ppd-input ppd-concurrency-input ppd-auto-retry-input" type="number" inputmode="numeric" min="0" max="5" step="1" placeholder="0" autocomplete="off" aria-label="失敗自動重試次數">
                  <span class="ppd-folder-hint ppd-auto-retry-hint">次（0 = 不自動重試；間隔 3、8、20、30、60 秒）</span>
                </div>
              </div>
              <div class="ppd-motrix" hidden>
                <div class="ppd-motrix-row">
                  <label class="ppd-motrix-field">
                    <span>RPC 埠</span>
                    <input class="ppd-input ppd-motrix-port" type="number" inputmode="numeric" min="1" max="65535" placeholder="16800" autocomplete="off">
                  </label>
                  <label class="ppd-motrix-field">
                    <span>RPC 密鑰</span>
                    <input class="ppd-input ppd-motrix-secret" type="text" placeholder="留空即可" autocomplete="off" spellcheck="false">
                  </label>
                </div>
                <label class="ppd-motrix-field">
                  <span>Motrix 下載目錄（選填）</span>
                  <input class="ppd-input ppd-motrix-dir" type="text" placeholder="例如 D:\\Downloads（留空 = 用 Motrix 預設目錄）" spellcheck="false" autocomplete="off">
                </label>
                <label class="ppd-motrix-field">
                  <span>每任務連接數（選填）</span>
                  <input class="ppd-input ppd-motrix-connections" type="number" inputmode="numeric" min="1" max="64" step="1" placeholder="留空 = 跟隨 Motrix 設定" autocomplete="off">
                </label>
                <div class="ppd-motrix-actions">
                  <button class="ppd-btn ppd-btn-ghost ppd-motrix-test" type="button">測試 Motrix 連線</button>
                  <span class="ppd-motrix-status" aria-live="polite"></span>
                </div>
                <span class="ppd-folder-hint">需先開啟 Motrix；RPC 埠與密鑰可在 Motrix「偏好設定 → 進階」查看。「Motrix 下載目錄」請填絕對路徑（例如 D:\\Downloads），檔案會放在該目錄接上「下載資料夾」的位置；留空則使用 Motrix 自己的下載目錄。「每任務連接數」填 1～64 會覆寫 Motrix 的 split／最大連線數，留空則跟隨 Motrix 設定。</span>
              </div>
              <div class="ppd-footer-row">
                <label class="ppd-preserve-label"><input type="checkbox" class="ppd-preserve" checked><span>保留資料夾結構</span></label>
                <span class="ppd-hint">由瀏覽器直接下載</span>
              </div>
              <div class="ppd-footer-row">
                <span class="ppd-hint">重新下載同一資料夾時，會自動跳過已完成的檔案並接續未完成的下載。</span>
                <button class="ppd-btn ppd-btn-ghost ppd-forget-done" type="button" title="清除「已下載完成」紀錄，下次會重新排入所有檔案">重設完成紀錄</button>
              </div>
            </div>
          </div>
        </section>
        <div class="ppd-toast" role="status" aria-live="polite" hidden></div>
      </div>
    `;
  }

  function queryElements(shadow) {
    const root = shadow.querySelector('.ppd-root');
    return {
      root,
      fab: shadow.querySelector('.ppd-fab'),
      fabBadge: shadow.querySelector('.ppd-fab-badge'),
      panel: shadow.querySelector('.ppd-panel'),
      subtitle: shadow.querySelector('.ppd-subtitle'),
      alert: shadow.querySelector('.ppd-alert:not(.ppd-queue-paused)'),
      passcode: shadow.querySelector('.ppd-passcode'),
      passcodeInput: shadow.querySelector('.ppd-passcode-input'),
      unlockBtn: shadow.querySelector('.ppd-unlock'),
      selectAll: shadow.querySelector('.ppd-select-all'),
      searchInput: shadow.querySelector('.ppd-search-input'),
      downloadBtn: shadow.querySelector('.ppd-download-selected'),
      summaryMain: shadow.querySelector('.ppd-summary-main'),
      summarySub: shadow.querySelector('.ppd-summary-sub'),
      fileList: shadow.querySelector('.ppd-file-list'),
      empty: shadow.querySelector('.ppd-empty'),
      emptyTitle: shadow.querySelector('.ppd-empty-title'),
      emptyText: shadow.querySelector('.ppd-empty-text'),
      queue: shadow.querySelector('.ppd-queue'),
      queueCounts: shadow.querySelector('.ppd-queue-counts'),
      progress: shadow.querySelector('.ppd-progress'),
      progressBar: shadow.querySelector('.ppd-progress-bar'),
      queuePaused: shadow.querySelector('.ppd-queue-paused'),
      queueList: shadow.querySelector('.ppd-queue-list'),
      retryBtn: shadow.querySelector('.ppd-retry-failed'),
      clearBtn: shadow.querySelector('.ppd-clear-done'),
      forgetBtn: shadow.querySelector('.ppd-forget-done'),
      cancelAllBtn: shadow.querySelector('.ppd-cancel-all'),
      openBtn: shadow.querySelector('.ppd-open-folder'),
      preserveCheck: shadow.querySelector('.ppd-preserve'),
      rootFolderInput: shadow.querySelector('.ppd-root-folder-input'),
      folderHint: shadow.querySelector('.ppd-folder-setting .ppd-folder-hint'),
      hint: shadow.querySelector('.ppd-hint'),
      engineSelect: shadow.querySelector('.ppd-engine-select'),
      concurrencyInput: shadow.querySelector('.ppd-concurrency-input'),
      concurrencyHint: shadow.querySelector('.ppd-concurrency-hint'),
      autoRetryInput: shadow.querySelector('.ppd-auto-retry-input'),
      motrixBox: shadow.querySelector('.ppd-motrix'),
      motrixPort: shadow.querySelector('.ppd-motrix-port'),
      motrixSecret: shadow.querySelector('.ppd-motrix-secret'),
      motrixDir: shadow.querySelector('.ppd-motrix-dir'),
      motrixConnections: shadow.querySelector('.ppd-motrix-connections'),
      motrixTestBtn: shadow.querySelector('.ppd-motrix-test'),
      motrixStatus: shadow.querySelector('.ppd-motrix-status'),
      toast: shadow.querySelector('.ppd-toast'),
      refreshBtn: shadow.querySelector('.ppd-refresh'),
      closeBtn: shadow.querySelector('.ppd-close')
    };
  }

  function ensureUI() {
    if (state.host && state.host.isConnected && state.els) return;

    const host = document.createElement('div');
    host.id = 'ppd-extension-root';
    host.style.all = 'initial';
    document.documentElement.appendChild(host);
    const shadow = host.attachShadow({ mode: 'open' });
    shadow.innerHTML = `<style>${globalThis.PPD_STYLES || ''}</style>${buildTemplate()}`;
    const els = queryElements(shadow);

    state.host = host;
    state.shadow = shadow;
    state.els = els;

    els.fab.addEventListener('click', () => togglePanel());
    els.closeBtn.addEventListener('click', () => closePanel());
    els.refreshBtn.addEventListener('click', () => {
      state.passCodeToken = '';
      scanCurrent({ passCode: state.passCode });
    });
    els.unlockBtn.addEventListener('click', unlockShare);
    els.passcodeInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        unlockShare();
      }
    });

    els.searchInput.addEventListener('input', () => {
      state.search = els.searchInput.value || '';
      renderFiles();
    });

    els.selectAll.addEventListener('change', () => {
      const visible = getVisibleItems();
      if (els.selectAll.checked) {
        for (const item of visible) state.selected.add(item.id);
      } else {
        for (const item of visible) state.selected.delete(item.id);
      }
      renderFiles();
    });

    els.downloadBtn.addEventListener('click', () => startDownloads());
    els.retryBtn.addEventListener('click', async () => {
      const response = await requestBackground({ type: 'PPD_RETRY_FAILED' }, { retries: 1 });
      if (!response?.ok) {
        showToast(response?.error?.message || '重試失敗，請稍後再試');
        await refreshQueue();
        return;
      }
      if (!response.retried) {
        showToast('目前沒有失敗的項目可重試');
        await refreshQueue();
        return;
      }
      state.retryWatchUntil = Date.now() + 12_000;
      showToast(`已重新排入 ${response.retried} 個失敗項目`);
      await refreshQueue();
    });
    els.clearBtn.addEventListener('click', async () => {
      const response = await requestBackground({ type: 'PPD_CLEAR_FINISHED' }, { retries: 1 });
      if (response?.ok === false) showToast(response.error?.message || '清除失敗，請稍後再試');
      await refreshQueue();
    });
    els.forgetBtn.addEventListener('click', async () => {
      const response = await requestBackground({ type: 'PPD_FORGET_COMPLETED' }, { retries: 1 });
      showToast(response?.ok
        ? '已重設完成紀錄，下次會重新排入全部檔案'
        : (response?.error?.message || '重設失敗，請稍後再試'));
    });
    els.openBtn.addEventListener('click', async () => {
      const response = await requestBackground({ type: 'PPD_OPEN_FOLDER' }, { retries: 1 });
      if (response && response.ok === false) showToast(response.error?.message || '無法開啟下載資料夾');
    });

    els.cancelAllBtn.addEventListener('click', async () => {
      els.cancelAllBtn.disabled = true;
      const response = await requestBackground({ type: 'PPD_CANCEL_ALL' }, { retries: 1 });
      if (response?.ok) {
        showToast(response.canceled ? `已取消 ${response.canceled} 個項目` : '目前沒有可取消的項目');
      } else {
        showToast(response?.error?.message || '取消失敗，請稍後再試');
      }
      await refreshQueue();
    });

    els.queueList.addEventListener('click', async (event) => {
      const button = event.target instanceof Element ? event.target.closest('.ppd-queue-cancel') : null;
      if (!button) return;
      const uid = button.dataset.uid;
      if (!uid || button.disabled) return;
      button.disabled = true;
      const response = await requestBackground({ type: 'PPD_CANCEL_ITEM', uid }, { retries: 1 });
      if (response?.ok) {
        showToast(response.canceled ? '已取消下載' : '此項目已結束，無法取消');
      } else {
        showToast(response?.error?.message || '取消失敗，請稍後再試');
      }
      await refreshQueue();
    });

    els.rootFolderInput.addEventListener('change', () => commitRootFolder());
    els.rootFolderInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        els.rootFolderInput.blur();
      }
    });

    els.engineSelect.addEventListener('change', () => {
      state.settings.downloader = els.engineSelect.value === 'motrix' ? 'motrix' : 'browser';
      applyEngineUI();
      persistEngineSettings();
    });

    els.autoRetryInput.addEventListener('change', () => commitAutoRetry());
    els.autoRetryInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        els.autoRetryInput.blur();
      }
    });

    els.concurrencyInput.addEventListener('change', () => commitConcurrency());
    els.concurrencyInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        els.concurrencyInput.blur();
      }
    });

    els.motrixConnections.addEventListener('change', () => commitMotrixInputs());
    els.motrixConnections.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        els.motrixConnections.blur();
      }
    });

    els.motrixPort.addEventListener('change', () => commitMotrixInputs());
    els.motrixSecret.addEventListener('change', () => commitMotrixInputs());
    els.motrixDir.addEventListener('change', () => {
      commitMotrixInputs();
      if (state.settings.motrixDir && !isAbsoluteStoragePath(state.settings.motrixDir)) {
        showToast('「Motrix 下載目錄」請填完整絕對路徑，例如 D:\\Downloads');
      }
    });
    els.motrixTestBtn.addEventListener('click', () => testMotrixConnection());

    els.fileList.addEventListener('change', (event) => {
      const target = event.target;
      if (!(target instanceof HTMLInputElement) || target.type !== 'checkbox') return;
      const id = target.dataset.id;
      if (!id) return;
      if (target.checked) state.selected.add(id);
      else state.selected.delete(id);
      updateRowSelection(id);
      updateSummary();
    });

    els.fileList.addEventListener('click', (event) => {
      const row = event.target instanceof Element ? event.target.closest('.ppd-row') : null;
      if (!row) return;
      if (event.target instanceof HTMLInputElement) return;
      const id = row.dataset.id;
      if (!id) return;
      if (state.selected.has(id)) state.selected.delete(id);
      else state.selected.add(id);
      updateRowSelection(id);
      updateSummary();
    });

    els.preserveCheck.addEventListener('change', () => {
      state.settings.preserveFolders = els.preserveCheck.checked;
      try {
        chrome.storage.local.set({ preserveFolders: state.settings.preserveFolders });
      } catch {
        // Ignore settings persistence failures.
      }
    });

    updateTheme();
    updateFabVisibility();
  }

  function normalizeRootFolderInput(value) {
    const source = String(value ?? '').trim().replace(/\\/g, '/');
    const segments = [];
    for (const part of source.split('/')) {
      let segment = part.trim()
        .replace(/[\u0000-\u001f\u007f<>:"|?*]/g, '_')
        .replace(/\s+/g, ' ')
        .replace(/[. ]+$/g, '');
      if (!segment || segment === '.' || segment === '..') continue;
      if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i.test(segment)) segment = `_${segment}`;
      if (segment.length > 60) segment = segment.slice(0, 60).replace(/[. ]+$/g, '') || '未命名';
      segments.push(segment);
      if (segments.length >= 4) break;
    }
    const joined = segments.join('/').slice(0, 120).replace(/[. /]+$/g, '');
    return joined || 'PikPak';
  }

  function commitRootFolder() {
    if (!state.els) return;
    const normalized = normalizeRootFolderInput(state.els.rootFolderInput.value);
    state.settings.rootFolder = normalized;
    if (state.els.rootFolderInput.value !== normalized) state.els.rootFolderInput.value = normalized;
    try {
      chrome.storage.local.set({ rootFolder: normalized });
    } catch {
      // Ignore settings persistence failures.
    }
  }

  function normalizeMotrixPort(value) {
    const port = Number(String(value ?? '').trim());
    return Number.isInteger(port) && port > 0 && port <= 65535 ? String(port) : '16800';
  }

  function normalizeConcurrency(value) {
    const text = String(value ?? '').trim();
    if (!text) return '';
    const parsed = Number(text);
    if (!Number.isFinite(parsed) || parsed < 1) return '';
    return String(Math.min(10, Math.floor(parsed)));
  }

  function normalizeAutoRetry(value) {
    const text = String(value ?? '').trim();
    if (!text) return '0';
    const parsed = Number(text);
    if (!Number.isFinite(parsed) || parsed < 0) return '0';
    return String(Math.min(5, Math.floor(parsed)));
  }

  function commitAutoRetry() {
    if (!state.els) return;
    const normalized = normalizeAutoRetry(state.els.autoRetryInput.value);
    state.settings.autoRetry = normalized;
    if (state.els.autoRetryInput.value !== normalized) state.els.autoRetryInput.value = normalized;
    persistEngineSettings();
  }

  function commitConcurrency() {
    if (!state.els) return;
    const raw = String(state.els.concurrencyInput.value ?? '').trim();
    const normalized = normalizeConcurrency(raw);
    state.settings.concurrency = normalized;
    if (state.els.concurrencyInput.value !== normalized) state.els.concurrencyInput.value = normalized;
    if (raw && normalized === '') {
      showToast('同時下載數請填 1～10，留空則自動');
    } else if (raw && normalized === '10' && raw !== '10' && Number(raw) > 10) {
      showToast('同時下載數最多 10 個，已設為 10');
    }
    persistEngineSettings();
  }

  function isAbsoluteStoragePath(value) {
    const text = String(value || '').trim();
    if (!text) return true;
    if (/^[A-Za-z]:[\\/]/.test(text)) return true;
    if (/^\\\\[^\\]+\\[^\\]+/.test(text)) return true;
    return text.startsWith('/');
  }

  function normalizeMotrixConnections(value) {
    const text = String(value ?? '').trim();
    if (!text) return '';
    const parsed = Number(text);
    if (!Number.isFinite(parsed) || parsed < 1) return '';
    return String(Math.min(64, Math.floor(parsed)));
  }

  function readMotrixInputs() {
    if (!state.els) {
      return {
        port: state.settings.motrixPort,
        secret: state.settings.motrixSecret,
        dir: state.settings.motrixDir,
        connections: state.settings.motrixConnections
      };
    }
    return {
      port: normalizeMotrixPort(state.els.motrixPort.value),
      secret: String(state.els.motrixSecret.value || ''),
      dir: String(state.els.motrixDir.value || '').trim(),
      connections: normalizeMotrixConnections(state.els.motrixConnections.value)
    };
  }

  function persistEngineSettings() {
    try {
      chrome.storage.local.set({
        downloader: state.settings.downloader,
        concurrency: state.settings.concurrency,
        autoRetry: state.settings.autoRetry,
        motrixPort: state.settings.motrixPort,
        motrixSecret: state.settings.motrixSecret,
        motrixDir: state.settings.motrixDir,
        motrixConnections: state.settings.motrixConnections
      });
    } catch {
      // Ignore settings persistence failures.
    }
  }

  function commitMotrixInputs() {
    if (!state.els) return;
    const next = readMotrixInputs();
    state.settings.motrixPort = next.port;
    state.settings.motrixSecret = next.secret;
    state.settings.motrixDir = next.dir;
    state.settings.motrixConnections = next.connections;
    if (state.els.motrixPort.value !== next.port) state.els.motrixPort.value = next.port;
    if (state.els.motrixDir.value !== next.dir) state.els.motrixDir.value = next.dir;
    if (state.els.motrixConnections.value !== next.connections) state.els.motrixConnections.value = next.connections;
    persistEngineSettings();
  }

  function applyEngineUI() {
    if (!state.els) return;
    const motrix = state.settings.downloader === 'motrix';
    state.els.motrixBox.hidden = !motrix;
    if (state.els.folderHint) {
      state.els.folderHint.textContent = motrix
        ? '相對於 Motrix 的下載目錄，可用「/」分層，例如：影片/PikPak'
        : '相對於瀏覽器預設下載資料夾，可用「/」分層，例如：影片/PikPak';
    }
    if (state.els.hint) {
      state.els.hint.textContent = motrix ? '由 Motrix 下載' : '由瀏覽器直接下載';
    }
    if (state.els.concurrencyHint) {
      state.els.concurrencyHint.textContent = motrix
        ? '留空 = 跟隨 Motrix 的最大同時下載數'
        : '留空 = 自動（瀏覽器預設 2 個）';
    }
  }

  async function testMotrixConnection() {
    if (!state.els) return;
    commitMotrixInputs();
    const { motrixPort: port, motrixSecret: secret, motrixDir: dir } = state.settings;
    if (dir && !isAbsoluteStoragePath(dir)) {
      state.els.motrixStatus.dataset.kind = 'error';
      state.els.motrixStatus.textContent = '下載目錄請填完整絕對路徑，例如 D:\\Downloads';
      state.els.motrixStatus.title = state.els.motrixStatus.textContent;
      return;
    }
    state.els.motrixTestBtn.disabled = true;
    state.els.motrixStatus.dataset.kind = 'pending';
    state.els.motrixStatus.textContent = '正在連線…';
    state.els.motrixStatus.title = '';
    try {
      const response = await sendRuntimeMessage({
        type: 'PPD_MOTRIX_TEST',
        settings: { port, secret, dir }
      });
      if (response?.ok) {
        const version = response.version ? `aria2 ${response.version}` : '已連線';
        const dirText = response.dir ? `・${response.dir}` : '';
        state.els.motrixStatus.dataset.kind = 'ok';
        state.els.motrixStatus.textContent = `已連線：${version}${dirText}`;
        state.els.motrixStatus.title = state.els.motrixStatus.textContent;
      } else {
        state.els.motrixStatus.dataset.kind = 'error';
        state.els.motrixStatus.textContent = response?.error?.message || '無法連線到 Motrix';
        state.els.motrixStatus.title = state.els.motrixStatus.textContent;
      }
    } catch (error) {
      state.els.motrixStatus.dataset.kind = 'error';
      state.els.motrixStatus.textContent = describeRuntimeError(error, '無法連線到 Motrix');
      state.els.motrixStatus.title = state.els.motrixStatus.textContent;
    } finally {
      state.els.motrixTestBtn.disabled = false;
    }
  }

  function loadSettings() {
    try {
      chrome.storage.local.get({
        preserveFolders: true,
        rootFolder: 'PikPak',
        downloader: 'browser',
        concurrency: '',
        autoRetry: '2',
        motrixPort: '16800',
        motrixSecret: '',
        motrixDir: '',
        motrixConnections: ''
      }, (result) => {
        if (chrome.runtime.lastError) return;
        state.settings.preserveFolders = result.preserveFolders !== false;
        state.settings.rootFolder = normalizeRootFolderInput(result.rootFolder || 'PikPak');
        state.settings.downloader = result.downloader === 'motrix' ? 'motrix' : 'browser';
        state.settings.concurrency = normalizeConcurrency(result.concurrency);
        state.settings.autoRetry = normalizeAutoRetry(result.autoRetry === undefined ? '2' : result.autoRetry);
        state.settings.motrixPort = normalizeMotrixPort(result.motrixPort);
        state.settings.motrixSecret = String(result.motrixSecret || '');
        state.settings.motrixDir = String(result.motrixDir || '').trim();
        state.settings.motrixConnections = normalizeMotrixConnections(result.motrixConnections);
        if (state.els) {
          state.els.preserveCheck.checked = state.settings.preserveFolders;
          state.els.rootFolderInput.value = state.settings.rootFolder;
          state.els.engineSelect.value = state.settings.downloader;
          state.els.concurrencyInput.value = state.settings.concurrency;
          state.els.autoRetryInput.value = state.settings.autoRetry;
          state.els.motrixPort.value = state.settings.motrixPort;
          state.els.motrixSecret.value = state.settings.motrixSecret;
          state.els.motrixDir.value = state.settings.motrixDir;
          state.els.motrixConnections.value = state.settings.motrixConnections;
          applyEngineUI();
        }
      });
    } catch {
      // Default settings are already applied.
    }
  }

  function updateTheme() {
    if (!state.els) return;
    let dark = document.documentElement.classList.contains('dark');
    if (!dark) {
      try {
        const bg = getComputedStyle(document.body || document.documentElement).backgroundColor;
        const match = bg.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?/);
        if (match) {
          const alpha = match[4] === undefined ? 1 : Number(match[4]);
          if (alpha > 0.2) {
            const luminance = 0.2126 * Number(match[1]) + 0.7152 * Number(match[2]) + 0.0722 * Number(match[3]);
            dark = luminance < 70;
          }
        }
      } catch {
        dark = false;
      }
    }
    state.els.root.dataset.theme = dark ? 'dark' : 'light';
  }

  function updateFabVisibility() {
    if (!state.els) return;
    const path = location.pathname;
    const supported = path.startsWith('/drive') || path.startsWith('/s/');
    state.els.fab.hidden = !supported;
    if (!supported && state.panelOpen) closePanel();
  }

  function showAlert(message, kind = 'info') {
    if (!state.els) return;
    if (!message) {
      state.els.alert.hidden = true;
      state.els.alert.textContent = '';
      return;
    }
    state.els.alert.hidden = false;
    state.els.alert.dataset.kind = kind;
    state.els.alert.textContent = message;
  }

  function showToast(message, duration = 2600) {
    if (!state.els || !message) return;
    const toast = state.els.toast;
    toast.textContent = message;
    toast.hidden = false;
    requestAnimationFrame(() => toast.classList.add('is-visible'));
    if (state.toastTimer) clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => {
      toast.classList.remove('is-visible');
      setTimeout(() => {
        if (!toast.classList.contains('is-visible')) toast.hidden = true;
      }, 200);
    }, duration);
  }

  function setSubtitle(text) {
    if (state.els) state.els.subtitle.textContent = text || 'PikPak 網頁下載器';
  }

  // 按下「重試失敗」後若很快又回到失敗狀態，直接跳出實際的失敗原因，避免看起來像「按了沒反應」。
  function checkRetryOutcome(summary) {
    if (!state.retryWatchUntil) return;
    if (Date.now() > state.retryWatchUntil) {
      state.retryWatchUntil = 0;
      return;
    }
    const errorCount = Number(summary?.counts?.error) || 0;
    if (errorCount <= 0) return;
    state.retryWatchUntil = 0;
    const failed = (summary.items || []).find((item) => item && item.status === 'error' && item.error);
    showToast(`重試後仍失敗：${failed?.error || '請查看佇列中的失敗原因'}`, 5200);
  }

  function showExtensionReloadedNotice() {
    if (state.reloadNoticeShown) return;
    state.reloadNoticeShown = true;
    setSubtitle('擴充功能已重新載入');
    showAlert('擴充功能已重新載入或更新，請按 F5 重新整理此頁面後再試。', 'warning');
  }

  function getVisibleItems() {
    const query = state.search.trim().toLowerCase();
    if (!query) return state.items;
    return state.items.filter((item) => item.name.toLowerCase().includes(query));
  }

  function getSelectedBytes() {
    let total = 0;
    for (const item of state.items) {
      if (state.selected.has(item.id) && item.kind !== 'folder') total += Number(item.size) || 0;
    }
    return total;
  }

  function updateRowSelection(id) {
    if (!state.els) return;
    const rows = state.els.fileList.querySelectorAll('.ppd-row');
    for (const row of rows) {
      if (row.dataset.id !== id) continue;
      const selected = state.selected.has(id);
      row.classList.toggle('is-selected', selected);
      const checkbox = row.querySelector('input[type="checkbox"]');
      if (checkbox) checkbox.checked = selected;
      break;
    }
  }

  function updateSummary() {
    if (!state.els) return;
    const selectedCount = state.selected.size;
    const visible = getVisibleItems();
    const selectedBytes = getSelectedBytes();

    if (state.scanning) {
      state.els.summaryMain.textContent = '正在讀取目前資料夾…';
      state.els.summarySub.textContent = '';
    } else if (state.items.length) {
      state.els.summaryMain.textContent = `共 ${state.items.length} 個項目`;
      state.els.summarySub.textContent = selectedCount
        ? `已選 ${selectedCount} 個・${formatBytes(selectedBytes)}`
        : '尚未選取';
    } else {
      state.els.summaryMain.textContent = state.unsupportedMessage ? '不支援的頁面' : (state.errorMessage ? '讀取失敗' : '尚未載入');
      state.els.summarySub.textContent = '';
    }

    if (visible.length) {
      const selectedVisible = visible.filter((item) => state.selected.has(item.id)).length;
      state.els.selectAll.checked = selectedVisible === visible.length;
      state.els.selectAll.indeterminate = selectedVisible > 0 && selectedVisible < visible.length;
      state.els.selectAll.disabled = false;
    } else {
      state.els.selectAll.checked = false;
      state.els.selectAll.indeterminate = false;
      state.els.selectAll.disabled = true;
    }

    state.els.downloadBtn.disabled = state.scanning || state.busy || selectedCount === 0;
    state.els.downloadBtn.textContent = selectedCount ? `下載選取 (${selectedCount})` : '下載選取';
  }

  function createRow(item) {
    const row = document.createElement('div');
    row.className = `ppd-row${state.selected.has(item.id) ? ' is-selected' : ''}`;
    row.dataset.id = item.id;
    row.setAttribute('role', 'listitem');

    const checkWrap = document.createElement('span');
    checkWrap.className = 'ppd-check';
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.checked = state.selected.has(item.id);
    checkbox.dataset.id = item.id;
    checkbox.setAttribute('aria-label', `選取 ${item.name}`);
    checkWrap.appendChild(checkbox);

    const icon = document.createElement('span');
    icon.className = `ppd-file-icon${item.kind === 'folder' ? ' is-folder' : ''}`;
    icon.innerHTML = item.kind === 'folder' ? ICONS.folder : ICONS.file;

    const main = document.createElement('div');
    main.className = 'ppd-file-main';
    const nameEl = document.createElement('div');
    nameEl.className = 'ppd-file-name';
    nameEl.textContent = item.name;
    nameEl.title = item.name;
    const metaEl = document.createElement('div');
    metaEl.className = 'ppd-file-meta';
    metaEl.textContent = item.kind === 'folder' ? '資料夾・下載時遞迴掃描' : formatBytes(item.size);
    main.appendChild(nameEl);
    main.appendChild(metaEl);

    const tag = document.createElement('span');
    tag.className = 'ppd-type-tag';
    if (item.kind === 'folder') {
      tag.textContent = '資料夾';
    } else {
      const dot = item.name.lastIndexOf('.');
      tag.textContent = dot > 0 && item.name.length - dot <= 12 ? item.name.slice(dot) : '檔案';
    }

    row.appendChild(checkWrap);
    row.appendChild(icon);
    row.appendChild(main);
    row.appendChild(tag);
    return row;
  }

  function renderEmpty() {
    if (!state.els) return;
    let title = '沒有檔案';
    let text = '此資料夾目前沒有可下載的項目。';
    let show = false;

    if (state.scanning) {
      show = true;
      title = '正在讀取目前資料夾…';
      text = '正在向 PikPak 取得檔案清單。';
    } else if (state.unsupportedMessage) {
      show = true;
      title = '目前頁面不支援';
      text = state.unsupportedMessage;
    } else if (state.errorMessage) {
      show = true;
      title = '無法載入檔案';
      text = state.errorMessage;
    } else if (state.needsPassCode) {
      show = true;
      title = '需要分享密碼';
      text = '請在上方輸入分享密碼，然後按「解鎖」。';
    } else if (state.items.length && state.search.trim()) {
      show = true;
      title = '找不到符合的檔案';
      text = '試試其他搜尋關鍵字。';
    } else if (!state.items.length) {
      show = true;
    }

    state.els.empty.hidden = !show;
    state.els.emptyTitle.textContent = title;
    state.els.emptyText.textContent = text;
  }

  function renderFiles() {
    if (!state.els) return;
    const visible = getVisibleItems();
    state.els.fileList.textContent = '';

    if (visible.length) {
      state.els.empty.hidden = true;
      state.els.fileList.hidden = false;
      const fragment = document.createDocumentFragment();
      for (const item of visible) fragment.appendChild(createRow(item));
      state.els.fileList.appendChild(fragment);
    } else {
      state.els.fileList.hidden = true;
      renderEmpty();
    }
    updateSummary();
  }

  function statusLabel(status) {
    switch (status) {
      case 'pending': return '等待中';
      case 'resolving': return '取得連結';
      case 'downloading': return '下載中';
      case 'complete': return '完成';
      case 'error': return '失敗';
      case 'canceled': return '已取消';
      default: return status || '等待中';
    }
  }

  function renderQueue() {
    if (!state.els) return;
    const summary = state.queue;
    if (!summary || !summary.counts || summary.counts.total === 0) {
      state.els.queue.hidden = true;
      updateFabBadge(null);
      return;
    }

    const counts = summary.counts;
    state.els.queue.hidden = false;
    const countParts = [
      `下載中 ${counts.downloading + counts.resolving}`,
      `等待 ${counts.pending}`,
      `完成 ${counts.complete}`,
      `失敗 ${counts.error}`
    ];
    if (counts.canceled) countParts.push(`已取消 ${counts.canceled}`);
    state.els.queueCounts.textContent = countParts.join('・');
    const percent = Math.round(Math.max(0, Math.min(1, Number(summary.progress) || 0)) * 100);
    state.els.progressBar.style.width = `${percent}%`;
    state.els.progress.setAttribute('aria-valuenow', String(percent));

    if (summary.pausedReason) {
      state.els.queuePaused.hidden = false;
      state.els.queuePaused.textContent = `佇列已暫停：${summary.pausedReason} 請處理後按「重試失敗」繼續。`;
    } else if (summary.motrixWarning) {
      state.els.queuePaused.hidden = false;
      state.els.queuePaused.textContent = `${summary.motrixWarning} 正在自動重試連線，恢復後佇列會自動繼續。`;
    } else {
      state.els.queuePaused.hidden = true;
      state.els.queuePaused.textContent = '';
    }

    state.els.queueList.textContent = '';
    for (const item of summary.items || []) {
      const row = document.createElement('div');
      row.className = 'ppd-queue-item';

      const main = document.createElement('div');
      main.className = 'ppd-queue-item-main';
      const name = document.createElement('div');
      name.className = 'ppd-queue-item-name';
      name.textContent = item.name;
      name.title = item.name;
      const meta = document.createElement('div');
      meta.className = 'ppd-queue-item-meta';
      if (item.status === 'error') {
        meta.textContent = item.error || '下載失敗';
      } else if (item.status === 'downloading') {
        meta.textContent = `${formatBytes(item.receivedBytes)} / ${formatBytes(item.totalBytes || item.size)}`;
      } else if (item.status === 'pending' && item.retryCount > 0) {
        meta.textContent = `等待自動重試（第 ${item.retryCount} 次）`;
      } else {
        meta.textContent = formatBytes(item.size);
      }
      main.appendChild(name);
      main.appendChild(meta);

      const chip = document.createElement('span');
      chip.className = 'ppd-status-chip';
      chip.dataset.status = item.status;
      chip.textContent = statusLabel(item.status);
      if (item.status === 'error' && item.error) chip.title = item.error;

      const actions = document.createElement('div');
      actions.className = 'ppd-queue-item-actions';
      actions.appendChild(chip);
      if (item.status === 'pending' || item.status === 'resolving' || item.status === 'downloading') {
        const cancelBtn = document.createElement('button');
        cancelBtn.type = 'button';
        cancelBtn.className = 'ppd-queue-cancel';
        cancelBtn.dataset.uid = item.uid;
        cancelBtn.title = '取消這個下載';
        cancelBtn.setAttribute('aria-label', `取消 ${item.name}`);
        cancelBtn.textContent = '取消';
        actions.appendChild(cancelBtn);
      }

      row.appendChild(main);
      row.appendChild(actions);
      state.els.queueList.appendChild(row);
    }

    const activeCount = Number(counts.active) || 0;
    state.els.cancelAllBtn.disabled = activeCount === 0;
    state.els.cancelAllBtn.textContent = activeCount ? `取消全部 (${activeCount})` : '取消全部';
    const finishedCount = counts.complete + counts.error + counts.canceled;
    const retryableCount = (Number(counts.error) || 0) + (Number(summary.retryWaiting) || 0);
    state.els.retryBtn.disabled = retryableCount === 0;
    state.els.retryBtn.textContent = retryableCount ? `重試失敗 (${retryableCount})` : '重試失敗';
    state.els.clearBtn.disabled = finishedCount === 0;
    state.els.clearBtn.textContent = finishedCount ? `清除已結束 (${finishedCount})` : '清除已結束';
    updateFabBadge(counts);
  }

  function updateFabBadge(counts) {
    if (!state.els) return;
    let active = 0;
    if (counts && typeof counts === 'object') {
      active = Number(counts.active) || ((Number(counts.pending) || 0) + (Number(counts.resolving) || 0) + (Number(counts.downloading) || 0));
    } else if (state.queue?.counts) {
      const current = state.queue.counts;
      active = Number(current.active) || 0;
    }
    if (active > 0) {
      state.els.fabBadge.hidden = false;
      state.els.fabBadge.textContent = active > 99 ? '99+' : String(active);
    } else {
      state.els.fabBadge.hidden = true;
      state.els.fabBadge.textContent = '0';
    }
  }

  async function refreshQueue() {
    const seq = state.queueSeq + 1;
    state.queueSeq = seq;
    state.queuePending = true;
    try {
      const response = await sendRuntimeMessage({ type: 'PPD_GET_QUEUE' });
      if (seq !== state.queueSeq) return;
      if (response?.ok && response.summary) {
        state.queue = response.summary;
        renderQueue();
        checkRetryOutcome(response.summary);
      }
    } catch (error) {
      if (error?.code === 'CONTEXT_INVALIDATED') {
        stopQueuePolling();
        showExtensionReloadedNotice();
      }
      // The service worker may be waking up; the next poll will retry.
    } finally {
      if (seq === state.queueSeq) state.queuePending = false;
    }
  }

  function startQueuePolling() {
    if (state.queueTimer) return;
    state.queueTimer = setInterval(() => {
      if (state.panelOpen) {
        updateTheme();
        if (!state.queuePending) refreshQueue();
      }
    }, 1200);
  }

  function stopQueuePolling() {
    if (state.queueTimer) {
      clearInterval(state.queueTimer);
      state.queueTimer = null;
    }
  }

  async function scanCurrent({ passCode = state.passCode } = {}) {
    if (state.scanning || state.busy) {
      state.pendingRescan = true;
      return;
    }

    state.scanning = true;
    state.errorMessage = '';
    state.unsupportedMessage = '';
    state.needsPassCode = false;
    state.items = [];
    state.selected.clear();
    state.passCode = typeof passCode === 'string' ? passCode.trim() : '';
    if (state.els) {
      state.els.passcode.hidden = true;
      state.els.fileList.textContent = '';
      state.els.empty.hidden = true;
    }
    setSubtitle('正在讀取頁面資訊…');
    showAlert('正在讀取目前資料夾…', 'info');
    renderFiles();
    updateSummary();

    try {
      const context = await getContextWithAuth();
      if (context.pageType === 'share' && context.shareId && context.shareId !== state.shareId) {
        state.shareId = context.shareId;
        state.passCodeToken = '';
        state.shareTitle = '';
        if (!state.passCode) state.passCode = '';
      }
      state.context = context;

      if (context.mode === 'unsupported') {
        state.unsupportedMessage = '目前只支援 PikPak「全部檔案」、最近添加與分享頁面。請切換到「全部檔案」頁面後再試。';
        setSubtitle('不支援的頁面');
        showAlert(state.unsupportedMessage, 'error');
        return;
      }

      if (context.pageType === 'drive' && !context.auth?.accessToken) {
        state.errorMessage = '請先登入 PikPak 網頁版，再重新整理頁面。';
        setSubtitle('尚未登入');
        showAlert(state.errorMessage, 'error');
        return;
      }

      setSubtitle(context.pageType === 'share' ? '正在讀取分享頁面…' : '正在讀取網盤資料夾…');
      const response = await sendRuntimeMessage({
        type: 'PPD_SCAN_CURRENT',
        context,
        auth: context.auth,
        passCode: state.passCode,
        passCodeToken: state.passCodeToken || ''
      });

      if (response?.ok) {
        state.items = Array.isArray(response.items) ? response.items : [];
        state.rootName = response.rootName || 'PikPak';
        state.shareTitle = response.shareTitle || context.title || '';
        state.passCodeToken = response.passCodeToken || context.passCodeToken || '';
        state.context = { ...context, passCodeToken: state.passCodeToken, title: state.shareTitle };
        state.needsPassCode = false;
        state.errorMessage = '';
        state.unsupportedMessage = '';
        if (state.els) state.els.passcode.hidden = true;
        if (state.passCode && state.els) {
          state.els.passcodeInput.value = '';
        }
        setSubtitle(response.contextLabel || (context.pageType === 'share' ? '分享頁面' : '網盤資料夾'));
        showAlert('', 'info');
        renderFiles();
      } else if (response?.needsPassCode) {
        state.needsPassCode = true;
        state.items = [];
        state.selected.clear();
        state.passCodeToken = '';
        if (state.els) {
          state.els.passcode.hidden = false;
          if (!state.els.passcodeInput.value) setTimeout(() => state.els.passcodeInput.focus(), 50);
        }
        setSubtitle('分享需要密碼');
        showAlert(response.message || '此分享需要密碼。', 'warning');
        renderFiles();
      } else {
        const message = response?.error?.message || '讀取失敗，請稍後再試。';
        state.errorMessage = message;
        setSubtitle('讀取失敗');
        showAlert(message, 'error');
        renderFiles();
      }
    } catch (error) {
      const message = describeRuntimeError(error, '無法與擴充功能背景連線，請重新整理頁面後再試。');
      if (error?.code === 'CONTEXT_INVALIDATED') state.reloadNoticeShown = true;
      state.errorMessage = message;
      setSubtitle(error?.code === 'CHANNEL_CLOSED' ? '背景服務重新啟動中' : '連線失敗');
      showAlert(message, 'error');
      renderFiles();
    } finally {
      state.scanning = false;
      renderFiles();
      updateSummary();
      if (state.pendingRescan) {
        state.pendingRescan = false;
        if (state.panelOpen) setTimeout(() => scanCurrent(), 150);
      }
    }
  }

  async function unlockShare() {
    if (!state.els) return;
    const code = state.els.passcodeInput.value.trim();
    if (!code) {
      showToast('請先輸入分享密碼');
      state.els.passcodeInput.focus();
      return;
    }
    state.passCode = code;
    await scanCurrent({ passCode: code });
  }

  async function startDownloads() {
    if (state.busy || state.scanning) return;
    if (!state.selected.size) {
      showToast('請先選取要下載的檔案或資料夾');
      return;
    }
    if (!state.context) {
      showToast('尚未取得頁面資訊，請先重新整理');
      return;
    }

    const selectedItems = state.items
      .filter((item) => state.selected.has(item.id))
      .map((item) => ({ id: item.id, kind: item.kind, name: item.name, size: item.size }));
    if (!selectedItems.length) {
      showToast('請先選取要下載的檔案或資料夾');
      return;
    }

    if (state.settings.downloader === 'motrix') {
      commitMotrixInputs();
      if (state.settings.motrixDir && !isAbsoluteStoragePath(state.settings.motrixDir)) {
        showAlert('「Motrix 下載目錄」需填寫完整絕對路徑（例如 D:\\Downloads），或留空改用 Motrix 預設下載目錄。', 'error');
        showToast('請檢查 Motrix 下載目錄設定');
        return;
      }
    }

    state.busy = true;
    updateSummary();
    setSubtitle('正在建立下載清單…');
    showAlert('正在掃描選取的項目，請稍候…', 'info');

    try {
      const rootFolder = normalizeRootFolderInput(state.els?.rootFolderInput?.value ?? state.settings.rootFolder);
      state.settings.rootFolder = rootFolder;
      if (state.els && state.els.rootFolderInput.value !== rootFolder) state.els.rootFolderInput.value = rootFolder;
      commitMotrixInputs();
      commitConcurrency();
      commitAutoRetry();
      const downloader = state.settings.downloader === 'motrix' ? 'motrix' : 'browser';
      const options = {
        preserveFolders: state.settings.preserveFolders,
        rootFolder,
        rootName: state.rootName || 'PikPak',
        passCode: state.passCode || '',
        passCodeToken: state.passCodeToken || '',
        downloader,
        concurrency: state.settings.concurrency || '',
        motrix: {
          port: state.settings.motrixPort,
          secret: state.settings.motrixSecret,
          dir: state.settings.motrixDir,
          connections: state.settings.motrixConnections
        }
      };
      const context = {
        ...state.context,
        passCodeToken: options.passCodeToken,
        title: state.shareTitle || state.context.title || ''
      };
      const response = await sendRuntimeMessage({
        type: 'PPD_START_DOWNLOADS',
        context,
        auth: state.context.auth,
        items: selectedItems,
        options
      });

      if (response?.ok) {
        const errorCount = Array.isArray(response.errors) ? response.errors.length : 0;
        const firstFailedName = errorCount ? String(response.errors[0]?.name || '') : '';
        const suffix = errorCount
          ? ` 有 ${errorCount} 個子資料夾掃描失敗${firstFailedName ? `（例如：${firstFailedName}）` : ''}，可重新整理後再試。`
          : '';
        const engineLabel = downloader === 'motrix' ? '（Motrix）' : '';
        const skipCount = Number(response.skippedCompleted) || 0;
        const activeCount = Number(response.skippedActive) || 0;
        const resumedCount = Number(response.resumed) || 0;
        const skipParts = [];
        if (skipCount) skipParts.push(`已跳過 ${skipCount} 個先前下載完成的檔案`);
        if (activeCount) skipParts.push(`已略過 ${activeCount} 個已在佇列中的檔案`);
        if (resumedCount) skipParts.push(`接續 ${resumedCount} 個未完成的下載`);
        const skipText = skipParts.length ? ` ${skipParts.join('，')}。` : '';
        if (!response.queued && skipParts.length) {
          showAlert(`沒有新的檔案需要下載：${skipParts.join('，')}。`, 'success');
          setSubtitle('全部檔案都已下載或已在佇列中');
          showToast('沒有新檔案需要下載');
          await refreshQueue();
          return;
        }
        showAlert(`已加入 ${response.queued} 個檔案到下載佇列${engineLabel}。${suffix}${skipText}`, errorCount ? 'warning' : 'success');
        setSubtitle('下載佇列已更新');
        showToast(downloader === 'motrix' ? `已交給 Motrix 下載 ${response.queued} 個檔案` : `已開始下載 ${response.queued} 個檔案`);
        await refreshQueue();
      } else if (response?.needsPassCode || response?.error?.needsPassCode) {
        state.needsPassCode = true;
        state.passCodeToken = '';
        if (state.els) {
          state.els.passcode.hidden = false;
          setTimeout(() => state.els.passcodeInput.focus(), 50);
        }
        const message = response?.error?.message || response?.message || '分享密碼已失效，請重新輸入。';
        showAlert(message, 'warning');
        setSubtitle('分享需要密碼');
        renderFiles();
      } else {
        const message = response?.error?.message || '建立下載清單失敗，請稍後再試。';
        showAlert(message, 'error');
        setSubtitle('建立下載清單失敗');
      }
    } catch (error) {
      const message = describeRuntimeError(error, '無法與擴充功能背景連線，請重新整理頁面後再試。');
      if (error?.code === 'CONTEXT_INVALIDATED') state.reloadNoticeShown = true;
      showAlert(message, 'error');
      setSubtitle(error?.code === 'CHANNEL_CLOSED' ? '背景服務重新啟動中' : '建立下載清單失敗');
    } finally {
      state.busy = false;
      updateSummary();
    }
  }

  function openPanel() {
    ensureUI();
    state.panelOpen = true;
    state.els.panel.hidden = false;
    state.els.fab.setAttribute('aria-expanded', 'true');
    updateTheme();
    updateFabVisibility();
    refreshQueue();
    startQueuePolling();
    if (!state.scanning && !state.busy) {
      scanCurrent({ passCode: state.passCode });
    }
  }

  function closePanel() {
    if (!state.els) return;
    state.panelOpen = false;
    state.els.panel.hidden = true;
    state.els.fab.setAttribute('aria-expanded', 'false');
    stopQueuePolling();
  }

  function togglePanel() {
    ensureUI();
    if (state.panelOpen) closePanel();
    else openPanel();
  }

  function handleUrlChange() {
    if (location.href === state.lastUrl) return;
    state.lastUrl = location.href;
    updateFabVisibility();
    const pathParts = location.pathname.split('/').filter(Boolean);
    const nextShareId = pathParts[0] === 's' ? (pathParts[1] || '') : '';
    const sameShare = Boolean(nextShareId && nextShareId === state.shareId);
    state.passCode = sameShare ? state.passCode : '';
    state.passCodeToken = sameShare ? state.passCodeToken : '';
    state.shareId = nextShareId;
    state.shareTitle = sameShare ? state.shareTitle : '';
    state.items = [];
    state.selected.clear();
    if (state.panelOpen) {
      state.pendingRescan = true;
      if (!state.scanning && !state.busy) {
        state.pendingRescan = false;
        setTimeout(() => scanCurrent(), 200);
      }
    }
  }

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (!message || typeof message.type !== 'string') return false;

    if (message.type === 'PPD_TOGGLE_PANEL') {
      const supported = location.pathname.startsWith('/drive') || location.pathname.startsWith('/s/');
      if (!supported) {
        sendResponse({ ok: false, unsupported: true });
        return false;
      }
      ensureUI();
      togglePanel();
      sendResponse({ ok: true });
      return false;
    }

    if (message.type === 'PPD_REQUEST_AUTH') {
      sendResponse({ ok: true, auth: readAuth(), context: fallbackContext() });
      return false;
    }

    if (message.type === 'PPD_SCAN_PROGRESS') {
      if (state.panelOpen) {
        const folder = message.currentFolder ? `：${message.currentFolder}` : '';
        showAlert(`正在掃描${folder}（已找到 ${message.files || 0} 個檔案）`, 'info');
        setSubtitle('正在掃描選取的資料夾…');
      }
      return false;
    }

    if (message.type === 'PPD_QUEUE_UPDATED') {
      updateFabBadge(message.counts || null);
      if (state.panelOpen) refreshQueue();
      return false;
    }

    return false;
  });

  window.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && state.panelOpen) closePanel();
  }, true);

  window.addEventListener('unhandledrejection', (event) => {
    const code = event?.reason?.code;
    if (code === 'CHANNEL_CLOSED' || code === 'CONTEXT_INVALIDATED') {
      // 頁面切換或 Service Worker 重新啟動造成的通道中斷屬於預期情況，不列為未捕捉錯誤。
      event.preventDefault();
    }
  });

  function initialize() {
    ensureUI();
    loadSettings();
    updateTheme();
    updateFabVisibility();
    state.lastUrl = location.href;
    setInterval(handleUrlChange, 700);
    refreshQueue();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initialize, { once: true });
  } else {
    initialize();
  }
})();








