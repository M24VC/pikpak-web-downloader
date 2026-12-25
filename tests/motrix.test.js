import test from 'node:test';
import assert from 'node:assert/strict';
import {
  joinMotrixDir,
  motrixAddUri,
  motrixCall,
  motrixListTasks,
  motrixRpcUrl,
  motrixTellStatus,
  motrixTestConnection,
  normalizeMotrixConfig,
  splitRelativePath,
  withMotrixSecret
} from '../lib/motrix.js';

function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body
  };
}

test('normalizeMotrixConfig falls back to the default port and trims fields', () => {
  assert.deepEqual(normalizeMotrixConfig(), { port: 16800, secret: '', dir: '', connections: 0 });
  assert.deepEqual(
    normalizeMotrixConfig({ port: '17000', secret: 'abc', dir: '  D:\\dl  ' }),
    { port: 17000, secret: 'abc', dir: 'D:\\dl', connections: 0 }
  );
  assert.deepEqual(normalizeMotrixConfig({ port: 'bad', secret: null, dir: null }), { port: 16800, secret: '', dir: '', connections: 0 });
  assert.deepEqual(normalizeMotrixConfig({ port: 70000 }), { port: 16800, secret: '', dir: '', connections: 0 });
  assert.equal(normalizeMotrixConfig({ connections: '16' }).connections, 16);
  assert.equal(normalizeMotrixConfig({ connections: 64 }).connections, 64);
  assert.equal(normalizeMotrixConfig({ connections: '999' }).connections, 0);
  assert.equal(normalizeMotrixConfig({ connections: '0' }).connections, 0);
  assert.equal(normalizeMotrixConfig({ connections: '' }).connections, 0);
  assert.equal(motrixRpcUrl(16801), 'http://127.0.0.1:16801/jsonrpc');
});

test('withMotrixSecret adds a token only when a secret is configured', () => {
  assert.deepEqual(withMotrixSecret('', ['g1']), ['g1']);
  assert.deepEqual(withMotrixSecret('s3cret', ['g1']), ['token:s3cret', 'g1']);
});

test('splitRelativePath and joinMotrixDir build Windows and POSIX paths', () => {
  assert.deepEqual(splitRelativePath('PikPak/Movies/Sub/a b.mp4'), { dir: 'PikPak/Movies/Sub', fileName: 'a b.mp4' });
  assert.deepEqual(splitRelativePath('flat.bin'), { dir: '', fileName: 'flat.bin' });
  assert.equal(joinMotrixDir('C:\\Users\\A\\Downloads', 'PikPak/Movies'), 'C:\\Users\\A\\Downloads\\PikPak\\Movies');
  assert.equal(joinMotrixDir('C:\\Users\\A\\Downloads\\', ''), 'C:\\Users\\A\\Downloads');
  assert.equal(joinMotrixDir('/home/a/downloads', 'PikPak/Movies'), '/home/a/downloads/PikPak/Movies');
});

test('motrixCall posts a JSON-RPC request and returns the result', async () => {
  const calls = [];
  const result = await motrixCall('aria2.addUri', [['https://dl.example/a'], { out: 'a.bin' }], {
    port: 16800,
    secret: 'abc',
    fetchImpl: async (url, init) => {
      calls.push({ url, init, body: JSON.parse(init.body) });
      return jsonResponse({ jsonrpc: '2.0', id: 'x', result: 'gid-1' });
    }
  });
  assert.equal(result, 'gid-1');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'http://127.0.0.1:16800/jsonrpc');
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].body.method, 'aria2.addUri');
  assert.deepEqual(calls[0].body.params, ['token:abc', ['https://dl.example/a'], { out: 'a.bin' }]);
});

test('motrixCall maps connection failures and RPC errors to structured errors', async () => {
  await assert.rejects(
    () => motrixCall('aria2.getVersion', [], { fetchImpl: async () => { throw new Error('connect ECONNREFUSED'); } }),
    (error) => error.code === 'MOTRIX_UNREACHABLE' && error.pauseQueue === true
  );
  await assert.rejects(
    () => motrixCall('aria2.tellStatus', ['missing'], {
      fetchImpl: async () => jsonResponse({ jsonrpc: '2.0', id: 'x', error: { code: 1, message: 'GID#abc is not found' } })
    }),
    (error) => error.code === 'MOTRIX_RPC_ERROR' && /not found/i.test(error.apiError)
  );
});

test('motrixAddUri sends uris with download options and motrixTestConnection reads the default dir', async () => {
  const methods = [];
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body);
    methods.push(body);
    if (body.method === 'aria2.addUri') return jsonResponse({ jsonrpc: '2.0', id: 'x', result: 'gid-2' });
    if (body.method === 'aria2.getVersion') return jsonResponse({ jsonrpc: '2.0', id: 'x', result: { version: '1.37.0', enabledFeatures: [] } });
    if (body.method === 'aria2.getGlobalOption') return jsonResponse({ jsonrpc: '2.0', id: 'x', result: { dir: 'C:\\Users\\A\\Downloads' } });
    throw new Error(`Unexpected method ${body.method}`);
  };

  const gid = await motrixAddUri('https://dl.example/b', { dir: 'C:\\dl', out: 'b.bin' }, { port: 16800, secret: '', fetchImpl });
  assert.equal(gid, 'gid-2');
  assert.deepEqual(methods[0].params, [['https://dl.example/b'], { dir: 'C:\\dl', out: 'b.bin' }]);

  const info = await motrixTestConnection({ port: '16800', secret: '', dir: '', fetchImpl });
  assert.deepEqual(info, { version: '1.37.0', dir: 'C:\\Users\\A\\Downloads' });
});


test('motrixTellStatus retries once on the alternate localhost host after a network failure', async () => {
  const urls = [];
  let attempts = 0;
  const result = await motrixTellStatus('gid-1', ['status'], {
    port: 16800,
    secret: '',
    fetchImpl: async (url) => {
      urls.push(url);
      attempts += 1;
      if (attempts === 1) throw new TypeError('Failed to fetch');
      return jsonResponse({ jsonrpc: '2.0', id: 'x', result: { status: 'active', totalLength: '10', completedLength: '5' } });
    }
  });
  assert.equal(attempts, 2);
  assert.equal(urls[0], 'http://127.0.0.1:16800/jsonrpc');
  assert.equal(urls[1], 'http://localhost:16800/jsonrpc');
  assert.equal(result.status, 'active');
});


test('motrixListTasks merges active, waiting and stopped tasks with their file paths', async () => {
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body);
    if (body.method === 'aria2.tellActive') {
      return jsonResponse({ jsonrpc: '2.0', id: body.id, result: [{ gid: 'a1', status: 'active', files: [{ path: 'D:\\dl\\PikPak\\a.bin' }] }] });
    }
    if (body.method === 'aria2.tellWaiting') {
      return jsonResponse({ jsonrpc: '2.0', id: body.id, result: [{ gid: 'w1', status: 'waiting', files: [{ path: 'D:\\dl\\PikPak\\b.bin' }] }] });
    }
    if (body.method === 'aria2.tellStopped') {
      return jsonResponse({ jsonrpc: '2.0', id: body.id, result: [{ gid: 's1', status: 'complete', files: [{ path: 'D:\\dl\\PikPak\\c.bin' }] }] });
    }
    throw new Error(`Unexpected method ${body.method}`);
  };
  const tasks = await motrixListTasks({ port: 16800, secret: '', fetchImpl });
  assert.deepEqual(tasks, [
    { gid: 'a1', status: 'active', paths: ['D:\\dl\\PikPak\\a.bin'] },
    { gid: 'w1', status: 'waiting', paths: ['D:\\dl\\PikPak\\b.bin'] },
    { gid: 's1', status: 'complete', paths: ['D:\\dl\\PikPak\\c.bin'] }
  ]);
});