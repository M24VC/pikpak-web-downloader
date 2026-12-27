import test from 'node:test';
import assert from 'node:assert/strict';

function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(body),
    json: async () => body
  };
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(predicate, timeoutMs = 2000) {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) throw new Error('waitFor timed out');
    await wait(10);
  }
}

test('background flow: scan drive folder, queue recursive downloads and complete them', async () => {
  const sessionStore = {};
  const localStore = {};
  const messageListeners = [];
  const downloadChangeListeners = [];
  const downloadCalls = [];
  const downloadStates = new Map();
  let nextDownloadId = 100;
  let currentAuth = {
    accessToken: 'access-token',
    tokenType: 'Bearer',
    userId: 'user-1',
    deviceId: 'd'.repeat(32),
    captchaToken: '',
    captchaExpiresAt: 0,
    accessTokenExpiresAt: Date.now() + 3_600_000
  };

  globalThis.chrome = {
    runtime: {
      onMessage: { addListener(listener) { messageListeners.push(listener); } },
      onInstalled: { addListener() {} }
    },
    action: {
      onClicked: { addListener() {} },
      async setBadgeText() {},
      async setBadgeBackgroundColor() {}
    },
    storage: {
      session: {
        async get(key) {
          if (typeof key === 'string') return { [key]: sessionStore[key] };
          return { ...sessionStore };
        },
        async set(values) { Object.assign(sessionStore, values); }
      },
      local: {
        async get(key) {
          const result = typeof key === 'string' ? { [key]: localStore[key] } : { ...localStore };
          return result;
        },
        set(values, callback) {
          Object.assign(localStore, values);
          if (typeof callback === 'function') callback();
          return Promise.resolve();
        }
      }
    },
    downloads: {
      onChanged: { addListener(listener) { downloadChangeListeners.push(listener); } },
      async download(options) {
        const id = nextDownloadId;
        nextDownloadId += 1;
        downloadCalls.push({ id, options });
        downloadStates.set(id, { id, state: 'in_progress', bytesReceived: 0, totalBytes: 0 });
        return id;
      },
      async resume(id) {
        resumedIds.push(id);
        const current = downloadStates.get(id);
        if (!current || current.state !== 'interrupted') throw new Error('cannot resume');
        downloadStates.set(id, { ...current, state: 'in_progress', error: undefined });
      },
      async search(query) {
        if (query && typeof query.id === 'number') {
          const item = downloadStates.get(query.id);
          return item ? [item] : [];
        }
        return [...downloadStates.values()];
      },
      showDefaultFolder() {}
    },
    tabs: {
      async sendMessage(tabId, message) {
        if (message?.type === 'PPD_REQUEST_AUTH') return { ok: true, auth: currentAuth };
        return null;
      },
      async create() {}
    }
  };

  globalThis.fetch = async (url, init) => {
    const parsed = new URL(url);
    if (parsed.hostname === 'user.mypikpak.com' && parsed.pathname === '/v1/shield/captcha/init') {
      return jsonResponse({ captcha_token: 'cap-token', expires_in: 300 });
    }
    if (parsed.hostname === 'api-drive.mypikpak.com') {
      if (parsed.pathname === '/drive/v1/files/Folder1') {
        return jsonResponse({ id: 'Folder1', name: 'Movies', kind: 'drive#folder' });
      }
      if (parsed.pathname === '/drive/v1/files') {
        const parentId = parsed.searchParams.get('parent_id');
        if (parentId === 'Folder1') {
          return jsonResponse({
            files: [
              { id: 'f1', name: 'a.mp4', kind: 'drive#file', size: '10', parent_id: 'Folder1' },
              { id: 'd1', name: 'Sub', kind: 'drive#folder', parent_id: 'Folder1' }
            ],
            next_page_token: ''
          });
        }
        if (parentId === 'd1') {
          return jsonResponse({
            files: [{ id: 'f2', name: 'b.mp4', kind: 'drive#file', size: '20', parent_id: 'd1' }],
            next_page_token: ''
          });
        }
        return jsonResponse({ files: [], next_page_token: '' });
      }
      if (parsed.pathname === '/drive/v1/files/f1') {
        return jsonResponse({ id: 'f1', name: 'a.mp4', web_content_link: 'https://dl.example/f1' });
      }
      if (parsed.pathname === '/drive/v1/files/f2') {
        return jsonResponse({ id: 'f2', name: 'b.mp4', web_content_link: 'https://dl.example/f2' });
      }
    }
    throw new Error(`Unexpected fetch: ${url} ${init?.method || 'GET'}`);
  };

  await import(`../background.js?test=${Date.now()}`);
  await wait(20);
  assert.equal(messageListeners.length, 1);

  function sendMessage(message, sender = { tab: { id: 7 } }) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`No response for ${message.type}`)), 3000);
      const keepOpen = messageListeners[0](message, sender, (response) => {
        clearTimeout(timer);
        resolve(response);
      });
      if (!keepOpen) {
        clearTimeout(timer);
        reject(new Error(`Listener did not keep channel open for ${message.type}`));
      }
    });
  }

  const scan = await sendMessage({
    type: 'PPD_SCAN_CURRENT',
    context: { pageType: 'drive', mode: 'drive-all', parentId: 'Folder1' },
    auth: currentAuth
  });
  assert.equal(scan.ok, true);
  assert.equal(scan.rootName, 'Movies');
  assert.equal(scan.items.length, 2);
  assert.equal(scan.items[1].kind, 'folder');

  const start = await sendMessage({
    type: 'PPD_START_DOWNLOADS',
    context: { pageType: 'drive', mode: 'drive-all', parentId: 'Folder1' },
    auth: currentAuth,
    items: [
      { id: 'f1', kind: 'file', name: 'a.mp4', size: 10 },
      { id: 'd1', kind: 'folder', name: 'Sub', size: 0 }
    ],
    options: { preserveFolders: true, rootName: 'Movies' }
  });
  assert.equal(start.ok, true);
  assert.equal(start.queued, 2);

  await waitFor(() => downloadCalls.length === 2);
  await wait(30);
  assert.deepEqual(downloadCalls.map((call) => call.options.filename).sort(), [
    'PikPak/Movies/Sub/b.mp4',
    'PikPak/Movies/a.mp4'
  ]);
  assert.deepEqual(downloadCalls.map((call) => call.options.url).sort(), [
    'https://dl.example/f1',
    'https://dl.example/f2'
  ]);

  const queueWhileDownloading = await sendMessage({ type: 'PPD_GET_QUEUE' });
  assert.equal(queueWhileDownloading.summary.counts.total, 2);
  assert.equal(queueWhileDownloading.summary.counts.downloading, 2);

  for (const call of downloadCalls) {
    downloadStates.set(call.id, { id: call.id, state: 'complete', bytesReceived: 10, totalBytes: 10 });
    for (const listener of downloadChangeListeners) {
      listener({ id: call.id, state: { current: 'complete' } });
    }
  }
  await wait(50);

  const queueAfterComplete = await sendMessage({ type: 'PPD_GET_QUEUE' });
  assert.equal(queueAfterComplete.summary.counts.complete, 2);
  assert.equal(queueAfterComplete.summary.counts.downloading, 0);

  const cleared = await sendMessage({ type: 'PPD_CLEAR_FINISHED' });
  assert.equal(cleared.ok, true);
  assert.equal(cleared.removed, 2);
  const queueAfterClear = await sendMessage({ type: 'PPD_GET_QUEUE' });
  assert.equal(queueAfterClear.summary.counts.total, 0);
});


async function loadBackgroundHarness({ fetchImpl, startDownloadId = 100, tabId = 7 }) {
  const sessionStore = {};
  const localStore = {};
  const messageListeners = [];
  const downloadChangeListeners = [];
  const downloadCalls = [];
  const canceledIds = [];
  const resumedIds = [];
  const alarmCalls = [];
  const alarmListeners = [];
  const downloadStates = new Map();
  let nextDownloadId = startDownloadId;
  const currentAuth = {
    accessToken: 'access-token',
    tokenType: 'Bearer',
    userId: 'user-1',
    deviceId: 'd'.repeat(32),
    captchaToken: '',
    captchaExpiresAt: 0,
    accessTokenExpiresAt: Date.now() + 3_600_000
  };

  function emitDownloadChange(delta) {
    for (const listener of downloadChangeListeners) listener(delta);
  }

  globalThis.chrome = {
    runtime: {
      onMessage: { addListener(listener) { messageListeners.push(listener); } },
      onInstalled: { addListener() {} }
    },
    action: {
      onClicked: { addListener() {} },
      async setBadgeText() {},
      async setBadgeBackgroundColor() {}
    },
    storage: {
      session: {
        async get(key) {
          if (typeof key === 'string') return { [key]: sessionStore[key] };
          return { ...sessionStore };
        },
        async set(values) { Object.assign(sessionStore, values); }
      },
      local: {
        async get(key) {
          const result = typeof key === 'string' ? { [key]: localStore[key] } : { ...localStore };
          return result;
        },
        set(values, callback) {
          Object.assign(localStore, values);
          if (typeof callback === 'function') callback();
          return Promise.resolve();
        }
      }
    },
    downloads: {
      onChanged: { addListener(listener) { downloadChangeListeners.push(listener); } },
      async download(options) {
        const id = nextDownloadId;
        nextDownloadId += 1;
        downloadCalls.push({ id, options });
        downloadStates.set(id, { id, state: 'in_progress', bytesReceived: 0, totalBytes: 0 });
        return id;
      },
      async cancel(id) {
        canceledIds.push(id);
        const current = downloadStates.get(id);
        if (current && current.state === 'in_progress') {
          downloadStates.set(id, { ...current, state: 'interrupted', error: 'USER_CANCELED' });
          emitDownloadChange({ id, state: { current: 'interrupted' }, error: { current: 'USER_CANCELED' } });
        }
      },
      async resume(id) {
        resumedIds.push(id);
        const current = downloadStates.get(id);
        if (!current || current.state !== 'interrupted') throw new Error('cannot resume');
        downloadStates.set(id, { ...current, state: 'in_progress', error: undefined });
      },
      async search(query) {
        if (query && typeof query.id === 'number') {
          const item = downloadStates.get(query.id);
          return item ? [item] : [];
        }
        return [...downloadStates.values()];
      },
      showDefaultFolder() {}
    },
    alarms: {
      onAlarm: { addListener(listener) { alarmListeners.push(listener); } },
      create(name, info) { alarmCalls.push({ type: 'create', name, info }); return Promise.resolve(); },
      clear(name) { alarmCalls.push({ type: 'clear', name }); return Promise.resolve(true); }
    },
    tabs: {
      async sendMessage(targetTabId, message) {
        if (message?.type === 'PPD_REQUEST_AUTH') return { ok: true, auth: currentAuth };
        return null;
      },
      async create() {}
    }
  };

  globalThis.fetch = fetchImpl;

  await import(`../background.js?test=${Date.now()}-${Math.random().toString(36).slice(2)}`);
  await wait(20);
  assert.equal(messageListeners.length, 1);

  function sendMessage(message, sender = { tab: { id: tabId } }) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`No response for ${message.type}`)), 3000);
      const keepOpen = messageListeners[0](message, sender, (response) => {
        clearTimeout(timer);
        resolve(response);
      });
      if (!keepOpen) {
        clearTimeout(timer);
        reject(new Error(`Listener did not keep channel open for ${message.type}`));
      }
    });
  }

  return { currentAuth, downloadCalls, canceledIds, resumedIds, alarmCalls, alarmListeners, downloadStates, emitDownloadChange, sendMessage, messageListeners };
}

test('background cancel: cancels active and pending downloads and honors a custom root folder', async () => {
  const harness = await loadBackgroundHarness({
    startDownloadId: 200,
    fetchImpl: async (url) => {
      const parsed = new URL(url);
      if (parsed.hostname === 'user.mypikpak.com' && parsed.pathname === '/v1/shield/captcha/init') {
        return jsonResponse({ captcha_token: 'cap-token', expires_in: 300 });
      }
      if (parsed.hostname === 'api-drive.mypikpak.com') {
        if (parsed.pathname === '/drive/v1/files') {
          return jsonResponse({ files: [], next_page_token: '' });
        }
        const match = parsed.pathname.match(/^\/drive\/v1\/files\/(f\d+)$/);
        if (match) {
          return jsonResponse({ id: match[1], name: `${match[1]}.bin`, web_content_link: `https://dl.example/${match[1]}` });
        }
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }
  });

  const start = await harness.sendMessage({
    type: 'PPD_START_DOWNLOADS',
    context: { pageType: 'drive', mode: 'drive-all', parentId: null },
    auth: harness.currentAuth,
    items: ['f1', 'f2', 'f3', 'f4'].map((id) => ({ id, kind: 'file', name: `${id}.bin`, size: 5 })),
    options: { preserveFolders: false, rootFolder: '我的下載/影片' }
  });
  assert.equal(start.ok, true);
  assert.equal(start.queued, 4);

  await waitFor(() => harness.downloadCalls.length === 2);
  await wait(30);
  assert.deepEqual(
    harness.downloadCalls.map((call) => call.options.filename).sort(),
    ['我的下載/影片/f1.bin', '我的下載/影片/f2.bin']
  );

  const queueBeforeCancel = await harness.sendMessage({ type: 'PPD_GET_QUEUE' });
  assert.equal(queueBeforeCancel.summary.counts.downloading, 2);
  assert.equal(queueBeforeCancel.summary.counts.pending, 2);
  const activeItem = queueBeforeCancel.summary.items.find((item) => item.status === 'downloading');
  assert.ok(activeItem);

  const cancelOne = await harness.sendMessage({ type: 'PPD_CANCEL_ITEM', uid: activeItem.uid });
  assert.equal(cancelOne.ok, true);
  assert.equal(cancelOne.canceled, true);

  await waitFor(() => harness.downloadCalls.length === 3);
  await wait(20);

  const cancelAll = await harness.sendMessage({ type: 'PPD_CANCEL_ALL' });
  assert.equal(cancelAll.ok, true);
  assert.equal(cancelAll.canceled, 3);
  await wait(60);

  assert.equal(harness.downloadCalls.length, 3);
  assert.equal(harness.canceledIds.length, 3);

  const queueAfterCancel = await harness.sendMessage({ type: 'PPD_GET_QUEUE' });
  assert.equal(queueAfterCancel.summary.counts.canceled, 4);
  assert.equal(queueAfterCancel.summary.counts.active, 0);
  assert.equal(queueAfterCancel.summary.counts.downloading, 0);
  assert.equal(queueAfterCancel.summary.counts.pending, 0);

  const cleared = await harness.sendMessage({ type: 'PPD_CLEAR_FINISHED' });
  assert.equal(cleared.removed, 4);
});

test('background cancel: canceling while resolving prevents the browser download from starting', async () => {
  let releaseResolve;
  const resolveGate = new Promise((resolve) => { releaseResolve = resolve; });
  let resolveStarted = false;

  const harness = await loadBackgroundHarness({
    fetchImpl: async (url) => {
      const parsed = new URL(url);
      if (parsed.hostname === 'user.mypikpak.com' && parsed.pathname === '/v1/shield/captcha/init') {
        return jsonResponse({ captcha_token: 'cap-token', expires_in: 300 });
      }
      if (parsed.hostname === 'api-drive.mypikpak.com') {
        if (parsed.pathname === '/drive/v1/files') {
          return jsonResponse({ files: [], next_page_token: '' });
        }
        if (parsed.pathname === '/drive/v1/files/f1') {
          resolveStarted = true;
          await resolveGate;
          return jsonResponse({ id: 'f1', name: 'a.bin', web_content_link: 'https://dl.example/f1' });
        }
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }
  });

  const start = await harness.sendMessage({
    type: 'PPD_START_DOWNLOADS',
    context: { pageType: 'drive', mode: 'drive-all', parentId: null },
    auth: harness.currentAuth,
    items: [{ id: 'f1', kind: 'file', name: 'a.bin', size: 10 }],
    options: { preserveFolders: false, rootFolder: '自訂資料夾' }
  });
  assert.equal(start.ok, true);

  let resolvingItem = null;
  const deadline = Date.now() + 2000;
  while (!resolvingItem) {
    if (Date.now() > deadline) throw new Error('Timed out waiting for resolving status');
    const queue = await harness.sendMessage({ type: 'PPD_GET_QUEUE' });
    resolvingItem = queue.summary.items.find((item) => item.status === 'resolving');
    if (!resolvingItem) await wait(10);
  }
  assert.equal(resolveStarted, true);

  const cancel = await harness.sendMessage({ type: 'PPD_CANCEL_ITEM', uid: resolvingItem.uid });
  assert.equal(cancel.ok, true);
  assert.equal(cancel.canceled, true);

  releaseResolve();
  await wait(80);

  assert.equal(harness.downloadCalls.length, 0);
  const queueAfter = await harness.sendMessage({ type: 'PPD_GET_QUEUE' });
  assert.equal(queueAfter.summary.counts.canceled, 1);
  assert.equal(queueAfter.summary.counts.active, 0);
});

test('background motrix: sends tasks to Motrix RPC, tracks progress, starts the next item and cancels', async () => {
  const motrixTasks = new Map();
  const motrixAddCalls = [];
  const motrixRemoved = [];
  let nextGid = 0;

  const harness = await loadBackgroundHarness({
    startDownloadId: 300,
    fetchImpl: async (url, init) => {
      const parsed = new URL(url);
      if (parsed.hostname === '127.0.0.1' && parsed.port === '16800' && parsed.pathname === '/jsonrpc') {
        const body = JSON.parse(init.body);
        if (body.method === 'aria2.getGlobalOption') {
          return jsonResponse({ jsonrpc: '2.0', id: body.id, result: { dir: 'C:\\Users\\Test\\Downloads' } });
        }
        if (body.method === 'aria2.addUri') {
          nextGid += 1;
          const gid = `g${nextGid}`;
          motrixAddCalls.push({ gid, params: body.params });
          motrixTasks.set(gid, { gid, status: 'active', totalLength: '100', completedLength: '10', errorMessage: '' });
          return jsonResponse({ jsonrpc: '2.0', id: body.id, result: gid });
        }
        if (body.method === 'aria2.tellStatus') {
          const gid = body.params[1];
          const task = motrixTasks.get(gid);
          if (!task) return jsonResponse({ jsonrpc: '2.0', id: body.id, error: { code: 1, message: `GID#${gid} is not found` } });
          return jsonResponse({ jsonrpc: '2.0', id: body.id, result: task });
        }
        if (body.method === 'aria2.forceRemove') {
          const gid = body.params[1];
          motrixRemoved.push(gid);
          const task = motrixTasks.get(gid);
          if (task) task.status = 'removed';
          return jsonResponse({ jsonrpc: '2.0', id: body.id, result: gid });
        }
        throw new Error(`Unexpected Motrix method ${body.method}`);
      }
      if (parsed.hostname === 'user.mypikpak.com' && parsed.pathname === '/v1/shield/captcha/init') {
        return jsonResponse({ captcha_token: 'cap-token', expires_in: 300 });
      }
      if (parsed.hostname === 'api-drive.mypikpak.com') {
        if (parsed.pathname === '/drive/v1/files') return jsonResponse({ files: [], next_page_token: '' });
        const match = parsed.pathname.match(/^\/drive\/v1\/files\/(f\d+)$/);
        if (match) {
          return jsonResponse({ id: match[1], name: `${match[1]}.bin`, web_content_link: `https://dl.example/${match[1]}` });
        }
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }
  });

  const start = await harness.sendMessage({
    type: 'PPD_START_DOWNLOADS',
    context: { pageType: 'drive', mode: 'drive-all', parentId: null },
    auth: harness.currentAuth,
    items: ['f1', 'f2', 'f3'].map((id) => ({ id, kind: 'file', name: `${id}.bin`, size: 100 })),
    options: {
      preserveFolders: false,
      rootFolder: 'PikPak',
      downloader: 'motrix',
      motrix: { port: '16800', secret: 'tok', dir: '' }
    }
  });
  assert.equal(start.ok, true);
  assert.equal(start.queued, 3);

  await waitFor(() => motrixAddCalls.length === 2);
  await wait(30);
  assert.equal(harness.downloadCalls.length, 0);
  assert.deepEqual(motrixAddCalls.map((call) => call.params[0]), ['token:tok', 'token:tok']);
  assert.deepEqual(motrixAddCalls[0].params[1], ['https://dl.example/f1']);
  assert.deepEqual(motrixAddCalls[0].params[2], { out: 'f1.bin', dir: 'C:\\Users\\Test\\Downloads\\PikPak' });
  assert.equal(harness.alarmCalls.some((call) => call.type === 'create' && call.name === 'ppd-motrix-poll'), true);

  motrixTasks.set('g1', { gid: 'g1', status: 'complete', totalLength: '100', completedLength: '100', errorMessage: '' });
  const midQueue = await harness.sendMessage({ type: 'PPD_GET_QUEUE' });
  assert.equal(midQueue.summary.counts.complete, 1);
  assert.equal(midQueue.summary.counts.downloading, 1);
  assert.equal(midQueue.summary.items.find((item) => item.name === 'f1.bin').receivedBytes, 100);

  await waitFor(() => motrixAddCalls.length === 3);
  await wait(20);

  const beforeCancel = await harness.sendMessage({ type: 'PPD_GET_QUEUE' });
  const g2Item = beforeCancel.summary.items.find((item) => item.name === 'f2.bin');
  assert.equal(g2Item.status, 'downloading');
  const cancel = await harness.sendMessage({ type: 'PPD_CANCEL_ITEM', uid: g2Item.uid });
  assert.equal(cancel.ok, true);
  assert.equal(cancel.canceled, true);
  assert.deepEqual(motrixRemoved, ['g2']);

  motrixTasks.set('g3', { gid: 'g3', status: 'complete', totalLength: '100', completedLength: '100', errorMessage: '' });
  const finalQueue = await harness.sendMessage({ type: 'PPD_GET_QUEUE' });
  assert.equal(finalQueue.summary.counts.complete, 2);
  assert.equal(finalQueue.summary.counts.canceled, 1);
  assert.equal(finalQueue.summary.counts.active, 0);
  assert.equal(harness.alarmCalls.some((call) => call.type === 'clear' && call.name === 'ppd-motrix-poll'), true);
});

test('background motrix: connection failure marks the item failed, pauses the queue and reports the error', async () => {
  const harness = await loadBackgroundHarness({
    fetchImpl: async (url) => {
      const parsed = new URL(url);
      if (parsed.hostname === '127.0.0.1') throw new Error('connect ECONNREFUSED');
      if (parsed.hostname === 'user.mypikpak.com' && parsed.pathname === '/v1/shield/captcha/init') {
        return jsonResponse({ captcha_token: 'cap-token', expires_in: 300 });
      }
      if (parsed.hostname === 'api-drive.mypikpak.com') {
        if (parsed.pathname === '/drive/v1/files') return jsonResponse({ files: [], next_page_token: '' });
        const match = parsed.pathname.match(/^\/drive\/v1\/files\/(f\d+)$/);
        if (match) {
          return jsonResponse({ id: match[1], name: `${match[1]}.bin`, web_content_link: `https://dl.example/${match[1]}` });
        }
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }
  });

  const start = await harness.sendMessage({
    type: 'PPD_START_DOWNLOADS',
    context: { pageType: 'drive', mode: 'drive-all', parentId: null },
    auth: harness.currentAuth,
    items: [
      { id: 'f1', kind: 'file', name: 'f1.bin', size: 100 },
      { id: 'f2', kind: 'file', name: 'f2.bin', size: 100 }
    ],
    options: {
      preserveFolders: false,
      downloader: 'motrix',
      motrix: { port: '16800', secret: '', dir: '' }
    }
  });
  assert.equal(start.ok, true);

  let summary = null;
  const deadline = Date.now() + 2000;
  while (Date.now() < deadline) {
    const response = await harness.sendMessage({ type: 'PPD_GET_QUEUE' });
    summary = response.summary;
    if (summary.counts.error === 1) break;
    await wait(15);
  }
  assert.equal(summary.counts.error, 1);
  assert.equal(summary.counts.pending, 1);
  assert.match(summary.pausedReason, /Motrix/);
  const failed = summary.items.find((item) => item.status === 'error');
  assert.match(failed.error, /Motrix/);

  const testResponse = await harness.sendMessage({ type: 'PPD_MOTRIX_TEST', settings: { port: '16800', secret: '', dir: '' } });
  assert.equal(testResponse.ok, false);
  assert.equal(testResponse.error.code, 'MOTRIX_UNREACHABLE');
});

test('background motrix: an explicit motrix.dir overrides the Motrix default download directory', async () => {
  const addCalls = [];
  let globalOptionCalls = 0;

  const harness = await loadBackgroundHarness({
    fetchImpl: async (url, init) => {
      const parsed = new URL(url);
      if (parsed.hostname === '127.0.0.1' && parsed.pathname === '/jsonrpc') {
        const body = JSON.parse(init.body);
        if (body.method === 'aria2.getGlobalOption') {
          globalOptionCalls += 1;
          return jsonResponse({ jsonrpc: '2.0', id: body.id, result: { dir: 'C:\\Users\\Test\\Downloads' } });
        }
        if (body.method === 'aria2.addUri') {
          addCalls.push(body.params);
          return jsonResponse({ jsonrpc: '2.0', id: body.id, result: 'gid-override' });
        }
        if (body.method === 'aria2.tellStatus') {
          return jsonResponse({ jsonrpc: '2.0', id: body.id, result: { status: 'complete', totalLength: '10', completedLength: '10', errorMessage: '' } });
        }
      }
      if (parsed.hostname === 'user.mypikpak.com' && parsed.pathname === '/v1/shield/captcha/init') {
        return jsonResponse({ captcha_token: 'cap-token', expires_in: 300 });
      }
      if (parsed.hostname === 'api-drive.mypikpak.com') {
        if (parsed.pathname === '/drive/v1/files') return jsonResponse({ files: [], next_page_token: '' });
        if (parsed.pathname === '/drive/v1/files/f1') {
          return jsonResponse({ id: 'f1', name: 'f1.bin', web_content_link: 'https://dl.example/f1' });
        }
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }
  });

  const start = await harness.sendMessage({
    type: 'PPD_START_DOWNLOADS',
    context: { pageType: 'drive', mode: 'drive-all', parentId: 'Folder1' },
    auth: harness.currentAuth,
    items: [{ id: 'f1', kind: 'file', name: 'f1.bin', size: 10 }],
    options: {
      preserveFolders: true,
      rootName: 'Movies',
      rootFolder: 'PikPak',
      downloader: 'motrix',
      motrix: { port: '16800', secret: '', dir: 'D:\\Downloads' }
    }
  });
  assert.equal(start.ok, true);

  await waitFor(() => addCalls.length === 1);
  assert.deepEqual(addCalls[0][0], ['https://dl.example/f1']);
  assert.deepEqual(addCalls[0][1], { out: 'f1.bin', dir: 'D:\\Downloads\\PikPak\\Movies' });

  const queue = await harness.sendMessage({ type: 'PPD_GET_QUEUE' });
  assert.equal(queue.summary.counts.complete, 1);
});

test('background scan: a subfolder with repeated network failures is reported without aborting the whole folder', async () => {
  const harness = await loadBackgroundHarness({
    fetchImpl: async (url) => {
      const parsed = new URL(url);
      if (parsed.hostname === 'user.mypikpak.com' && parsed.pathname === '/v1/shield/captcha/init') {
        return jsonResponse({ captcha_token: 'cap-scan-retry', expires_in: 300 });
      }
      if (parsed.hostname === 'api-drive.mypikpak.com') {
        if (parsed.pathname === '/drive/v1/files') {
          const parentId = parsed.searchParams.get('parent_id') || '';
          if (parentId === 'root-folder') {
            return jsonResponse({
              files: [
                { id: 'bad-folder', name: '壞掉的子資料夾', kind: 'drive#folder', parent_id: 'root-folder' },
                { id: 'good-folder', name: 'Good', kind: 'drive#folder', parent_id: 'root-folder' }
              ],
              next_page_token: ''
            });
          }
          if (parentId === 'bad-folder') throw new TypeError('Failed to fetch');
          if (parentId === 'good-folder') {
            return jsonResponse({
              files: [{ id: 'f1', name: 'ok.bin', kind: 'drive#file', size: '10', parent_id: 'good-folder' }],
              next_page_token: ''
            });
          }
          return jsonResponse({ files: [], next_page_token: '' });
        }
        if (parsed.pathname === '/drive/v1/files/f1') {
          return jsonResponse({ id: 'f1', name: 'ok.bin', web_content_link: 'https://dl.example/f1' });
        }
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }
  });

  const start = await harness.sendMessage({
    type: 'PPD_START_DOWNLOADS',
    context: { pageType: 'drive', mode: 'drive-all', parentId: null },
    auth: harness.currentAuth,
    items: [{ id: 'root-folder', kind: 'folder', name: '原創', size: 0 }],
    options: { preserveFolders: true, rootFolder: 'PikPak' }
  });
  assert.equal(start.ok, true);
  assert.equal(start.queued, 1);
  assert.equal(start.errors.length, 1);
  assert.equal(start.errors[0].name, '壞掉的子資料夾');

  await waitFor(() => harness.downloadCalls.length === 1);
  assert.equal(harness.downloadCalls[0].options.filename, 'PikPak/原創/Good/ok.bin');
});


test('background motrix: concurrency follows Motrix max-concurrent-downloads and pushes more tasks as others finish', async () => {
  const tasks = new Map();
  const addCalls = [];
  let nextGid = 0;

  const harness = await loadBackgroundHarness({
    fetchImpl: async (url, init) => {
      const parsed = new URL(url);
      if ((parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost') && parsed.pathname === '/jsonrpc') {
        const body = JSON.parse(init.body);
        if (body.method === 'aria2.getGlobalOption') {
          return jsonResponse({
            jsonrpc: '2.0',
            id: body.id,
            result: { dir: 'C:\\Users\\Test\\Downloads', 'max-concurrent-downloads': '3' }
          });
        }
        if (body.method === 'aria2.addUri') {
          nextGid += 1;
          const gid = `g${nextGid}`;
          addCalls.push({ gid, params: body.params });
          tasks.set(gid, { gid, status: 'active', totalLength: '100', completedLength: '0', errorMessage: '' });
          return jsonResponse({ jsonrpc: '2.0', id: body.id, result: gid });
        }
        if (body.method === 'aria2.tellStatus') {
          const gid = body.params[1];
          return jsonResponse({ jsonrpc: '2.0', id: body.id, result: tasks.get(gid) });
        }
        if (body.method === 'aria2.forceRemove') {
          const gid = body.params[1];
          const task = tasks.get(gid);
          if (task) task.status = 'removed';
          return jsonResponse({ jsonrpc: '2.0', id: body.id, result: gid });
        }
      }
      if (parsed.hostname === 'user.mypikpak.com' && parsed.pathname === '/v1/shield/captcha/init') {
        return jsonResponse({ captcha_token: 'cap-token', expires_in: 300 });
      }
      if (parsed.hostname === 'api-drive.mypikpak.com') {
        if (parsed.pathname === '/drive/v1/files') return jsonResponse({ files: [], next_page_token: '' });
        const match = parsed.pathname.match(/^\/drive\/v1\/files\/(f\d+)$/);
        if (match) {
          return jsonResponse({ id: match[1], name: `${match[1]}.bin`, web_content_link: `https://dl.example/${match[1]}` });
        }
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }
  });

  const start = await harness.sendMessage({
    type: 'PPD_START_DOWNLOADS',
    context: { pageType: 'drive', mode: 'drive-all', parentId: null },
    auth: harness.currentAuth,
    items: ['f1', 'f2', 'f3', 'f4', 'f5'].map((id) => ({ id, kind: 'file', name: `${id}.bin`, size: 100 })),
    options: {
      preserveFolders: false,
      rootFolder: 'PikPak',
      downloader: 'motrix',
      motrix: { port: '16800', secret: 'tok', dir: '' }
    }
  });
  assert.equal(start.ok, true);

  await waitFor(() => addCalls.length === 3);
  await wait(30);
  assert.equal(addCalls.length, 3);

  // Finish the first task; the next refresh must push the fourth task to Motrix.
  tasks.set('g1', { gid: 'g1', status: 'complete', totalLength: '100', completedLength: '100', errorMessage: '' });
  const mid = await harness.sendMessage({ type: 'PPD_GET_QUEUE' });
  assert.equal(mid.summary.counts.complete, 1);
  await waitFor(() => addCalls.length === 4);

  // Finish the active tasks; the next refresh must push the last remaining task.
  for (const task of tasks.values()) {
    if (task.status === 'active') task.status = 'complete';
  }
  await harness.sendMessage({ type: 'PPD_GET_QUEUE' });
  await waitFor(() => addCalls.length === 5);
  await wait(20);
  tasks.set('g5', { gid: 'g5', status: 'complete', totalLength: '100', completedLength: '100', errorMessage: '' });
  const final = await harness.sendMessage({ type: 'PPD_GET_QUEUE' });
  assert.equal(final.summary.counts.complete, 5);
  assert.equal(final.summary.counts.active, 0);
});

test('background motrix: a transient tellStatus failure is retried and does not raise a connection warning', async () => {
  const tasks = new Map();
  let tellStatusFailuresLeft = 1;
  let tellStatusCalls = 0;

  const harness = await loadBackgroundHarness({
    fetchImpl: async (url, init) => {
      const parsed = new URL(url);
      if ((parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost') && parsed.pathname === '/jsonrpc') {
        const body = JSON.parse(init.body);
        if (body.method === 'aria2.getGlobalOption') {
          return jsonResponse({ jsonrpc: '2.0', id: body.id, result: { dir: 'C:\\Users\\Test\\Downloads' } });
        }
        if (body.method === 'aria2.addUri') {
          tasks.set('g-transient', { gid: 'g-transient', status: 'active', totalLength: '10', completedLength: '5', errorMessage: '' });
          return jsonResponse({ jsonrpc: '2.0', id: body.id, result: 'g-transient' });
        }
        if (body.method === 'aria2.tellStatus') {
          tellStatusCalls += 1;
          if (tellStatusFailuresLeft > 0) {
            tellStatusFailuresLeft -= 1;
            throw new TypeError('Failed to fetch');
          }
          return jsonResponse({ jsonrpc: '2.0', id: body.id, result: tasks.get('g-transient') });
        }
      }
      if (parsed.hostname === 'user.mypikpak.com' && parsed.pathname === '/v1/shield/captcha/init') {
        return jsonResponse({ captcha_token: 'cap-token', expires_in: 300 });
      }
      if (parsed.hostname === 'api-drive.mypikpak.com') {
        if (parsed.pathname === '/drive/v1/files') return jsonResponse({ files: [], next_page_token: '' });
        if (parsed.pathname === '/drive/v1/files/f1') {
          return jsonResponse({ id: 'f1', name: 'f1.bin', web_content_link: 'https://dl.example/f1' });
        }
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }
  });

  const start = await harness.sendMessage({
    type: 'PPD_START_DOWNLOADS',
    context: { pageType: 'drive', mode: 'drive-all', parentId: null },
    auth: harness.currentAuth,
    items: [{ id: 'f1', kind: 'file', name: 'f1.bin', size: 10 }],
    options: {
      preserveFolders: false,
      downloader: 'motrix',
      motrix: { port: '16800', secret: '', dir: '' }
    }
  });
  assert.equal(start.ok, true);
  await waitFor(() => tasks.has('g-transient'));
  await wait(30);

  const mid = await harness.sendMessage({ type: 'PPD_GET_QUEUE' });
  assert.ok(tellStatusCalls >= 2);
  assert.equal(mid.summary.counts.downloading, 1);
  assert.equal(mid.summary.motrixWarning, '');
  assert.equal(mid.summary.pausedReason, '');
});

test('background motrix: connection warning appears only after repeated failed polls and clears on recovery', async () => {
  const tasks = new Map();
  let tellStatusUnreachable = true;

  const harness = await loadBackgroundHarness({
    fetchImpl: async (url, init) => {
      const parsed = new URL(url);
      if (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost') {
        if (parsed.pathname !== '/jsonrpc') throw new Error(`Unexpected RPC path: ${url}`);
        const body = JSON.parse(init.body);
        if (body.method === 'aria2.getGlobalOption') {
          return jsonResponse({ jsonrpc: '2.0', id: body.id, result: { dir: 'C:\\Users\\Test\\Downloads' } });
        }
        if (body.method === 'aria2.addUri') {
          tasks.set('g-warn', { gid: 'g-warn', status: 'active', totalLength: '10', completedLength: '2', errorMessage: '' });
          return jsonResponse({ jsonrpc: '2.0', id: body.id, result: 'g-warn' });
        }
        if (body.method === 'aria2.tellStatus') {
          if (tellStatusUnreachable) throw new TypeError('Failed to fetch');
          return jsonResponse({ jsonrpc: '2.0', id: body.id, result: tasks.get('g-warn') });
        }
      }
      if (parsed.hostname === 'user.mypikpak.com' && parsed.pathname === '/v1/shield/captcha/init') {
        return jsonResponse({ captcha_token: 'cap-token', expires_in: 300 });
      }
      if (parsed.hostname === 'api-drive.mypikpak.com') {
        if (parsed.pathname === '/drive/v1/files') return jsonResponse({ files: [], next_page_token: '' });
        if (parsed.pathname === '/drive/v1/files/f1') {
          return jsonResponse({ id: 'f1', name: 'f1.bin', web_content_link: 'https://dl.example/f1' });
        }
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }
  });

  const start = await harness.sendMessage({
    type: 'PPD_START_DOWNLOADS',
    context: { pageType: 'drive', mode: 'drive-all', parentId: null },
    auth: harness.currentAuth,
    items: [{ id: 'f1', kind: 'file', name: 'f1.bin', size: 10 }],
    options: {
      preserveFolders: false,
      downloader: 'motrix',
      motrix: { port: '16800', secret: '', dir: '' }
    }
  });
  assert.equal(start.ok, true);
  await waitFor(() => tasks.has('g-warn'));
  await wait(30);

  const firstPoll = await harness.sendMessage({ type: 'PPD_GET_QUEUE' });
  assert.equal(firstPoll.summary.motrixWarning, '');
  const secondPoll = await harness.sendMessage({ type: 'PPD_GET_QUEUE' });
  assert.equal(secondPoll.summary.motrixWarning, '');
  const thirdPoll = await harness.sendMessage({ type: 'PPD_GET_QUEUE' });
  assert.match(thirdPoll.summary.motrixWarning, /Motrix/);
  assert.equal(thirdPoll.summary.pausedReason, '');
  assert.equal(thirdPoll.summary.counts.downloading, 1);

  tellStatusUnreachable = false;
  const recovered = await harness.sendMessage({ type: 'PPD_GET_QUEUE' });
  assert.equal(recovered.summary.motrixWarning, '');
  assert.equal(recovered.summary.counts.downloading, 1);
});


test('background concurrency: browser downloads honor the configured concurrency', async () => {
  const harness = await loadBackgroundHarness({
    startDownloadId: 400,
    fetchImpl: async (url) => {
      const parsed = new URL(url);
      if (parsed.hostname === 'user.mypikpak.com' && parsed.pathname === '/v1/shield/captcha/init') {
        return jsonResponse({ captcha_token: 'cap-token', expires_in: 300 });
      }
      if (parsed.hostname === 'api-drive.mypikpak.com') {
        if (parsed.pathname === '/drive/v1/files') return jsonResponse({ files: [], next_page_token: '' });
        const match = parsed.pathname.match(/^\/drive\/v1\/files\/(f\d+)$/);
        if (match) {
          return jsonResponse({ id: match[1], name: `${match[1]}.bin`, web_content_link: `https://dl.example/${match[1]}` });
        }
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }
  });

  const start = await harness.sendMessage({
    type: 'PPD_START_DOWNLOADS',
    context: { pageType: 'drive', mode: 'drive-all', parentId: null },
    auth: harness.currentAuth,
    items: ['f1', 'f2', 'f3', 'f4', 'f5'].map((id) => ({ id, kind: 'file', name: `${id}.bin`, size: 10 })),
    options: { preserveFolders: false, concurrency: '3' }
  });
  assert.equal(start.ok, true);

  await waitFor(() => harness.downloadCalls.length === 3);
  await wait(30);
  assert.equal(harness.downloadCalls.length, 3);

  const first = harness.downloadCalls[0];
  harness.downloadStates.set(first.id, { id: first.id, state: 'complete', bytesReceived: 10, totalBytes: 10 });
  harness.emitDownloadChange({ id: first.id, state: { current: 'complete' } });

  await waitFor(() => harness.downloadCalls.length === 4);
  await wait(20);
  assert.equal(harness.downloadCalls.length, 4);
});

test('background motrix: an explicit concurrency value overrides Motrix max-concurrent-downloads', async () => {
  const tasks = new Map();
  const addCalls = [];
  let nextGid = 0;

  const harness = await loadBackgroundHarness({
    fetchImpl: async (url, init) => {
      const parsed = new URL(url);
      if ((parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost') && parsed.pathname === '/jsonrpc') {
        const body = JSON.parse(init.body);
        if (body.method === 'aria2.getGlobalOption') {
          return jsonResponse({ jsonrpc: '2.0', id: body.id, result: { dir: 'C:\\Users\\Test\\Downloads', 'max-concurrent-downloads': '5' } });
        }
        if (body.method === 'aria2.addUri') {
          nextGid += 1;
          const gid = `g${nextGid}`;
          addCalls.push(gid);
          tasks.set(gid, { gid, status: 'active', totalLength: '100', completedLength: '0', errorMessage: '' });
          return jsonResponse({ jsonrpc: '2.0', id: body.id, result: gid });
        }
        if (body.method === 'aria2.tellStatus') {
          const gid = body.params[1];
          return jsonResponse({ jsonrpc: '2.0', id: body.id, result: tasks.get(gid) });
        }
      }
      if (parsed.hostname === 'user.mypikpak.com' && parsed.pathname === '/v1/shield/captcha/init') {
        return jsonResponse({ captcha_token: 'cap-token', expires_in: 300 });
      }
      if (parsed.hostname === 'api-drive.mypikpak.com') {
        if (parsed.pathname === '/drive/v1/files') return jsonResponse({ files: [], next_page_token: '' });
        const match = parsed.pathname.match(/^\/drive\/v1\/files\/(f\d+)$/);
        if (match) {
          return jsonResponse({ id: match[1], name: `${match[1]}.bin`, web_content_link: `https://dl.example/${match[1]}` });
        }
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }
  });

  const start = await harness.sendMessage({
    type: 'PPD_START_DOWNLOADS',
    context: { pageType: 'drive', mode: 'drive-all', parentId: null },
    auth: harness.currentAuth,
    items: ['f1', 'f2', 'f3'].map((id) => ({ id, kind: 'file', name: `${id}.bin`, size: 100 })),
    options: {
      preserveFolders: false,
      downloader: 'motrix',
      concurrency: '1',
      motrix: { port: '16800', secret: 'tok', dir: '' }
    }
  });
  assert.equal(start.ok, true);

  await waitFor(() => addCalls.length === 1);
  await wait(50);
  assert.equal(addCalls.length, 1);
});

test('background motrix: explicit per-task connections are sent as split and max-connection-per-server', async () => {
  const addCalls = [];
  const harness = await loadBackgroundHarness({
    fetchImpl: async (url, init) => {
      const parsed = new URL(url);
      if ((parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost') && parsed.pathname === '/jsonrpc') {
        const body = JSON.parse(init.body);
        if (body.method === 'aria2.getGlobalOption') {
          return jsonResponse({ jsonrpc: '2.0', id: body.id, result: { dir: 'C:\\Users\\Test\\Downloads' } });
        }
        if (body.method === 'aria2.addUri') {
          addCalls.push(body.params);
          return jsonResponse({ jsonrpc: '2.0', id: body.id, result: 'gid-conn' });
        }
        if (body.method === 'aria2.tellStatus') {
          return jsonResponse({ jsonrpc: '2.0', id: body.id, result: { status: 'complete', totalLength: '10', completedLength: '10', errorMessage: '' } });
        }
      }
      if (parsed.hostname === 'user.mypikpak.com' && parsed.pathname === '/v1/shield/captcha/init') {
        return jsonResponse({ captcha_token: 'cap-token', expires_in: 300 });
      }
      if (parsed.hostname === 'api-drive.mypikpak.com') {
        if (parsed.pathname === '/drive/v1/files') return jsonResponse({ files: [], next_page_token: '' });
        if (parsed.pathname === '/drive/v1/files/f1') {
          return jsonResponse({ id: 'f1', name: 'f1.bin', web_content_link: 'https://dl.example/f1' });
        }
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }
  });

  const start = await harness.sendMessage({
    type: 'PPD_START_DOWNLOADS',
    context: { pageType: 'drive', mode: 'drive-all', parentId: null },
    auth: harness.currentAuth,
    items: [{ id: 'f1', kind: 'file', name: 'f1.bin', size: 10 }],
    options: {
      preserveFolders: false,
      downloader: 'motrix',
      motrix: { port: '16800', secret: '', dir: 'D:\\Downloads', connections: '16' }
    }
  });
  assert.equal(start.ok, true);

  await waitFor(() => addCalls.length === 1);
  assert.deepEqual(addCalls[0][0], ['https://dl.example/f1']);
  assert.deepEqual(addCalls[0][1], {
    out: 'f1.bin',
    dir: 'D:\\Downloads\\PikPak',
    split: '16',
    'max-connection-per-server': '16'
  });
});

async function driveHarnessWithFiles(fileIds, options = {}) {
  return loadBackgroundHarness({
    startDownloadId: options.startDownloadId || 500,
    fetchImpl: async (url) => {
      const parsed = new URL(url);
      if (parsed.hostname === 'user.mypikpak.com' && parsed.pathname === '/v1/shield/captcha/init') {
        return jsonResponse({ captcha_token: 'cap-token', expires_in: 300 });
      }
      if (parsed.hostname === 'api-drive.mypikpak.com') {
        if (parsed.pathname === '/drive/v1/files') return jsonResponse({ files: [], next_page_token: '' });
        const match = parsed.pathname.match(/^\/drive\/v1\/files\/(f\d+)$/);
        if (match && fileIds.includes(match[1])) {
          return jsonResponse({ id: match[1], name: `${match[1]}.bin`, web_content_link: `https://dl.example/${match[1]}` });
        }
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }
  });
}

function startRequest(ids, extraOptions = {}) {
  return {
    type: 'PPD_START_DOWNLOADS',
    context: { pageType: 'drive', mode: 'drive-all', parentId: null },
    auth: { accessToken: 'test-token', tokenType: 'Bearer', deviceId: 'd'.repeat(32), accessTokenExpiresAt: Date.now() + 3_600_000 },
    items: ids.map((id) => ({ id, kind: 'file', name: `${id}.bin`, size: 10 })),
    options: { preserveFolders: false, rootFolder: 'PikPak', ...extraOptions }
  };
}

test('background resume: a completed file is skipped on the next run and a new file is still queued', async () => {
  const harness = await driveHarnessWithFiles(['f1', 'f2']);

  const first = await harness.sendMessage(startRequest(['f1']));
  assert.equal(first.ok, true);
  assert.equal(first.queued, 1);
  await waitFor(() => harness.downloadCalls.length === 1);

  const firstId = harness.downloadCalls[0].id;
  harness.downloadStates.set(firstId, {
    id: firstId,
    state: 'complete',
    bytesReceived: 10,
    totalBytes: 10,
    filename: 'PikPak/f1.bin'
  });
  harness.emitDownloadChange({ id: firstId, state: { current: 'complete' } });
  await wait(60);

  await harness.sendMessage({ type: 'PPD_CLEAR_FINISHED' });

  const second = await harness.sendMessage(startRequest(['f1', 'f2']));
  assert.equal(second.ok, true);
  assert.equal(second.queued, 1);
  assert.equal(second.skippedCompleted, 1);

  await waitFor(() => harness.downloadCalls.length === 2);
  const f2Call = harness.downloadCalls.find((call) => call.options.filename === 'PikPak/f2.bin');
  assert.ok(f2Call);
  harness.downloadStates.set(f2Call.id, { id: f2Call.id, state: 'complete', bytesReceived: 10, totalBytes: 10, filename: 'PikPak/f2.bin' });
  harness.emitDownloadChange({ id: f2Call.id, state: { current: 'complete' } });
  await wait(60);
  await harness.sendMessage({ type: 'PPD_CLEAR_FINISHED' });

  const third = await harness.sendMessage(startRequest(['f1', 'f2']));
  assert.equal(third.queued, 0);
  assert.equal(third.skippedCompleted, 2);
});

test('background resume: an interrupted browser download is resumed instead of restarted', async () => {
  const harness = await driveHarnessWithFiles(['f1']);
  await chrome.storage.local.set({ autoRetry: '0' });

  const first = await harness.sendMessage(startRequest(['f1']));
  assert.equal(first.ok, true);
  await waitFor(() => harness.downloadCalls.length === 1);
  const downloadId = harness.downloadCalls[0].id;

  harness.downloadStates.set(downloadId, {
    id: downloadId,
    state: 'interrupted',
    error: 'NETWORK_FAILED',
    bytesReceived: 4,
    totalBytes: 10,
    filename: 'PikPak/f1.bin'
  });
  harness.emitDownloadChange({ id: downloadId, state: { current: 'interrupted' }, error: { current: 'NETWORK_FAILED' } });
  await wait(60);
  await harness.sendMessage({ type: 'PPD_CLEAR_FINISHED' });

  const second = await harness.sendMessage(startRequest(['f1']));
  assert.equal(second.ok, true);
  assert.equal(second.resumed, 1);
  await waitFor(() => harness.resumedIds.length === 1);
  assert.equal(harness.resumedIds[0], downloadId);
  assert.equal(harness.downloadCalls.length, 1);
});

test('background resume: resetting the completion record makes the file queue again', async () => {
  const harness = await driveHarnessWithFiles(['f1']);

  const first = await harness.sendMessage(startRequest(['f1']));
  assert.equal(first.ok, true);
  await waitFor(() => harness.downloadCalls.length === 1);
  const downloadId = harness.downloadCalls[0].id;
  harness.downloadStates.set(downloadId, {
    id: downloadId,
    state: 'complete',
    bytesReceived: 10,
    totalBytes: 10,
    filename: 'PikPak/f1.bin'
  });
  harness.emitDownloadChange({ id: downloadId, state: { current: 'complete' } });
  await wait(60);

  const skipped = await harness.sendMessage(startRequest(['f1']));
  assert.equal(skipped.queued, 0);

  const reset = await harness.sendMessage({ type: 'PPD_FORGET_COMPLETED' });
  assert.equal(reset.ok, true);

  // Hide the browser's own completed record as well, simulating a deleted history entry.
  harness.downloadStates.delete(downloadId);
  const requeued = await harness.sendMessage(startRequest(['f1']));
  assert.equal(requeued.ok, true);
  assert.equal(requeued.queued, 1);
  assert.equal(requeued.skippedCompleted, 0);
});


test('background resume motrix: files still active inside Motrix are not duplicated', async () => {
  let addCount = 0;
  const harness = await loadBackgroundHarness({
    fetchImpl: async (url, init) => {
      const parsed = new URL(url);
      if ((parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost') && parsed.pathname === '/jsonrpc') {
        const body = JSON.parse(init.body);
        if (body.method === 'aria2.getGlobalOption') {
          return jsonResponse({ jsonrpc: '2.0', id: body.id, result: { dir: 'C:\\Users\\Test\\Downloads' } });
        }
        if (body.method === 'aria2.tellActive') {
          return jsonResponse({
            jsonrpc: '2.0',
            id: body.id,
            result: [{ gid: 'g-active', status: 'active', files: [{ path: 'C:\\Users\\Test\\Downloads\\PikPak\\f1.bin' }] }]
          });
        }
        if (body.method === 'aria2.tellWaiting' || body.method === 'aria2.tellStopped') {
          return jsonResponse({ jsonrpc: '2.0', id: body.id, result: [] });
        }
        if (body.method === 'aria2.addUri') {
          addCount += 1;
          return jsonResponse({ jsonrpc: '2.0', id: body.id, result: 'g-new' });
        }
      }
      if (parsed.hostname === 'user.mypikpak.com' && parsed.pathname === '/v1/shield/captcha/init') {
        return jsonResponse({ captcha_token: 'cap-token', expires_in: 300 });
      }
      if (parsed.hostname === 'api-drive.mypikpak.com') {
        if (parsed.pathname === '/drive/v1/files') return jsonResponse({ files: [], next_page_token: '' });
        if (parsed.pathname === '/drive/v1/files/f1') {
          return jsonResponse({ id: 'f1', name: 'f1.bin', web_content_link: 'https://dl.example/f1' });
        }
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }
  });

  const response = await harness.sendMessage(startRequest(['f1'], {
    downloader: 'motrix',
    motrix: { port: '16800', secret: '', dir: '' }
  }));
  assert.equal(response.ok, true);
  assert.equal(response.queued, 0);
  assert.equal(response.skippedActive, 1);
  assert.equal(addCount, 0);
});


test('background resume motrix: a task already completed inside Motrix is skipped without being re-added', async () => {
  let addCount = 0;
  const harness = await loadBackgroundHarness({
    fetchImpl: async (url, init) => {
      const parsed = new URL(url);
      if ((parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost') && parsed.pathname === '/jsonrpc') {
        const body = JSON.parse(init.body);
        if (body.method === 'aria2.getGlobalOption') {
          return jsonResponse({ jsonrpc: '2.0', id: body.id, result: { dir: 'C:\\Users\\Test\\Downloads' } });
        }
        if (body.method === 'aria2.tellActive' || body.method === 'aria2.tellWaiting') {
          return jsonResponse({ jsonrpc: '2.0', id: body.id, result: [] });
        }
        if (body.method === 'aria2.tellStopped') {
          return jsonResponse({
            jsonrpc: '2.0',
            id: body.id,
            result: [{ gid: 'g-done', status: 'complete', files: [{ path: 'C:\\Users\\Test\\Downloads\\PikPak\\f7.bin' }] }]
          });
        }
        if (body.method === 'aria2.addUri') {
          addCount += 1;
          return jsonResponse({ jsonrpc: '2.0', id: body.id, result: 'g-new' });
        }
      }
      if (parsed.hostname === 'user.mypikpak.com' && parsed.pathname === '/v1/shield/captcha/init') {
        return jsonResponse({ captcha_token: 'cap-token', expires_in: 300 });
      }
      if (parsed.hostname === 'api-drive.mypikpak.com') {
        if (parsed.pathname === '/drive/v1/files') return jsonResponse({ files: [], next_page_token: '' });
        if (parsed.pathname === '/drive/v1/files/f7') {
          return jsonResponse({ id: 'f7', name: 'f7.bin', web_content_link: 'https://dl.example/f7' });
        }
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }
  });

  const response = await harness.sendMessage(startRequest(['f7'], {
    downloader: 'motrix',
    motrix: { port: '16800', secret: '', dir: '' }
  }));
  assert.equal(response.ok, true);
  assert.equal(response.queued, 0);
  assert.equal(response.skippedCompleted, 1);
  assert.equal(addCount, 0);
});


test('background auto-retry: an interrupted browser download is retried automatically and stops after the limit', async () => {
  const harness = await driveHarnessWithFiles(['f1']);
  await chrome.storage.local.set({ autoRetry: '1' });

  const first = await harness.sendMessage(startRequest(['f1']));
  assert.equal(first.ok, true);
  await waitFor(() => harness.downloadCalls.length === 1);
  const id = harness.downloadCalls[0].id;

  harness.downloadStates.set(id, { id, state: 'interrupted', error: 'NETWORK_FAILED', bytesReceived: 1, totalBytes: 10, filename: 'PikPak/f1.bin' });
  harness.emitDownloadChange({ id, state: { current: 'interrupted' }, error: { current: 'NETWORK_FAILED' } });
  await wait(80);

  const queued = await harness.sendMessage({ type: 'PPD_GET_QUEUE' });
  const pendingItem = queued.summary.items.find((entry) => entry.name === 'f1.bin');
  assert.equal(pendingItem.status, 'pending');
  assert.equal(pendingItem.retryCount, 1);

  await wait(3300);
  const after = await harness.sendMessage({ type: 'PPD_GET_QUEUE' });
  assert.equal(after.summary.counts.error, 0);
  assert.equal(harness.resumedIds[0], id);
  assert.equal(harness.downloadCalls.length, 1);

  harness.downloadStates.set(id, { id, state: 'interrupted', error: 'NETWORK_FAILED', bytesReceived: 2, totalBytes: 10, filename: 'PikPak/f1.bin' });
  harness.emitDownloadChange({ id, state: { current: 'interrupted' }, error: { current: 'NETWORK_FAILED' } });
  await wait(80);

  const exhausted = await harness.sendMessage({ type: 'PPD_GET_QUEUE' });
  assert.equal(exhausted.summary.counts.error, 1);
});

test('background auto-retry: a failed Motrix task is re-added automatically after the backoff', async () => {
  const tasks = new Map();
  let addCount = 0;
  const harness = await loadBackgroundHarness({
    fetchImpl: async (url, init) => {
      const parsed = new URL(url);
      if ((parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost') && parsed.pathname === '/jsonrpc') {
        const body = JSON.parse(init.body);
        if (body.method === 'aria2.getGlobalOption') {
          return jsonResponse({ jsonrpc: '2.0', id: body.id, result: { dir: 'C:\\Users\\Test\\Downloads' } });
        }
        if (body.method === 'aria2.addUri') {
          addCount += 1;
          const gid = `g${addCount}`;
          tasks.set(gid, { gid, status: 'active', totalLength: '10', completedLength: '1', errorMessage: '' });
          return jsonResponse({ jsonrpc: '2.0', id: body.id, result: gid });
        }
        if (body.method === 'aria2.tellStatus') {
          const gid = body.params[1];
          return jsonResponse({ jsonrpc: '2.0', id: body.id, result: tasks.get(gid) });
        }
      }
      if (parsed.hostname === 'user.mypikpak.com' && parsed.pathname === '/v1/shield/captcha/init') {
        return jsonResponse({ captcha_token: 'cap-token', expires_in: 300 });
      }
      if (parsed.hostname === 'api-drive.mypikpak.com') {
        if (parsed.pathname === '/drive/v1/files') return jsonResponse({ files: [], next_page_token: '' });
        if (parsed.pathname === '/drive/v1/files/f1') {
          return jsonResponse({ id: 'f1', name: 'f1.bin', web_content_link: 'https://dl.example/f1' });
        }
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }
  });
  await chrome.storage.local.set({ autoRetry: '1' });

  const start = await harness.sendMessage(startRequest(['f1'], {
    downloader: 'motrix',
    motrix: { port: '16800', secret: 'tok', dir: '' }
  }));
  assert.equal(start.ok, true);
  await waitFor(() => addCount === 1);
  await wait(60);

  tasks.set('g1', { gid: 'g1', status: 'error', totalLength: '10', completedLength: '1', errorMessage: 'timeout' });
  const mid = await harness.sendMessage({ type: 'PPD_GET_QUEUE' });
  const pendingItem = mid.summary.items.find((entry) => entry.name === 'f1.bin');
  assert.equal(pendingItem.status, 'pending');
  assert.equal(pendingItem.retryCount, 1);

  await wait(3300);
  const after = await harness.sendMessage({ type: 'PPD_GET_QUEUE' });
  assert.equal(addCount, 2);
  assert.equal(after.summary.counts.downloading, 1);
  assert.equal(after.summary.counts.error, 0);
});


test('background message listener: always settles once and tolerates a closed response channel', async () => {
  const harness = await loadBackgroundHarness({
    fetchImpl: async () => { throw new Error('unexpected fetch'); }
  });
  const listener = harness.messageListeners[0];

  const invalid = await new Promise((resolve) => {
    const keepOpen = listener({ type: 'PPD_CANCEL_ITEM', uid: '' }, { tab: { id: 7 } }, resolve);
    assert.equal(keepOpen, true);
  });
  assert.equal(invalid.ok, false);
  assert.equal(invalid.error.code, 'INVALID_ARGUMENT');

  // 分頁在等待回應期間關閉／導覽：sendResponse 會丟出「port 已關閉」。
  // 監聽器必須吞掉這個錯誤、只回應一次，也不能產生未處理的 rejection。
  const unhandled = [];
  const onUnhandled = (reason) => { unhandled.push(reason); };
  process.on('unhandledRejection', onUnhandled);
  try {
    const calls = [];
    await new Promise((resolve) => {
      const keepOpen = listener({ type: 'PPD_GET_QUEUE' }, { tab: { id: 7 } }, () => {
        calls.push(1);
        throw new Error('Attempting to use a disconnected port object');
      });
      assert.equal(keepOpen, true);
      setTimeout(resolve, 100);
    });
    assert.equal(calls.length, 1);
    assert.equal(unhandled.length, 0);
  } finally {
    process.off('unhandledRejection', onUnhandled);
  }
});

test('background manual retry: an interrupted browser download is resumed instead of restarted', async () => {
  const harness = await driveHarnessWithFiles(['f1']);
  await chrome.storage.local.set({ autoRetry: '0' });

  const first = await harness.sendMessage(startRequest(['f1']));
  assert.equal(first.ok, true);
  await waitFor(() => harness.downloadCalls.length === 1);
  const id = harness.downloadCalls[0].id;

  harness.downloadStates.set(id, { id, state: 'interrupted', error: 'NETWORK_FAILED', bytesReceived: 1, totalBytes: 10, filename: 'PikPak/f1.bin' });
  harness.emitDownloadChange({ id, state: { current: 'interrupted' }, error: { current: 'NETWORK_FAILED' } });
  await wait(60);

  const failed = await harness.sendMessage({ type: 'PPD_GET_QUEUE' });
  assert.equal(failed.summary.counts.error, 1);

  const retry = await harness.sendMessage({ type: 'PPD_RETRY_FAILED' });
  assert.equal(retry.ok, true);
  assert.equal(retry.retried, 1);

  await waitFor(() => harness.resumedIds.length === 1);
  assert.equal(harness.resumedIds[0], id);
  assert.equal(harness.downloadCalls.length, 1);

  const after = await harness.sendMessage({ type: 'PPD_GET_QUEUE' });
  assert.equal(after.summary.counts.downloading, 1);
  assert.equal(after.summary.counts.error, 0);
});

test('background manual retry: items waiting for auto-retry are retried immediately', async () => {
  const harness = await driveHarnessWithFiles(['f1']);
  await chrome.storage.local.set({ autoRetry: '2' });

  const first = await harness.sendMessage(startRequest(['f1']));
  assert.equal(first.ok, true);
  await waitFor(() => harness.downloadCalls.length === 1);
  const id = harness.downloadCalls[0].id;

  harness.downloadStates.set(id, { id, state: 'interrupted', error: 'NETWORK_FAILED', bytesReceived: 1, totalBytes: 10, filename: 'PikPak/f1.bin' });
  harness.emitDownloadChange({ id, state: { current: 'interrupted' }, error: { current: 'NETWORK_FAILED' } });
  await wait(60);

  const waiting = await harness.sendMessage({ type: 'PPD_GET_QUEUE' });
  assert.equal(waiting.summary.counts.pending, 1);
  assert.equal(waiting.summary.counts.error, 0);
  assert.equal(waiting.summary.retryWaiting, 1);

  const retry = await harness.sendMessage({ type: 'PPD_RETRY_FAILED' });
  assert.equal(retry.ok, true);
  assert.equal(retry.retried, 1);

  await waitFor(() => harness.resumedIds.length === 1);
  assert.equal(harness.resumedIds[0], id);
  const after = await harness.sendMessage({ type: 'PPD_GET_QUEUE' });
  assert.equal(after.summary.counts.downloading, 1);
  assert.equal(after.summary.retryWaiting, 0);
});

test('background manual retry: Motrix items are retried with the latest panel settings', async () => {
  let addCount = 0;
  const rpcCalls = [];
  const tasks = new Map();
  const harness = await loadBackgroundHarness({
    fetchImpl: async (url, init) => {
      const parsed = new URL(url);
      if ((parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost') && parsed.pathname === '/jsonrpc') {
        const body = JSON.parse(init.body);
        rpcCalls.push({ port: Number(parsed.port), body });
        if (parsed.port !== '16801') throw new Error('connect ECONNREFUSED');
        if (body.method === 'aria2.getGlobalOption') {
          return jsonResponse({ jsonrpc: '2.0', id: body.id, result: { dir: 'D:\\Downloads', 'max-concurrent-downloads': '3' } });
        }
        if (body.method === 'aria2.addUri') {
          addCount += 1;
          const gid = `g${addCount}`;
          tasks.set(gid, { gid, status: 'active', totalLength: '10', completedLength: '1', errorMessage: '' });
          return jsonResponse({ jsonrpc: '2.0', id: body.id, result: gid });
        }
        if (body.method === 'aria2.tellStatus') {
          return jsonResponse({ jsonrpc: '2.0', id: body.id, result: tasks.get(body.params[1]) });
        }
        return jsonResponse({ jsonrpc: '2.0', id: body.id, result: [] });
      }
      if (parsed.hostname === 'user.mypikpak.com' && parsed.pathname === '/v1/shield/captcha/init') {
        return jsonResponse({ captcha_token: 'cap-token', expires_in: 300 });
      }
      if (parsed.hostname === 'api-drive.mypikpak.com') {
        if (parsed.pathname === '/drive/v1/files') return jsonResponse({ files: [], next_page_token: '' });
        if (parsed.pathname === '/drive/v1/files/f1') {
          return jsonResponse({ id: 'f1', name: 'f1.bin', web_content_link: 'https://dl.example/f1' });
        }
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }
  });

  const start = await harness.sendMessage(startRequest(['f1'], {
    downloader: 'motrix',
    motrix: { port: '16800', secret: 'old-secret', dir: '' }
  }));
  assert.equal(start.ok, true);

  let failed = null;
  const failDeadline = Date.now() + 5000;
  while (Date.now() < failDeadline) {
    const summary = await harness.sendMessage({ type: 'PPD_GET_QUEUE' });
    if (summary.summary.counts.error === 1) { failed = summary; break; }
    await wait(50);
  }
  assert.ok(failed, 'the item should fail while Motrix is unreachable on the old port');
  assert.equal(failed.summary.items[0].errorCode, 'MOTRIX_UNREACHABLE');

  // 使用者在面板把 RPC 埠改成 16801、密鑰改成 new-secret，Motrix 也在新埠上線。
  await chrome.storage.local.set({ motrixPort: '16801', motrixSecret: 'new-secret', motrixDir: '', motrixConnections: '' });

  const retry = await harness.sendMessage({ type: 'PPD_RETRY_FAILED' });
  assert.equal(retry.ok, true);
  assert.equal(retry.retried, 1);

  let after = null;
  const retryDeadline = Date.now() + 5000;
  while (Date.now() < retryDeadline) {
    const summary = await harness.sendMessage({ type: 'PPD_GET_QUEUE' });
    if (summary.summary.counts.downloading === 1) { after = summary; break; }
    await wait(50);
  }
  assert.ok(after, 'the retried item should be downloading via the new Motrix settings');
  assert.equal(addCount, 1);
  const addCall = rpcCalls.find((call) => call.body.method === 'aria2.addUri');
  assert.ok(addCall);
  assert.equal(addCall.port, 16801);
  assert.equal(addCall.body.params[0], 'token:new-secret');
});
