import { createError } from './errors.js';

export const MOTRIX_DEFAULT_PORT = 16800;
const MOTRIX_RPC_TIMEOUT_MS = 6000;
const MOTRIX_RETRY_DELAY_MS = 250;
const MOTRIX_STATUS_TIMEOUT_MS = 4000;
const MAX_MOTRIX_RETRIES = 3;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export const MOTRIX_MAX_CONNECTIONS = 64;

export function normalizeMotrixConfig(source) {
  const raw = source && typeof source === 'object' ? source : {};
  const parsedPort = Number(raw.port);
  const port = Number.isInteger(parsedPort) && parsedPort > 0 && parsedPort <= 65535
    ? parsedPort
    : MOTRIX_DEFAULT_PORT;
  const parsedConnections = Number(raw.connections);
  const connections = Number.isInteger(parsedConnections) && parsedConnections >= 1 && parsedConnections <= MOTRIX_MAX_CONNECTIONS
    ? parsedConnections
    : 0;
  return {
    port,
    secret: String(raw.secret ?? ''),
    dir: String(raw.dir ?? '').trim(),
    connections
  };
}

export function motrixRpcUrls(port) {
  const { port: safePort } = normalizeMotrixConfig({ port });
  return [
    `http://127.0.0.1:${safePort}/jsonrpc`,
    `http://localhost:${safePort}/jsonrpc`
  ];
}

export function motrixRpcUrl(port) {
  return motrixRpcUrls(port)[0];
}

export function withMotrixSecret(secret, params = []) {
  const key = String(secret ?? '');
  const list = Array.isArray(params) ? [...params] : [params];
  return key ? [`token:${key}`, ...list] : list;
}

export async function motrixCall(method, params = [], options = {}) {
  const config = normalizeMotrixConfig(options);
  const urls = motrixRpcUrls(config.port);
  const timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : MOTRIX_RPC_TIMEOUT_MS;
  const requestedRetries = Number(options.retries);
  const retries = Number.isInteger(requestedRetries) && requestedRetries > 0
    ? Math.min(MAX_MOTRIX_RETRIES, requestedRetries)
    : 0;
  const retryDelayMs = Number(options.retryDelayMs) >= 0 ? Number(options.retryDelayMs) : MOTRIX_RETRY_DELAY_MS;
  const fetchImpl = options.fetchImpl || fetch;
  const payload = {
    jsonrpc: '2.0',
    id: `ppd-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    method,
    params: withMotrixSecret(config.secret, params)
  };

  const totalAttempts = retries + 1;
  let response = null;
  let lastCause = null;
  for (let attempt = 0; attempt < totalAttempts; attempt += 1) {
    const url = urls[attempt % urls.length];
    const init = {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      cache: 'no-store',
      credentials: 'omit'
    };
    if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
      init.signal = AbortSignal.timeout(timeoutMs);
    }

    try {
      response = await fetchImpl(url, init);
      lastCause = null;
      break;
    } catch (cause) {
      lastCause = cause;
      response = null;
      if (attempt + 1 < totalAttempts) await sleep(retryDelayMs);
    }
  }

  if (!response) {
    throw createError('MOTRIX_UNREACHABLE', {
      message: `無法連線到 Motrix（127.0.0.1:${config.port}），請確認 Motrix 已開啟並檢查 RPC 埠與密鑰。`,
      pauseQueue: true,
      technical: lastCause?.message || ''
    });
  }

  let data = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }

  if (!data || typeof data !== 'object') {
    throw createError('MOTRIX_RPC_ERROR', {
      message: `Motrix 回應格式不正確（HTTP ${response.status}）。`,
      pauseQueue: true
    });
  }

  if (data.error) {
    const detail = String(data.error.message || '').trim();
    throw createError('MOTRIX_RPC_ERROR', {
      message: `Motrix RPC 錯誤${detail ? `：${detail}` : '。'}`,
      apiError: detail,
      pauseQueue: true,
      technical: `${method}${detail ? ` · ${detail}` : ''}`
    });
  }

  if (!response.ok) {
    throw createError('MOTRIX_RPC_ERROR', {
      message: `Motrix 回應 HTTP ${response.status}。`,
      pauseQueue: true
    });
  }

  return data.result;
}

export async function motrixGetVersion(options = {}) {
  const result = await motrixCall('aria2.getVersion', [], { retries: 1, ...options });
  return {
    version: String(result?.version || ''),
    enabledFeatures: Array.isArray(result?.enabledFeatures) ? result.enabledFeatures : []
  };
}

export async function motrixGetGlobalOption(options = {}) {
  const result = await motrixCall('aria2.getGlobalOption', [], { retries: 1, ...options });
  return result && typeof result === 'object' ? result : {};
}

export async function motrixAddUri(uri, downloadOptions = {}, options = {}) {
  const uris = (Array.isArray(uri) ? uri : [uri]).map((value) => String(value || '')).filter(Boolean);
  if (!uris.length) throw createError('NO_DOWNLOAD_LINK');
  // aria2.addUri is not idempotent, so it is intentionally sent without retries.
  const gid = await motrixCall('aria2.addUri', [uris, downloadOptions], options);
  return String(gid || '');
}

export async function motrixTellStatus(gid, keys = [], options = {}) {
  const params = Array.isArray(keys) && keys.length ? [String(gid), keys] : [String(gid)];
  const result = await motrixCall('aria2.tellStatus', params, {
    retries: 1,
    timeoutMs: MOTRIX_STATUS_TIMEOUT_MS,
    ...options
  });
  return result && typeof result === 'object' ? result : {};
}

export async function motrixForceRemove(gid, options = {}) {
  return await motrixCall('aria2.forceRemove', [String(gid)], { retries: 1, ...options });
}

export async function motrixRemoveResult(gid, options = {}) {
  return await motrixCall('aria2.removeDownloadResult', [String(gid)], { retries: 1, ...options });
}

export function normalizeMotrixTask(entry) {
  if (!entry || typeof entry !== 'object') return null;
  const files = Array.isArray(entry.files) ? entry.files : [];
  const paths = files
    .map((file) => String(file?.path || '').trim())
    .filter(Boolean);
  return {
    gid: String(entry.gid || ''),
    status: String(entry.status || ''),
    paths
  };
}

export async function motrixListTasks(options = {}) {
  const rpc = {
    port: options.port,
    secret: options.secret,
    fetchImpl: options.fetchImpl,
    retries: 1
  };
  const keys = ['gid', 'status', 'files'];
  const [active, waiting, stopped] = await Promise.all([
    motrixCall('aria2.tellActive', [keys], rpc).catch(() => []),
    motrixCall('aria2.tellWaiting', [0, 1000, keys], rpc).catch(() => []),
    motrixCall('aria2.tellStopped', [0, 1000, keys], rpc).catch(() => [])
  ]);
  return [...(active || []), ...(waiting || []), ...(stopped || [])]
    .map(normalizeMotrixTask)
    .filter(Boolean);
}

export function splitRelativePath(relativePath) {
  const parts = String(relativePath || '').replace(/\\/g, '/').split('/').filter(Boolean);
  const fileName = parts.pop() || '';
  return { dir: parts.join('/'), fileName };
}

export function joinMotrixDir(baseDir, relativeDir = '') {
  const base = String(baseDir || '').trim().replace(/[\\/]+$/g, '');
  const parts = String(relativeDir || '').replace(/\\/g, '/').split('/').filter(Boolean);
  if (!base) return parts.join('/');
  const sep = base.includes('\\') ? '\\' : '/';
  return [base, ...parts].join(sep);
}

export async function motrixTestConnection(config = {}) {
  const normalized = normalizeMotrixConfig(config);
  const rpc = { port: normalized.port, secret: normalized.secret, fetchImpl: config?.fetchImpl };
  const versionInfo = await motrixGetVersion(rpc);
  let dir = normalized.dir;
  if (!dir) {
    try {
      const globalOptions = await motrixGetGlobalOption(rpc);
      dir = String(globalOptions?.dir || '');
    } catch {
      dir = '';
    }
  }
  return { version: versionInfo.version, dir };
}
