import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

function loadContentRuntimeHelpers() {
  const source = fs.readFileSync(new URL('../content/content.js', import.meta.url), 'utf8');
  const start = source.indexOf('  const RUNTIME_CHANNEL_CLOSED_PATTERN');
  const end = source.indexOf('  function buildTemplate()');
  assert.ok(start !== -1 && end > start, 'content.js runtime helper block not found');
  const block = source.slice(start, end);
  const factory = new Function('chrome', `${block}\nreturn { sendRuntimeMessage, requestBackground, classifyRuntimeError, describeRuntimeError };`);
  return (chrome) => factory(chrome);
}

const CHANNEL_CLOSED_MESSAGE = 'A listener indicated an asynchronous response by returning true, but the message channel closed before a response was received';

test('content runtime helper: classifies channel-closed and context-invalidated errors', () => {
  const build = loadContentRuntimeHelpers();
  const { classifyRuntimeError } = build({ runtime: { id: 'ext' } });
  assert.equal(classifyRuntimeError(CHANNEL_CLOSED_MESSAGE).code, 'CHANNEL_CLOSED');
  assert.equal(classifyRuntimeError('The message port closed before a response was received.').code, 'CHANNEL_CLOSED');
  assert.equal(classifyRuntimeError('Could not establish connection. Receiving end does not exist.').code, 'CHANNEL_CLOSED');
  assert.equal(classifyRuntimeError('Extension context invalidated.').code, 'CONTEXT_INVALIDATED');
  assert.equal(classifyRuntimeError('boom').code, 'RUNTIME_ERROR');
});

test('content runtime helper: requestBackground retries a closed channel once and resolves with the response', async () => {
  const build = loadContentRuntimeHelpers();
  let attempts = 0;
  const chrome = {
    runtime: {
      id: 'ext-id',
      lastError: null,
      sendMessage(message, callback) {
        attempts += 1;
        if (attempts === 1) {
          chrome.runtime.lastError = { message: CHANNEL_CLOSED_MESSAGE };
          callback(undefined);
          chrome.runtime.lastError = null;
          return;
        }
        chrome.runtime.lastError = null;
        callback({ ok: true, retried: 2 });
      }
    }
  };
  const { requestBackground } = build(chrome);
  const response = await requestBackground({ type: 'PPD_RETRY_FAILED' }, { retries: 1, retryDelayMs: 1 });
  assert.equal(attempts, 2);
  assert.deepEqual(response, { ok: true, retried: 2 });
});

test('content runtime helper: requestBackground resolves with a friendly error when the channel stays closed', async () => {
  const build = loadContentRuntimeHelpers();
  let attempts = 0;
  const chrome = {
    runtime: {
      id: 'ext-id',
      lastError: null,
      sendMessage(message, callback) {
        attempts += 1;
        chrome.runtime.lastError = { message: CHANNEL_CLOSED_MESSAGE };
        callback(undefined);
        chrome.runtime.lastError = null;
      }
    }
  };
  const { requestBackground } = build(chrome);
  const response = await requestBackground({ type: 'PPD_CANCEL_ALL' }, { retries: 1, retryDelayMs: 1 });
  assert.equal(attempts, 2);
  assert.equal(response.ok, false);
  assert.equal(response.error.code, 'CHANNEL_CLOSED');
  assert.match(response.error.message, /背景服務連線中斷/);
});

test('content runtime helper: an invalidated extension context is reported without calling sendMessage', async () => {
  const build = loadContentRuntimeHelpers();
  let called = 0;
  const chrome = { runtime: { id: undefined, sendMessage() { called += 1; } } };
  const { requestBackground } = build(chrome);
  const response = await requestBackground({ type: 'PPD_GET_QUEUE' });
  assert.equal(called, 0);
  assert.equal(response.ok, false);
  assert.equal(response.error.code, 'CONTEXT_INVALIDATED');
  assert.match(response.error.message, /重新整理此頁面/);
});

test('content runtime helper: a synchronous sendMessage throw becomes a classified rejection', async () => {
  const build = loadContentRuntimeHelpers();
  const chrome = {
    runtime: {
      id: 'ext-id',
      lastError: null,
      sendMessage() { throw new Error('Extension context invalidated.'); }
    }
  };
  const { sendRuntimeMessage } = build(chrome);
  await assert.rejects(sendRuntimeMessage({ type: 'PPD_GET_QUEUE' }), (error) => {
    assert.equal(error.code, 'CONTEXT_INVALIDATED');
    return true;
  });
});
