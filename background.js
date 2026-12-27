import { createError, toPublicError } from './lib/errors.js';
import {
  getDriveEntry,
  getShareFileInfo,
  isAccessTokenExpired,
  listDriveFolder,
  listDriveRecent,
  listShareFolder,
  pickDownloadUrl,
  resolveShare
} from './lib/pikpak-api.js';
import { buildDownloadPath, normalizeRootFolder, sanitizeSegment, summarizeItems } from './lib/files.js';
import {
  joinMotrixDir,
  motrixAddUri,
  motrixForceRemove,
  motrixGetGlobalOption,
  motrixListTasks,
  motrixTestConnection,
  motrixTellStatus,
  normalizeMotrixConfig,
  splitRelativePath
} from './lib/motrix.js';

const QUEUE_SESSION_KEY = 'ppdQueueV1';
const MOTRIX_ALARM = 'ppd-motrix-poll';
const RETRY_ALARM = 'ppd-retry-wake';
const AUTO_RETRY_MAX = 5;
const AUTO_RETRY_DEFAULT = 2;
const AUTO_RETRY_DELAYS_MS = [3000, 8000, 20000, 30000, 60000];
const MAX_FILES = 5000;
const MAX_SCAN_DEPTH = 30;
const MAX_CONCURRENT_DOWNLOADS = 2;
const MAX_CONCURRENT_MOTRIX_FALLBACK = 2;
const MAX_CONCURRENT_MOTRIX_CAP = 5;
const MOTRIX_OPTION_CACHE_TTL_MS = 30_000;
const MOTRIX_WARNING_THRESHOLD = 3;
const AUTH_CACHE_TTL_MS = 45_000;
const TERMINAL_STATUSES = new Set(['complete', 'error', 'canceled']);
const LEDGER_KEY = 'ppdDownloadLedger';
const LEDGER_LIMIT = 20000;
const LEDGER_PATH_DEPTH = 12;
const LONG_RUNNING_MESSAGE_TYPES = new Set(['PPD_SCAN_CURRENT', 'PPD_START_DOWNLOADS', 'PPD_MOTRIX_TEST', 'PPD_CANCEL_ALL', 'PPD_CANCEL_ITEM']);
const KEEP_ALIVE_INTERVAL_MS = 20_000;

const authCache = new Map();
let queue = [];
let queueLoaded = false;
let queueLoadingPromise = null;
let writeChain = Promise.resolve();
let pumping = false;
let queuePausedReason = '';
let motrixWarning = '';
let motrixFailureStreak = 0;
let motrixAlarmActive = false;
const motrixOptionCache = new Map();
let ledger = null;
let ledgerLoadingPromise = null;
let ledgerWriteChain = Promise.resolve();
let retryWakeTimer = null;
let retryWakeAt = 0;
let retryAlarmAt = 0;

async function getAutoRetryLimit() {
  try {
    const stored = await chrome.storage.local.get({ autoRetry: String(AUTO_RETRY_DEFAULT) });
    const raw = stored?.autoRetry;
    if (raw === undefined || raw === null) return AUTO_RETRY_DEFAULT;
    const value = Number(raw);
    if (!Number.isFinite(value)) return AUTO_RETRY_DEFAULT;
    return Math.max(0, Math.min(AUTO_RETRY_MAX, Math.floor(value)));
  } catch {
    return AUTO_RETRY_DEFAULT;
  }
}

async function scheduleAutoRetry(item) {
  if (!item) return false;
  const limit = await getAutoRetryLimit();
  const used = Math.max(0, Math.floor(Number(item.retryCount) || 0));
  if (limit <= 0 || used >= limit) return false;
  const delay = AUTO_RETRY_DELAYS_MS[Math.min(used, AUTO_RETRY_DELAYS_MS.length - 1)];
  if (item.downloader !== 'motrix' && item.downloadId !== null && item.downloadId !== undefined) {
    item.resumeDownloadId = item.downloadId;
  }
  item.retryCount = used + 1;
  item.status = 'pending';
  item.nextRetryAt = Date.now() + delay;
  item.error = null;
  item.errorCode = null;
  item.downloadId = null;
  item.motrixGid = null;
  item.motrixReceived = 0;
  item.updatedAt = Date.now();
  return true;
}

function syncRetryWake() {
  let earliest = 0;
  for (const item of queue) {
    if (!item || item.status !== 'pending' || !item.nextRetryAt) continue;
    if (item.downloader === 'motrix' && item.motrixGid) continue;
    if (!earliest || item.nextRetryAt < earliest) earliest = item.nextRetryAt;
  }

  if (!earliest) {
    if (retryWakeTimer) {
      clearTimeout(retryWakeTimer);
      retryWakeTimer = null;
    }
    retryWakeAt = 0;
    if (retryAlarmAt) {
      retryAlarmAt = 0;
      try {
        if (chrome.alarms?.clear) {
          const result = chrome.alarms.clear(RETRY_ALARM);
          if (result && typeof result.catch === 'function') result.catch(() => {});
        }
      } catch {
        // Ignore alarm failures.
      }
    }
    return;
  }

  if (!retryWakeTimer || retryWakeAt !== earliest) {
    if (retryWakeTimer) clearTimeout(retryWakeTimer);
    retryWakeAt = earliest;
    const delay = Math.max(0, earliest - Date.now()) + 50;
    retryWakeTimer = setTimeout(() => {
      retryWakeTimer = null;
      retryWakeAt = 0;
      pumpQueue().catch((error) => {
        console.warn('[PikPak Downloader] retry wake error:', error?.code || error?.message || 'unknown');
      });
    }, delay);
    if (retryWakeTimer && typeof retryWakeTimer.unref === 'function') retryWakeTimer.unref();
  }

  if (retryAlarmAt !== earliest) {
    retryAlarmAt = earliest;
    try {
      if (chrome.alarms?.create) {
        const result = chrome.alarms.create(RETRY_ALARM, { when: earliest + 500 });
        if (result && typeof result.catch === 'function') result.catch(() => {});
      }
    } catch {
      // Ignore alarm failures; the panel polling also wakes due retries.
    }
  }
}

function normalizePathKey(value) {
  return String(value || '')
    .replace(/\\/g, '/')
    .replace(/^[A-Za-z]:\//, '')
    .replace(/^\/+/, '')
    .trim()
    .toLowerCase();
}

function buildLedgerKey(item) {
  if (!item) return '';
  const context = item.context || {};
  const size = Number(item.size) || 0;
  return `${context.pageType || 'drive'}:${item.fileId || ''}|${normalizePathKey(item.relativePath)}|${size}`;
}

async function loadLedger() {
  if (ledger) return ledger;
  if (ledgerLoadingPromise) return ledgerLoadingPromise;
  ledgerLoadingPromise = (async () => {
    try {
      const stored = await chrome.storage.local.get(LEDGER_KEY);
      const value = stored?.[LEDGER_KEY];
      ledger = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
    } catch {
      ledger = {};
    }
  })();
  try {
    await ledgerLoadingPromise;
  } finally {
    ledgerLoadingPromise = null;
  }
  return ledger;
}

function persistLedger() {
  const snapshot = ledger && typeof ledger === 'object' ? ledger : {};
  ledgerWriteChain = ledgerWriteChain
    .then(() => chrome.storage.local.set({ [LEDGER_KEY]: snapshot }))
    .catch(() => {});
  return ledgerWriteChain;
}

async function markLedgerComplete(item) {
  if (!item) return;
  const store = await loadLedger();
  const key = buildLedgerKey(item);
  if (!key) return;
  store[key] = {
    at: Date.now(),
    name: String(item.name || ''),
    path: String(item.relativePath || ''),
    size: Number(item.size) || 0
  };
  const keys = Object.keys(store);
  if (keys.length > LEDGER_LIMIT) {
    keys
      .sort((a, b) => (Number(store[a]?.at) || 0) - (Number(store[b]?.at) || 0))
      .slice(0, keys.length - LEDGER_LIMIT)
      .forEach((oldKey) => { delete store[oldKey]; });
  }
  await persistLedger();
}

async function clearLedger() {
  ledger = {};
  await persistLedger();
  return true;
}

function indexDownloadSuffixes(list) {
  const map = new Map();
  for (const entry of list || []) {
    if (!entry || entry.exists === false) continue;
    const parts = normalizePathKey(entry.filename).split('/').filter(Boolean);
    if (!parts.length) continue;
    const depth = Math.min(parts.length, LEDGER_PATH_DEPTH);
    for (let index = 1; index <= depth; index += 1) {
      const suffix = parts.slice(parts.length - index).join('/');
      if (suffix && !map.has(suffix)) map.set(suffix, entry);
    }
  }
  return map;
}

async function prepareItemsForQueue(items, downloader, motrixConfig = null) {
  const list = Array.isArray(items) ? items : [];
  if (!list.length) return { items: list, skippedCompleted: 0, skippedActive: 0, resumed: 0 };

  let completeIndex = new Map();
  let interruptedIndex = new Map();
  try {
    const history = await chrome.downloads.search({});
    const all = Array.isArray(history) ? history : [];
    completeIndex = indexDownloadSuffixes(all.filter((entry) => entry?.state === 'complete'));
    interruptedIndex = indexDownloadSuffixes(all.filter((entry) => entry?.state === 'interrupted'));
  } catch {
    completeIndex = new Map();
    interruptedIndex = new Map();
  }

  let motrixFiles = [];
  if (downloader === 'motrix' && motrixConfig) {
    try {
      const tasks = await motrixListTasks({
        port: motrixConfig.port,
        secret: motrixConfig.secret
      });
      motrixFiles = tasks.flatMap((task) => (task.paths || []).map((filePath) => ({
        filename: filePath,
        state: task.status === 'complete' ? 'complete' : task.status === 'removed' ? 'removed' : 'in_progress'
      })));
    } catch {
      motrixFiles = [];
    }
  }
  const motrixCompleteIndex = indexDownloadSuffixes(motrixFiles.filter((entry) => entry.state === 'complete'));
  const motrixActiveIndex = indexDownloadSuffixes(motrixFiles.filter((entry) => entry.state === 'in_progress'));

  const store = await loadLedger();
  const activeKeys = new Set(
    queue
      .filter((entry) => entry && !TERMINAL_STATUSES.has(entry.status))
      .map((entry) => buildLedgerKey(entry))
      .filter(Boolean)
  );

  const kept = [];
  let skippedCompleted = 0;
  let skippedActive = 0;
  let resumed = 0;

  for (const item of list) {
    const ledgerKey = buildLedgerKey(item);
    const suffix = normalizePathKey(item.relativePath);
    if (activeKeys.has(ledgerKey)) {
      skippedActive += 1;
      continue;
    }

    if (store[ledgerKey]) {
      skippedCompleted += 1;
      continue;
    }

    if (downloader === 'motrix' && suffix && motrixCompleteIndex.has(suffix)) {
      store[ledgerKey] = {
        at: Date.now(),
        name: String(item.name || ''),
        path: String(item.relativePath || ''),
        size: Number(item.size) || 0
      };
      skippedCompleted += 1;
      continue;
    }

    if (downloader === 'motrix' && suffix && motrixActiveIndex.has(suffix)) {
      skippedActive += 1;
      continue;
    }

    if (suffix && completeIndex.has(suffix)) {
      // The browser still has a completed record for this exact file/path: trust it, and remember it.
      store[ledgerKey] = {
        at: Date.now(),
        name: String(item.name || ''),
        path: String(item.relativePath || ''),
        size: Number(item.size) || 0
      };
      skippedCompleted += 1;
      continue;
    }

    const interruptedEntry = suffix ? interruptedIndex.get(suffix) : null;
    if (downloader !== 'motrix' && interruptedEntry?.id !== undefined) {
      item.resumeDownloadId = interruptedEntry.id;
      resumed += 1;
    }

    kept.push(item);
  }

  if (skippedCompleted > 0) {
    const keys = Object.keys(store);
    if (keys.length > LEDGER_LIMIT) {
      keys
        .sort((a, b) => (Number(store[a]?.at) || 0) - (Number(store[b]?.at) || 0))
        .slice(0, keys.length - LEDGER_LIMIT)
        .forEach((oldKey) => { delete store[oldKey]; });
    }
    await persistLedger();
  }

  return { items: kept, skippedCompleted, skippedActive, resumed };
}

function normalizeConcurrencyOption(value) {
  const num = Number(value);
  if (!Number.isFinite(num) || num < 1) return 0;
  return Math.max(1, Math.min(10, Math.floor(num)));
}

function normalizeAuth(auth) {
  const source = auth && typeof auth === 'object' ? auth : {};
  return {
    accessToken: String(source.accessToken || ''),
    tokenType: String(source.tokenType || 'Bearer'),
    userId: String(source.userId || ''),
    deviceId: String(source.deviceId || ''),
    clientId: String(source.clientId || ''),
    captchaToken: String(source.captchaToken || ''),
    captchaExpiresAt: Number(source.captchaExpiresAt || 0),
    accessTokenExpiresAt: Number(source.accessTokenExpiresAt || 0)
  };
}

function normalizeContext(context) {
  const source = context && typeof context === 'object' ? context : {};
  return {
    pageType: String(source.pageType || ''),
    mode: String(source.mode || ''),
    shareId: String(source.shareId || ''),
    parentId: source.parentId ? String(source.parentId) : null,
    passCodeToken: String(source.passCodeToken || ''),
    shareStatus: String(source.shareStatus || ''),
    title: String(source.title || ''),
    routeName: String(source.routeName || ''),
    origin: String(source.origin || 'https://mypikpak.com'),
    url: String(source.url || '')
  };
}

async function ensureDeviceId(auth) {
  if (auth?.deviceId) return auth;
  let deviceId = '';
  try {
    const stored = await chrome.storage.local.get('ppdDeviceId');
    deviceId = String(stored?.ppdDeviceId || '');
  } catch {
    deviceId = '';
  }
  if (!deviceId) {
    deviceId = crypto.randomUUID().replace(/-/g, '');
    try {
      await chrome.storage.local.set({ ppdDeviceId: deviceId });
    } catch {
      // Ignore storage failures; the device id is only a fallback.
    }
  }
  return { ...auth, deviceId };
}

function rememberAuth(tabId, auth) {
  if (!tabId || !auth) return;
  authCache.set(tabId, { auth, at: Date.now() });
}

async function sendTabMessage(tabId, message) {
  if (!tabId) return null;
  try {
    return await chrome.tabs.sendMessage(tabId, message);
  } catch {
    return null;
  }
}

async function getAuthForTab(tabId, { force = false } = {}) {
  const cached = authCache.get(tabId);
  if (!force && cached && Date.now() - cached.at < AUTH_CACHE_TTL_MS) {
    return cached.auth;
  }

  if (!tabId) {
    throw createError('TAB_REQUIRED', { pauseQueue: true });
  }

  const response = await sendTabMessage(tabId, { type: 'PPD_REQUEST_AUTH' });
  if (!response?.ok || !response.auth) {
    throw createError('TAB_REQUIRED', {
      message: '無法讀取 PikPak 登入狀態，請保持 PikPak 分頁開啟並重新整理後再試。',
      pauseQueue: true
    });
  }

  let auth = normalizeAuth(response.auth);
  auth = await ensureDeviceId(auth);
  rememberAuth(tabId, auth);
  return auth;
}

async function writeQueue() {
  try {
    await chrome.storage.session.set({ [QUEUE_SESSION_KEY]: queue });
  } catch {
    // Session storage is a convenience for service-worker restarts. Keep the in-memory queue working.
  }
}

function persistQueue() {
  writeChain = writeChain.then(writeQueue).catch(() => {});
  return writeChain;
}

async function reconcileQueue() {
  let changed = false;
  for (const item of queue) {
    if (!item || typeof item !== 'object') continue;
    if (item.status === 'resolving') {
      item.status = 'pending';
      item.updatedAt = Date.now();
      changed = true;
      continue;
    }
    if (item.downloader === 'motrix') {
      if (item.status === 'downloading' && !item.motrixGid) {
        item.status = 'pending';
        item.updatedAt = Date.now();
        changed = true;
      }
      continue;
    }
    if (!item.downloadId) continue;
    if (item.status !== 'downloading' && item.status !== 'canceled') continue;

    try {
      const results = await chrome.downloads.search({ id: item.downloadId });
      const download = results?.[0];
      if (item.status === 'canceled') {
        if (download?.state === 'complete') {
          item.status = 'complete';
          item.error = null;
          item.errorCode = null;
          item.updatedAt = Date.now();
          changed = true;
          await markLedgerComplete(item);
        } else if (download?.state === 'in_progress') {
          try {
            await chrome.downloads.cancel(item.downloadId);
          } catch {
            // Ignore cancel failures for downloads that already stopped.
          }
        }
        continue;
      }
      if (!download) {
        const retryScheduled = await scheduleAutoRetry(item);
        if (!retryScheduled) {
          item.status = 'error';
          item.error = '找不到對應的下載項目。';
          item.errorCode = 'DOWNLOAD_NOT_FOUND';
          item.updatedAt = Date.now();
        }
        changed = true;
      } else if (download.state === 'complete') {
        item.status = 'complete';
        item.error = null;
        item.errorCode = null;
        item.updatedAt = Date.now();
        changed = true;
        await markLedgerComplete(item);
      } else if (download.state === 'interrupted') {
        if (download.error === 'USER_CANCELED') {
          item.status = 'canceled';
          item.error = null;
          item.errorCode = null;
        } else {
          const retryScheduled = await scheduleAutoRetry(item);
          if (!retryScheduled) {
            item.status = 'error';
            item.error = `下載中斷：${download.error || 'UNKNOWN'}`;
            item.errorCode = 'DOWNLOAD_INTERRUPTED';
          }
        }
        item.updatedAt = Date.now();
        changed = true;
      }
    } catch {
      // Keep the item as downloading if the downloads API is temporarily unavailable.
    }
  }
  if (changed) await persistQueue();
}

async function loadQueue() {
  if (queueLoaded) return;
  if (queueLoadingPromise) return queueLoadingPromise;

  queueLoadingPromise = (async () => {
    try {
      const stored = await chrome.storage.session.get(QUEUE_SESSION_KEY);
      const saved = stored?.[QUEUE_SESSION_KEY];
      if (Array.isArray(saved)) queue = saved.filter((item) => item && typeof item === 'object');
    } catch {
      queue = [];
    }
    queueLoaded = true;
    await reconcileQueue();
  })();

  try {
    await queueLoadingPromise;
  } finally {
    queueLoadingPromise = null;
  }
}

function pruneQueue() {
  if (queue.length <= 6000) return;
  const active = queue.filter((item) => !TERMINAL_STATUSES.has(item.status));
  const terminal = queue
    .filter((item) => TERMINAL_STATUSES.has(item.status))
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
    .slice(0, 1000);
  queue = [...active, ...terminal].sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
}

function countQueue() {
  const counts = {
    total: queue.length,
    pending: 0,
    resolving: 0,
    downloading: 0,
    complete: 0,
    error: 0,
    canceled: 0,
    active: 0
  };
  for (const item of queue) {
    if (!item || typeof item.status !== 'string') continue;
    if (Object.prototype.hasOwnProperty.call(counts, item.status)) counts[item.status] += 1;
  }
  counts.active = counts.pending + counts.resolving + counts.downloading;
  return counts;
}

async function updateBadge() {
  const counts = countQueue();
  const text = counts.active > 0 ? (counts.active > 99 ? '99+' : String(counts.active)) : '';
  try {
    await chrome.action.setBadgeText({ text });
  } catch {
    // Ignore badge errors.
  }
}

async function broadcastQueueUpdate() {
  const counts = countQueue();
  const tabIds = new Set(
    queue
      .map((item) => item?.context?.tabId)
      .filter((tabId) => Number.isInteger(tabId) && tabId > 0)
  );
  for (const tabId of tabIds) {
    sendTabMessage(tabId, {
      type: 'PPD_QUEUE_UPDATED',
      counts,
      pausedReason: queuePausedReason
    });
  }
}

function passCodeErrorResponse(status, fallbackMessage = '') {
  const wrong = String(status || '').toUpperCase() === 'PASS_CODE_ERROR';
  return {
    ok: false,
    needsPassCode: true,
    reason: wrong ? 'PASS_CODE_ERROR' : 'PASS_CODE_EMPTY',
    message: fallbackMessage || (wrong ? '分享密碼不正確。' : '此分享需要密碼。')
  };
}

async function handleScanCurrent(message, sender) {
  const tabId = sender.tab?.id || 0;
  const context = normalizeContext(message.context);
  let auth = normalizeAuth(message.auth || message.context?.auth);
  auth = await ensureDeviceId(auth);
  if (tabId) rememberAuth(tabId, auth);

  if (context.mode === 'drive-all') {
    if (!auth.accessToken) throw createError('AUTH_REQUIRED', { pauseQueue: true });
    if (isAccessTokenExpired(auth)) throw createError('TOKEN_EXPIRED', { pauseQueue: true });

    let folderName = '';
    if (context.parentId) {
      try {
        const folderInfo = await getDriveEntry(context.parentId, auth);
        folderName = String(folderInfo?.name || '');
      } catch {
        // Folder metadata is only used for the display name and download path prefix.
      }
    }

    const items = await listDriveFolder(context.parentId || '', auth);
    const summary = summarizeItems(items);
    const rootName = context.parentId ? (folderName || '目前資料夾') : 'PikPak';
    const contextLabel = context.parentId ? `網盤・${folderName || '目前資料夾'}` : '網盤・全部檔案';
    return {
      ok: true,
      pageType: 'drive',
      mode: 'drive-all',
      parentId: context.parentId || null,
      rootName,
      folderName,
      contextLabel,
      items,
      ...summary
    };
  }

  if (context.mode === 'drive-recent') {
    if (!auth.accessToken) throw createError('AUTH_REQUIRED', { pauseQueue: true });
    if (isAccessTokenExpired(auth)) throw createError('TOKEN_EXPIRED', { pauseQueue: true });
    const items = await listDriveRecent(auth);
    const summary = summarizeItems(items);
    return {
      ok: true,
      pageType: 'drive',
      mode: 'drive-recent',
      parentId: null,
      rootName: '最近添加',
      contextLabel: '網盤・最近添加',
      items,
      ...summary
    };
  }

  if (context.pageType === 'share' || context.mode === 'share') {
    const shareId = context.shareId;
    if (!shareId) throw createError('SHARE_NOT_FOUND');
    const passCode = typeof message.passCode === 'string' ? message.passCode.trim() : '';
    let passCodeToken = String(message.passCodeToken || context.passCodeToken || '').trim();
    let title = String(context.title || '');

    if (!passCodeToken) {
      const resolved = await resolveShare(shareId, passCode, auth);
      if (resolved.needsPassCode) {
        return passCodeErrorResponse(resolved.status);
      }
      passCodeToken = String(resolved.pass_code_token || '');
      title = title || String(resolved.title || '');
    }

    const fetchShareItems = () => listShareFolder(shareId, context.parentId || null, passCodeToken, auth);
    let items;
    try {
      items = await fetchShareItems();
    } catch (error) {
      const canRetry = error?.needsPassCode || error?.code === 'PASS_CODE_REQUIRED' || error?.code === 'PASS_CODE_WRONG' || error?.code === 'SHARE_NOT_FOUND' || error?.code === 'SHARE_EXPIRED';
      if (!canRetry) throw error;
      const resolved = await resolveShare(shareId, passCode, auth);
      if (resolved.needsPassCode) {
        return passCodeErrorResponse(resolved.status);
      }
      passCodeToken = String(resolved.pass_code_token || passCodeToken);
      title = title || String(resolved.title || '');
      items = await fetchShareItems();
    }

    const summary = summarizeItems(items);
    const rootName = `分享_${sanitizeSegment(title || shareId.slice(0, 8), '分享')}`;
    return {
      ok: true,
      pageType: 'share',
      mode: 'share',
      shareId,
      parentId: context.parentId || null,
      rootName,
      shareTitle: title,
      passCodeToken,
      contextLabel: `分享・${title || shareId}`,
      items,
      ...summary
    };
  }

  throw createError('UNSUPPORTED_PAGE');
}

async function handleStartDownloads(message, sender) {
  const tabId = sender.tab?.id;
  if (!tabId) throw createError('TAB_REQUIRED', { pauseQueue: true });

  const context = normalizeContext(message.context);
  let auth = normalizeAuth(message.auth || message.context?.auth);
  auth = await ensureDeviceId(auth);
  rememberAuth(tabId, auth);

  const selected = Array.isArray(message.items) ? message.items : [];
  if (!selected.length) throw createError('NO_SELECTION');

  const options = message.options && typeof message.options === 'object' ? message.options : {};
  const preserveFolders = options.preserveFolders !== false;
  const rootFolder = normalizeRootFolder(options.rootFolder || 'PikPak');
  const downloader = options.downloader === 'motrix' ? 'motrix' : 'browser';
  const concurrency = normalizeConcurrencyOption(options.concurrency);
  const motrixConfig = downloader === 'motrix' ? normalizeMotrixConfig(options.motrix || {}) : null;
  const pageType = context.pageType === 'share' ? 'share' : 'drive';
  const mode = context.mode || (pageType === 'share' ? 'share' : 'drive-all');

  if (pageType === 'drive') {
    if (!auth.accessToken) throw createError('AUTH_REQUIRED', { pauseQueue: true });
    if (isAccessTokenExpired(auth)) throw createError('TOKEN_EXPIRED', { pauseQueue: true });
  }

  const passCode = typeof options.passCode === 'string' ? options.passCode.trim() : '';
  let passCodeToken = String(options.passCodeToken || context.passCodeToken || '').trim();
  let shareTitle = String(context.title || '');

  if (pageType === 'share') {
    if (!context.shareId) throw createError('SHARE_NOT_FOUND');
    if (!passCodeToken) {
      const resolved = await resolveShare(context.shareId, passCode, auth);
      if (resolved.needsPassCode) {
        throw createError(resolved.status === 'PASS_CODE_ERROR' ? 'PASS_CODE_WRONG' : 'PASS_CODE_REQUIRED', { needsPassCode: true });
      }
      passCodeToken = String(resolved.pass_code_token || '');
      shareTitle = shareTitle || String(resolved.title || '');
    }
  }

  let rootSegments = [];
  if (preserveFolders) {
    if (pageType === 'share') {
      const titlePart = sanitizeSegment(shareTitle || context.shareId.slice(0, 8), '分享');
      rootSegments = [`分享_${titlePart}`];
    } else if (mode === 'drive-recent') {
      rootSegments = [sanitizeSegment(options.rootName || '最近添加', '最近添加')];
    } else if (context.parentId) {
      rootSegments = [sanitizeSegment(options.rootName || '目前資料夾', '目前資料夾')];
    }
  }

  const newItems = [];
  const scanErrors = [];
  const visitedFolders = new Set();
  let scannedFolders = 0;
  let lastProgressAt = 0;

  const reportProgress = (currentFolder) => {
    const now = Date.now();
    if (now - lastProgressAt < 250) return;
    lastProgressAt = now;
    sendTabMessage(tabId, {
      type: 'PPD_SCAN_PROGRESS',
      phase: 'scan',
      files: newItems.length,
      folders: scannedFolders,
      currentFolder: currentFolder || ''
    });
  };

  const pushFile = (entry, pathSegments) => {
    if (newItems.length >= MAX_FILES) throw createError('TOO_MANY_FILES');
    const segments = preserveFolders ? [...rootSegments, ...pathSegments, entry.name] : [entry.name];
    const relativePath = buildDownloadPath(rootFolder, segments);
    newItems.push({
      uid: crypto.randomUUID(),
      fileId: entry.id,
      name: entry.name,
      size: Number(entry.size) || 0,
      rootFolder,
      relativePath,
      downloader,
      concurrency,
      motrix: motrixConfig,
      motrixGid: null,
      motrixReceived: 0,
      motrixTotal: 0,
      retryCount: 0,
      nextRetryAt: 0,
      status: 'pending',
      downloadId: null,
      error: null,
      errorCode: null,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      context: {
        pageType,
        mode,
        shareId: pageType === 'share' ? context.shareId : '',
        passCode,
        passCodeToken,
        tabId
      }
    });
  };

  const resolveShareAgain = async () => {
    const resolved = await resolveShare(context.shareId, passCode, auth);
    if (resolved.needsPassCode) {
      throw createError(resolved.status === 'PASS_CODE_ERROR' ? 'PASS_CODE_WRONG' : 'PASS_CODE_REQUIRED', { needsPassCode: true });
    }
    const freshToken = String(resolved.pass_code_token || '');
    if (freshToken) passCodeToken = freshToken;
    shareTitle = shareTitle || String(resolved.title || '');
    return freshToken;
  };

  const retryShareOnce = async (fn) => {
    try {
      return await fn();
    } catch (error) {
      const canRetry = error?.needsPassCode || error?.code === 'PASS_CODE_REQUIRED' || error?.code === 'PASS_CODE_WRONG' || error?.code === 'SHARE_NOT_FOUND' || error?.code === 'SHARE_EXPIRED';
      if (!canRetry) throw error;
      await resolveShareAgain();
      return await fn();
    }
  };

  let networkFailureStreak = 0;
  const MAX_NETWORK_FAILURE_STREAK = 3;

  const recordFolderScanError = (error, folderName) => {
    const code = error?.code || '';
    if (code === 'NETWORK') {
      networkFailureStreak += 1;
      if (networkFailureStreak >= MAX_NETWORK_FAILURE_STREAK) throw error;
    } else if (
      error?.pauseQueue
      || error?.needsPassCode
      || ['TOO_MANY_FILES', 'TOO_DEEP', 'TOKEN_EXPIRED', 'AUTH_REQUIRED', 'CAPTCHA_REQUIRED', 'PASS_CODE_REQUIRED', 'PASS_CODE_WRONG', 'RATE_LIMITED'].includes(code)
    ) {
      throw error;
    }
    scanErrors.push({ name: folderName, message: error?.message || '資料夾掃描失敗' });
  };

  const walkDriveFolder = async (folderId, pathSegments, depth) => {
    if (depth > MAX_SCAN_DEPTH) throw createError('TOO_DEEP');
    const key = `drive:${folderId}`;
    if (visitedFolders.has(key)) return;
    visitedFolders.add(key);

    const children = await listDriveFolder(folderId, auth);
    networkFailureStreak = 0;
    scannedFolders += 1;
    reportProgress(pathSegments[pathSegments.length - 1] || '');

    for (const child of children) {
      if (child.kind === 'folder') {
        try {
          await walkDriveFolder(child.id, [...pathSegments, child.name], depth + 1);
        } catch (error) {
          recordFolderScanError(error, child.name);
        }
      } else {
        pushFile(child, pathSegments);
      }
    }
  };

  const walkShareFolder = async (folderId, pathSegments, depth) => {
    if (depth > MAX_SCAN_DEPTH) throw createError('TOO_DEEP');
    const key = `share:${context.shareId}:${folderId}`;
    if (visitedFolders.has(key)) return;
    visitedFolders.add(key);

    const children = await retryShareOnce(() => listShareFolder(context.shareId, folderId, passCodeToken, auth));
    networkFailureStreak = 0;
    scannedFolders += 1;
    reportProgress(pathSegments[pathSegments.length - 1] || '');

    for (const child of children) {
      if (child.kind === 'folder') {
        try {
          await walkShareFolder(child.id, [...pathSegments, child.name], depth + 1);
        } catch (error) {
          recordFolderScanError(error, child.name);
        }
      } else {
        pushFile(child, pathSegments);
      }
    }
  };

  for (const selectedItem of selected) {
    if (!selectedItem || !selectedItem.id) continue;
    const name = String(selectedItem.name || '未命名');
    const kind = selectedItem.kind === 'folder' ? 'folder' : 'file';
    const entry = { id: String(selectedItem.id), name, size: Number(selectedItem.size) || 0, kind };

    if (kind === 'folder') {
      const folderPath = preserveFolders ? [name] : [];
      if (pageType === 'share') await walkShareFolder(entry.id, folderPath, 0);
      else await walkDriveFolder(entry.id, folderPath, 0);
    } else {
      pushFile(entry, []);
    }
  }

  if (!newItems.length) {
    if (scanErrors.length) {
      throw createError('NO_FILES', { message: `沒有成功掃描到可下載的檔案：${scanErrors[0].message}` });
    }
    throw createError('NO_FILES');
  }

  await loadQueue();
  const prepared = await prepareItemsForQueue(newItems, downloader, motrixConfig);
  if (!prepared.items.length) {
    return {
      ok: true,
      queued: 0,
      skippedCompleted: prepared.skippedCompleted,
      skippedActive: prepared.skippedActive,
      resumed: prepared.resumed,
      scannedFolders,
      errors: scanErrors
    };
  }
  queue.push(...prepared.items);
  pruneQueue();
  queuePausedReason = '';
  await persistQueue();
  updateBadge();
  broadcastQueueUpdate();
  pumpQueue().catch((error) => {
    console.warn('[PikPak Downloader] pump error:', error?.code || error?.message || 'unknown');
  });

  return {
    ok: true,
    queued: prepared.items.length,
    skippedCompleted: prepared.skippedCompleted,
    skippedActive: prepared.skippedActive,
    resumed: prepared.resumed,
    scannedFolders,
    errors: scanErrors
  };
}

async function resolveDownloadUrlForItem(item) {
  const tabId = item?.context?.tabId;
  let auth = await getAuthForTab(tabId);
  auth = await ensureDeviceId(auth);
  const pageType = item?.context?.pageType === 'share' ? 'share' : 'drive';

  const resolveWithAuth = async (currentAuth) => {
    if (pageType === 'drive') {
      const info = await getDriveEntry(item.fileId, currentAuth, { usage: 'FETCH' });
      return pickDownloadUrl(info);
    }

    const shareId = item.context.shareId;
    const passCode = String(item.context.passCode || '');
    let token = String(item.context.passCodeToken || '');

    if (!token) {
      const resolved = await resolveShare(shareId, passCode, currentAuth);
      if (resolved.needsPassCode) {
        throw createError(resolved.status === 'PASS_CODE_ERROR' ? 'PASS_CODE_WRONG' : 'PASS_CODE_REQUIRED', { needsPassCode: true });
      }
      token = String(resolved.pass_code_token || '');
      item.context.passCodeToken = token;
    }

    try {
      const info = await getShareFileInfo(shareId, item.fileId, token, currentAuth);
      return pickDownloadUrl(info);
    } catch (error) {
      const canRetry = error?.code === 'PASS_CODE_REQUIRED' || error?.code === 'PASS_CODE_WRONG' || error?.code === 'SHARE_NOT_FOUND' || error?.code === 'SHARE_EXPIRED';
      if (!canRetry) throw error;

      const resolved = await resolveShare(shareId, passCode, currentAuth);
      if (resolved.needsPassCode) {
        throw createError(resolved.status === 'PASS_CODE_ERROR' ? 'PASS_CODE_WRONG' : 'PASS_CODE_REQUIRED', { needsPassCode: true });
      }
      token = String(resolved.pass_code_token || token);
      item.context.passCodeToken = token;
      const info = await getShareFileInfo(shareId, item.fileId, token, currentAuth);
      return pickDownloadUrl(info);
    }
  };

  try {
    return await resolveWithAuth(auth);
  } catch (error) {
    if (error?.code === 'TOKEN_EXPIRED' || error?.code === 'AUTH_REQUIRED') {
      const freshAuth = await getAuthForTab(tabId, { force: true });
      const refreshed = await ensureDeviceId(freshAuth);
      return await resolveWithAuth(refreshed);
    }
    throw error;
  }
}

async function startBrowserDownload(url, item) {
  const options = {
    url,
    conflictAction: 'uniquify',
    saveAs: false
  };
  if (item?.resumeDownloadId !== undefined && item?.resumeDownloadId !== null) {
    const resumeId = item.resumeDownloadId;
    item.resumeDownloadId = null;
    try {
      await chrome.downloads.resume(resumeId);
      return resumeId;
    } catch {
      // Resume may be rejected when the partial file is gone; fall back to a new download.
    }
  }
  try {
    return await chrome.downloads.download({ ...options, filename: item.relativePath });
  } catch (firstError) {
    const fallbackName = buildDownloadPath(item.rootFolder || 'PikPak', [item.name]);
    if (fallbackName === item.relativePath) {
      throw createError('UNKNOWN', { message: '瀏覽器無法建立下載項目，請檢查下載設定或檔名。' });
    }
    try {
      return await chrome.downloads.download({ ...options, filename: fallbackName });
    } catch {
      throw createError('UNKNOWN', { message: '瀏覽器無法建立下載項目，請檢查下載設定或檔名。' });
    }
  }
}

async function getMotrixConfigForItem(item) {
  if (item?.motrix) return normalizeMotrixConfig(item.motrix);
  try {
    const stored = await chrome.storage.local.get({ motrixPort: '16800', motrixSecret: '', motrixDir: '' });
    return normalizeMotrixConfig({ port: stored.motrixPort, secret: stored.motrixSecret, dir: stored.motrixDir });
  } catch {
    return normalizeMotrixConfig({});
  }
}

async function getMotrixGlobalOptions(config, { force = false } = {}) {
  const key = `${config.port}:${config.secret}`;
  const cached = motrixOptionCache.get(key);
  if (!force && cached && Date.now() - cached.at < MOTRIX_OPTION_CACHE_TTL_MS) return cached.options;
  const options = await motrixGetGlobalOption({ port: config.port, secret: config.secret });
  motrixOptionCache.set(key, { options, at: Date.now() });
  return options;
}

async function getMotrixConcurrencyLimit(config) {
  try {
    const options = await getMotrixGlobalOptions(config);
    const value = Number(options?.['max-concurrent-downloads']);
    if (Number.isFinite(value) && value >= 1) {
      return Math.max(1, Math.min(MAX_CONCURRENT_MOTRIX_CAP, Math.floor(value)));
    }
  } catch {
    // Fall back to a conservative limit when Motrix cannot be reached right now.
  }
  return MAX_CONCURRENT_MOTRIX_FALLBACK;
}

async function addMotrixTask(url, item) {
  const config = await getMotrixConfigForItem(item);
  const rpc = { port: config.port, secret: config.secret };
  const { dir: relativeDir, fileName } = splitRelativePath(item.relativePath || item.name);
  let baseDir = config.dir;
  if (!baseDir) {
    const globalOptions = await getMotrixGlobalOptions(config);
    baseDir = String(globalOptions?.dir || '').trim();
  }
  const downloadOptions = { out: fileName || sanitizeSegment(item.name, '未命名') };
  if (baseDir) downloadOptions.dir = joinMotrixDir(baseDir, relativeDir);
  if (config.connections > 0) {
    downloadOptions.split = String(config.connections);
    downloadOptions['max-connection-per-server'] = String(config.connections);
  }
  const gid = await motrixAddUri(url, downloadOptions, rpc);
  if (!gid) throw createError('MOTRIX_RPC_ERROR', { message: 'Motrix 沒有回傳下載任務 ID。', pauseQueue: true });
  return gid;
}

function isItemActiveForPump(item) {
  if (!item) return false;
  if (item.status === 'resolving' || item.status === 'downloading') return true;
  return item.status === 'pending' && item.downloader === 'motrix' && Boolean(item.motrixGid);
}

function isPendingForPump(item) {
  if (!item || item.status !== 'pending') return false;
  if (item.downloader === 'motrix' && item.motrixGid) return false;
  if (item.nextRetryAt && item.nextRetryAt > Date.now()) return false;
  return true;
}

function hasActiveMotrixItems() {
  return queue.some((item) => item
    && item.downloader === 'motrix'
    && item.motrixGid
    && (item.status === 'downloading' || item.status === 'pending' || item.status === 'resolving'));
}

function syncMotrixWatchers() {
  const active = hasActiveMotrixItems();
  if (active === motrixAlarmActive) return;
  motrixAlarmActive = active;
  try {
    if (active) {
      if (chrome.alarms?.create) {
        const result = chrome.alarms.create(MOTRIX_ALARM, { periodInMinutes: 0.5 });
        if (result && typeof result.catch === 'function') result.catch(() => {});
      }
    } else if (chrome.alarms?.clear) {
      const result = chrome.alarms.clear(MOTRIX_ALARM);
      if (result && typeof result.catch === 'function') result.catch(() => {});
    }
  } catch {
    // Alarms are best-effort; the panel polling still refreshes Motrix progress while open.
  }
}

async function refreshMotrixQueue() {
  await loadQueue();
  const tracked = queue.filter((item) => item
    && item.downloader === 'motrix'
    && item.motrixGid
    && (item.status === 'downloading' || item.status === 'pending' || item.status === 'resolving'));
  if (!tracked.length) {
    motrixWarning = '';
    motrixFailureStreak = 0;
    syncMotrixWatchers();
    return false;
  }

  let changed = false;
  let finished = false;
  let reachable = false;
  let unreachableMessage = '';

  await Promise.all(tracked.map(async (item) => {
    const config = await getMotrixConfigForItem(item);
    let status;
    try {
      status = await motrixTellStatus(
        item.motrixGid,
        ['status', 'totalLength', 'completedLength', 'errorMessage'],
        { port: config.port, secret: config.secret }
      );
      reachable = true;
    } catch (error) {
      if (error?.code === 'MOTRIX_UNREACHABLE') {
        unreachableMessage = error.message;
      } else {
        // Any JSON-RPC response means the connection itself is alive.
        reachable = true;
        if (/not found/i.test(`${error?.apiError || ''} ${error?.message || ''}`)) {
          const retryScheduled = await scheduleAutoRetry(item);
          if (!retryScheduled) {
            item.status = 'error';
            item.error = 'Motrix 找不到這個下載任務（可能已在 Motrix 中移除）。';
            item.errorCode = 'MOTRIX_GID_NOT_FOUND';
            item.updatedAt = Date.now();
          }
          changed = true;
          finished = true;
        }
      }
      return;
    }

    const state = String(status?.status || '');
    const total = Number(status?.totalLength) || 0;
    const completed = Number(status?.completedLength) || 0;
    const now = Date.now();

    if (state === 'complete') {
      item.status = 'complete';
      item.error = null;
      item.errorCode = null;
      item.motrixReceived = total || completed;
      item.motrixTotal = total || item.motrixTotal || item.size || 0;
      item.updatedAt = now;
      changed = true;
      finished = true;
      await markLedgerComplete(item);
    } else if (state === 'error') {
      const retryScheduled = await scheduleAutoRetry(item);
      if (!retryScheduled) {
        item.status = 'error';
        item.error = `Motrix 下載失敗：${status?.errorMessage || '未知錯誤'}`;
        item.errorCode = 'DOWNLOAD_INTERRUPTED';
        item.updatedAt = now;
      }
      changed = true;
      finished = true;
    } else if (state === 'removed') {
      item.status = 'canceled';
      item.error = null;
      item.errorCode = null;
      item.updatedAt = now;
      changed = true;
      finished = true;
    } else if (state === 'active') {
      if (item.status !== 'downloading') {
        item.status = 'downloading';
        item.updatedAt = now;
        changed = true;
      }
      if (total > 0 && item.size !== total) {
        item.size = total;
        changed = true;
      }
      if (Number(item.motrixReceived) !== completed || Number(item.motrixTotal) !== total) {
        item.motrixReceived = completed;
        item.motrixTotal = total;
        changed = true;
      }
    } else if (state === 'waiting' || state === 'paused') {
      if (item.status !== 'pending') {
        item.status = 'pending';
        item.updatedAt = now;
        changed = true;
      }
      if (total > 0 && item.size !== total) {
        item.size = total;
        changed = true;
      }
      if (Number(item.motrixReceived) !== completed || Number(item.motrixTotal) !== total) {
        item.motrixReceived = completed;
        item.motrixTotal = total;
        changed = true;
      }
    }
  }));

  if (reachable) {
    motrixWarning = '';
    motrixFailureStreak = 0;
  } else if (unreachableMessage) {
    motrixFailureStreak += 1;
    if (motrixFailureStreak >= MOTRIX_WARNING_THRESHOLD) motrixWarning = unreachableMessage;
  }

  if (changed) {
    await persistQueue();
    updateBadge();
    broadcastQueueUpdate();
  }
  syncMotrixWatchers();
  if (finished) {
    pumpQueue().catch((error) => {
      console.warn('[PikPak Downloader] pump error:', error?.code || error?.message || 'unknown');
    });
  }
  return changed;
}

async function pumpQueue() {
  if (pumping) return;
  pumping = true;

  try {
    await loadQueue();
    if (queuePausedReason) return;

    while (true) {
      const motrixActive = queue.filter((entry) => entry && entry.downloader === 'motrix' && isItemActiveForPump(entry)).length;
      const browserActive = queue.filter((entry) => entry && entry.downloader !== 'motrix' && isItemActiveForPump(entry)).length;
      let motrixLimit = null;
      let item = null;

      for (const candidate of queue) {
        if (!isPendingForPump(candidate)) continue;
        if (candidate.downloader === 'motrix') {
          if (motrixLimit === null) {
            if (candidate.concurrency > 0) {
              motrixLimit = candidate.concurrency;
            } else {
              const config = await getMotrixConfigForItem(candidate);
              motrixLimit = await getMotrixConcurrencyLimit(config);
            }
          }
          if (motrixActive >= motrixLimit) continue;
        } else {
          const browserLimit = candidate.concurrency > 0 ? candidate.concurrency : MAX_CONCURRENT_DOWNLOADS;
          if (browserActive >= browserLimit) continue;
        }
        item = candidate;
        break;
      }
      if (!item) break;
      if (item.status !== 'pending') continue;

      item.status = 'resolving';
      item.nextRetryAt = 0;
      item.updatedAt = Date.now();
      await persistQueue();
      if (item.status !== 'resolving') continue;
      updateBadge();
      broadcastQueueUpdate();

      try {
        const url = await resolveDownloadUrlForItem(item);
        if (item.status !== 'resolving') {
          // The item was canceled while its download link was being resolved.
          await persistQueue();
          updateBadge();
          broadcastQueueUpdate();
          continue;
        }
        if (item.downloader === 'motrix') {
          const gid = await addMotrixTask(url, item);
          if (item.status !== 'resolving') {
            // The item was canceled while it was being added to Motrix.
            const config = await getMotrixConfigForItem(item);
            try {
              await motrixForceRemove(gid, { port: config.port, secret: config.secret });
            } catch {
              // Ignore cancel failures for tasks that already stopped.
            }
            await persistQueue();
            updateBadge();
            broadcastQueueUpdate();
            continue;
          }
          item.motrixGid = gid;
          item.status = 'downloading';
          item.motrixReceived = 0;
          item.motrixTotal = Number(item.size) || 0;
          item.updatedAt = Date.now();
          item.error = null;
          item.errorCode = null;
          syncMotrixWatchers();
        } else {
          const downloadId = await startBrowserDownload(url, item);
          if (item.status !== 'resolving') {
            // The item was canceled while the browser was creating the download.
            try {
              await chrome.downloads.cancel(downloadId);
            } catch {
              // Ignore cancel failures for downloads that already stopped.
            }
            await persistQueue();
            updateBadge();
            broadcastQueueUpdate();
            continue;
          }
          item.downloadId = downloadId;
          item.updatedAt = Date.now();

          const results = await chrome.downloads.search({ id: downloadId });
          const download = results?.[0];
          if (download?.state === 'complete') {
            item.status = 'complete';
            await markLedgerComplete(item);
          } else if (download?.state === 'interrupted') {
            if (download.error === 'USER_CANCELED') {
              item.status = 'canceled';
              item.error = null;
              item.errorCode = null;
            } else {
              item.status = 'error';
              item.error = `下載中斷：${download.error || 'UNKNOWN'}`;
              item.errorCode = 'DOWNLOAD_INTERRUPTED';
            }
          } else {
            item.status = 'downloading';
          }
        }
      } catch (error) {
        if (item.status === 'canceled') {
          await persistQueue();
          updateBadge();
          broadcastQueueUpdate();
          continue;
        }
        const publicError = toPublicError(error);
        const retryScheduled = !publicError.pauseQueue && await scheduleAutoRetry(item);
        if (!retryScheduled) {
          item.status = 'error';
          item.error = publicError.message;
          item.errorCode = publicError.code;
          item.updatedAt = Date.now();
          if (publicError.pauseQueue) queuePausedReason = publicError.message;
        }
      }

      await persistQueue();
      updateBadge();
      broadcastQueueUpdate();
      if (queuePausedReason) break;
    }
  } finally {
    pumping = false;
    await persistQueue();
    updateBadge();
    broadcastQueueUpdate();
    syncMotrixWatchers();
    syncRetryWake();
  }
}

async function handleDownloadChanged(delta) {
  if (!delta || typeof delta.id !== 'number') return;
  await loadQueue();
  const item = queue.find((candidate) => candidate.downloadId === delta.id);
  if (!item) return;
  if (item.status === 'canceled' && delta.state?.current !== 'complete') return;

  let changed = false;
  if (delta.state?.current === 'complete') {
    item.status = 'complete';
    item.error = null;
    item.errorCode = null;
    item.updatedAt = Date.now();
    changed = true;
    await markLedgerComplete(item);
  } else if (delta.state?.current === 'interrupted') {
    if (delta.error?.current === 'USER_CANCELED') {
      item.status = 'canceled';
      item.error = null;
      item.errorCode = null;
    } else {
      const retryScheduled = await scheduleAutoRetry(item);
      if (!retryScheduled) {
        item.status = 'error';
        item.error = `下載中斷：${delta.error?.current || 'UNKNOWN'}`;
        item.errorCode = 'DOWNLOAD_INTERRUPTED';
      }
    }
    item.updatedAt = Date.now();
    changed = true;
  }

  if (!changed) return;
  await persistQueue();
  updateBadge();
  broadcastQueueUpdate();
  pumpQueue().catch((error) => {
    console.warn('[PikPak Downloader] pump error:', error?.code || error?.message || 'unknown');
  });
}

async function buildQueueSummary() {
  await loadQueue();
  await refreshMotrixQueue();
  if (queue.some((item) => isPendingForPump(item))) {
    pumpQueue().catch((error) => {
      console.warn('[PikPak Downloader] pump error:', error?.code || error?.message || 'unknown');
    });
  }
  const counts = countQueue();
  const now = Date.now();
  const retryWaiting = queue.filter((item) => item
    && item.status === 'pending'
    && item.nextRetryAt
    && item.nextRetryAt > now).length;

  const activeItems = queue.filter((item) => item.status === 'downloading' && item.downloadId);
  const downloadInfo = new Map();
  await Promise.all(activeItems.map(async (item) => {
    try {
      const results = await chrome.downloads.search({ id: item.downloadId });
      if (results?.[0]) downloadInfo.set(item.uid, results[0]);
    } catch {
      // Ignore progress lookup failures.
    }
  }));

  let totalBytes = 0;
  let doneBytes = 0;
  for (const item of queue) {
    if (!item || item.status === 'canceled') continue;
    const download = downloadInfo.get(item.uid);
    const isMotrix = item.downloader === 'motrix';
    const total = Math.max(
      Number(item.size) || 0,
      Number(download?.totalBytes) || 0,
      isMotrix ? Number(item.motrixTotal) || 0 : 0
    );
    totalBytes += total;
    if (item.status === 'complete') {
      doneBytes += total;
    } else if (item.status === 'downloading') {
      const received = isMotrix ? Number(item.motrixReceived) || 0 : Number(download?.bytesReceived) || 0;
      doneBytes += Math.min(received, total || Number.MAX_SAFE_INTEGER);
    }
  }

  let progress = 0;
  if (totalBytes > 0) {
    progress = Math.max(0, Math.min(1, doneBytes / totalBytes));
  } else {
    const considered = counts.total - counts.canceled;
    progress = considered > 0 ? Math.max(0, Math.min(1, counts.complete / considered)) : 0;
  }

  const liveStatuses = new Set(['pending', 'resolving', 'downloading', 'error']);
  const live = queue
    .filter((item) => liveStatuses.has(item.status))
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  const recentComplete = queue
    .filter((item) => item.status === 'complete')
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
    .slice(0, 3);

  const recentCanceled = queue
    .filter((item) => item.status === 'canceled')
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
    .slice(0, 3);

  const visibleItems = [...live, ...recentComplete, ...recentCanceled].slice(0, 24).map((item) => {
    const download = downloadInfo.get(item.uid);
    const isMotrix = item.downloader === 'motrix';
    const motrixTotal = isMotrix ? Number(item.motrixTotal) || 0 : 0;
    const motrixReceived = isMotrix ? Number(item.motrixReceived) || 0 : 0;
    const size = Number(item.size) || 0;
    const totalBytesForItem = Number(download?.totalBytes) || motrixTotal || size;
    let receivedBytes = Number(download?.bytesReceived) || 0;
    if (isMotrix) {
      receivedBytes = item.status === 'complete' ? (motrixTotal || motrixReceived || size) : motrixReceived;
    } else if (item.status === 'complete') {
      receivedBytes = size;
    }
    return {
      uid: item.uid,
      name: item.name,
      status: item.status,
      error: item.error || '',
      errorCode: item.errorCode || '',
      size,
      receivedBytes,
      totalBytes: totalBytesForItem,
      relativePath: item.relativePath || '',
      retryCount: Number(item.retryCount) || 0
    };
  });

  return {
    counts,
    retryWaiting,
    progress,
    doneBytes,
    totalBytes,
    pausedReason: queuePausedReason || '',
    motrixWarning: motrixWarning || '',
    items: visibleItems
  };
}

async function handleGetQueue() {
  const summary = await buildQueueSummary();
  return { ok: true, summary };
}

async function readStoredMotrixSettings() {
  try {
    const stored = await chrome.storage.local.get(['motrixPort', 'motrixSecret', 'motrixDir', 'motrixConnections']);
    return stored && typeof stored === 'object' ? stored : {};
  } catch {
    return {};
  }
}

// 佇列項目建立時會把當下的 Motrix 設定（埠、密鑰、目錄、連線數）記在 item.motrix。
// 使用者修正面板設定後按「重試失敗」時，要改用最新設定，否則會一直拿舊的埠／密鑰重試而繼續失敗。
function applyLatestMotrixSettings(item, stored) {
  if (!item || item.downloader !== 'motrix') return;
  const current = normalizeMotrixConfig(item.motrix || {});
  const merged = { ...current };
  if (stored?.motrixPort !== undefined) merged.port = stored.motrixPort;
  if (stored?.motrixSecret !== undefined) merged.secret = stored.motrixSecret;
  if (stored?.motrixDir !== undefined) merged.dir = stored.motrixDir;
  if (stored?.motrixConnections !== undefined) merged.connections = stored.motrixConnections;
  item.motrix = normalizeMotrixConfig(merged);
}

async function handleRetryFailed() {
  await loadQueue();
  const now = Date.now();
  const storedMotrix = await readStoredMotrixSettings();
  let retried = 0;
  for (const item of queue) {
    if (!item || typeof item !== 'object') continue;
    if (item.status === 'error') {
      if (item.downloader !== 'motrix' && item.errorCode === 'DOWNLOAD_INTERRUPTED' && item.downloadId !== null && item.downloadId !== undefined) {
        // 瀏覽器中斷的下載先嘗試用 chrome.downloads.resume() 續傳，續傳失敗才重新下載。
        item.resumeDownloadId = item.downloadId;
      }
      applyLatestMotrixSettings(item, storedMotrix);
      item.status = 'pending';
      item.error = null;
      item.errorCode = null;
      item.downloadId = null;
      item.motrixGid = null;
      item.motrixReceived = 0;
      item.retryCount = 0;
      item.nextRetryAt = 0;
      item.updatedAt = now;
      retried += 1;
    } else if (item.status === 'pending' && item.nextRetryAt && item.nextRetryAt > now) {
      // 正在等待自動重試的項目：手動按「重試失敗」時立刻重試，並重新給一次自動重試額度。
      applyLatestMotrixSettings(item, storedMotrix);
      item.retryCount = 0;
      item.nextRetryAt = 0;
      item.updatedAt = now;
      retried += 1;
    }
  }
  if (retried) {
    queuePausedReason = '';
    motrixWarning = '';
    motrixFailureStreak = 0;
    motrixOptionCache.clear();
    authCache.clear();
    await persistQueue();
    updateBadge();
    broadcastQueueUpdate();
  }
  if (retried || queue.some((item) => isPendingForPump(item))) {
    pumpQueue().catch((error) => {
      console.warn('[PikPak Downloader] pump error:', error?.code || error?.message || 'unknown');
    });
  }
  return { ok: true, retried };
}

async function handleClearFinished() {
  await loadQueue();
  const before = queue.length;
  queue = queue.filter((item) => !TERMINAL_STATUSES.has(item.status));
  const removed = before - queue.length;
  if (removed) {
    await persistQueue();
    updateBadge();
    broadcastQueueUpdate();
  }
  return { ok: true, removed };
}

async function cancelQueueItem(item) {
  if (!item || TERMINAL_STATUSES.has(item.status)) return false;
  if (item.downloader === 'motrix') {
    if (item.motrixGid) {
      const config = await getMotrixConfigForItem(item);
      try {
        await motrixForceRemove(item.motrixGid, { port: config.port, secret: config.secret });
      } catch {
        // Motrix may have already finished or removed the task.
      }
    }
  } else if (item.status === 'downloading' && item.downloadId) {
    try {
      await chrome.downloads.cancel(item.downloadId);
    } catch {
      // The download may have finished or already been canceled.
    }
  }
  item.status = 'canceled';
  item.error = null;
  item.errorCode = null;
  item.updatedAt = Date.now();
  return true;
}

async function afterCancelChange() {
  if (countQueue().active === 0) {
    queuePausedReason = '';
    motrixWarning = '';
    motrixFailureStreak = 0;
  }
  await persistQueue();
  updateBadge();
  broadcastQueueUpdate();
  syncMotrixWatchers();
  pumpQueue().catch((error) => {
    console.warn('[PikPak Downloader] pump error:', error?.code || error?.message || 'unknown');
  });
}

async function handleCancelItem(message) {
  await loadQueue();
  const uid = typeof message?.uid === 'string' ? message.uid : '';
  if (!uid) {
    return { ok: false, error: { code: 'INVALID_ARGUMENT', message: '缺少要取消的項目。', pauseQueue: false, needsPassCode: false } };
  }
  const item = queue.find((candidate) => candidate.uid === uid);
  if (!item) {
    return { ok: false, error: { code: 'UNKNOWN', message: '找不到這個下載項目。', pauseQueue: false, needsPassCode: false } };
  }
  const canceled = await cancelQueueItem(item);
  if (!canceled) return { ok: true, canceled: false };
  await afterCancelChange();
  return { ok: true, canceled: true, uid };
}

async function handleForgetCompleted() {
  await clearLedger();
  return { ok: true };
}

async function handleCancelAll() {
  await loadQueue();
  let canceled = 0;
  for (const item of queue) {
    if (await cancelQueueItem(item)) canceled += 1;
  }
  if (!canceled) return { ok: true, canceled: 0 };
  await afterCancelChange();
  return { ok: true, canceled };
}

async function handleMotrixTest(message) {
  const config = normalizeMotrixConfig(message?.settings || {});
  const info = await motrixTestConnection(config);
  return { ok: true, version: info.version, dir: info.dir, port: config.port };
}

async function handleOpenFolder() {
  try {
    chrome.downloads.showDefaultFolder();
    return { ok: true };
  } catch {
    return { ok: false, error: { code: 'UNKNOWN', message: '無法開啟下載資料夾。', pauseQueue: false, needsPassCode: false } };
  }
}

const MESSAGE_HANDLERS = {
  PPD_SCAN_CURRENT: handleScanCurrent,
  PPD_START_DOWNLOADS: handleStartDownloads,
  PPD_GET_QUEUE: handleGetQueue,
  PPD_CANCEL_ITEM: handleCancelItem,
  PPD_CANCEL_ALL: handleCancelAll,
  PPD_MOTRIX_TEST: handleMotrixTest,
  PPD_FORGET_COMPLETED: handleForgetCompleted,
  PPD_RETRY_FAILED: handleRetryFailed,
  PPD_CLEAR_FINISHED: handleClearFinished,
  PPD_OPEN_FOLDER: handleOpenFolder
};

// MV3 Service Worker 閒置約 30 秒會被回收；掃描大量資料夾或建立下載清單可能超過這個時間。
// 處理長工作時定期呼叫 extension API，可重置閒置計時器，避免回應通道在途中被關閉。
function startKeepAlive() {
  let timer = null;
  const ping = () => {
    try {
      if (typeof chrome.runtime?.getPlatformInfo === 'function') {
        chrome.runtime.getPlatformInfo(() => { void chrome.runtime.lastError; });
      }
    } catch {
      // Ignore keep-alive failures.
    }
  };
  try {
    timer = setInterval(ping, KEEP_ALIVE_INTERVAL_MS);
    if (timer && typeof timer.unref === 'function') timer.unref();
  } catch {
    timer = null;
  }
  return () => {
    if (timer) clearInterval(timer);
    timer = null;
  };
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || typeof message.type !== 'string') return false;
  const handler = MESSAGE_HANDLERS[message.type];
  if (!handler) return false;

  const stopKeepAlive = LONG_RUNNING_MESSAGE_TYPES.has(message.type) ? startKeepAlive() : null;
  const respond = (payload) => {
    if (stopKeepAlive) stopKeepAlive();
    try {
      sendResponse(payload);
    } catch {
      // 分頁已關閉或導覽時訊息通道可能已關閉，忽略即可。
    }
  };

  Promise.resolve()
    .then(() => handler(message, sender))
    .then((result) => {
      respond(result || { ok: false, error: { code: 'UNKNOWN', message: '未知的請求。', pauseQueue: false, needsPassCode: false } });
    })
    .catch((error) => {
      respond({ ok: false, error: toPublicError(error) });
    });
  return true;
});

chrome.downloads.onChanged.addListener((delta) => {
  handleDownloadChanged(delta).catch((error) => {
    console.warn('[PikPak Downloader] download change error:', error?.message || 'unknown');
  });
});

chrome.alarms?.onAlarm?.addListener((alarm) => {
  if (!alarm) return;
  if (alarm.name === MOTRIX_ALARM) {
    refreshMotrixQueue().catch((error) => {
      console.warn('[PikPak Downloader] motrix poll error:', error?.message || 'unknown');
    });
    return;
  }
  if (alarm.name === RETRY_ALARM) {
    pumpQueue().catch((error) => {
      console.warn('[PikPak Downloader] retry wake error:', error?.code || error?.message || 'unknown');
    });
  }
});

chrome.action.onClicked.addListener(async (tab) => {
  if (!tab?.id) return;
  const response = await sendTabMessage(tab.id, { type: 'PPD_TOGGLE_PANEL' });
  if (!response || response.ok === false) {
    try {
      await chrome.tabs.create({ url: 'https://mypikpak.com/drive/all' });
    } catch {
      // Ignore tab creation failures.
    }
  }
});

async function initialize() {
  try {
    await chrome.action.setBadgeBackgroundColor({ color: '#2f6bff' });
  } catch {
    // Ignore badge errors.
  }
  await loadQueue();
  updateBadge();
  syncMotrixWatchers();
  refreshMotrixQueue().catch((error) => {
    console.warn('[PikPak Downloader] motrix refresh error:', error?.message || 'unknown');
  });
  pumpQueue().catch((error) => {
    console.warn('[PikPak Downloader] pump error:', error?.code || error?.message || 'unknown');
  });
}

initialize().catch((error) => {
  console.warn('[PikPak Downloader] init error:', error?.message || 'unknown');
});

