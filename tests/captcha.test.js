import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { WEB_CLIENT, buildCaptchaSign, initCaptchaToken } from '../lib/captcha.js';

function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(body)
  };
}

function referenceSign(deviceId, timestamp) {
  let sign = `${WEB_CLIENT.clientId}${WEB_CLIENT.clientVersion}${WEB_CLIENT.packageName}${deviceId}${timestamp}`;
  for (const salt of WEB_CLIENT.salts) {
    sign = createHash('md5').update(sign + salt, 'utf8').digest('hex');
  }
  return `1.${sign}`;
}

test('web client constants match the current PikPak web client', () => {
  assert.equal(WEB_CLIENT.clientId, 'YUMx5nI8ZU8Ap8pm');
  assert.equal(WEB_CLIENT.clientVersion, '2.0.0');
  assert.equal(WEB_CLIENT.packageName, 'mypikpak.com');
  assert.equal(WEB_CLIENT.salts.length, 15);
});

test('captcha sign follows the chained MD5 algorithm', () => {
  const deviceId = '0123456789abcdef0123456789abcdef';
  const timestamp = '1798200000000';
  assert.equal(buildCaptchaSign(deviceId, timestamp), referenceSign(deviceId, timestamp));
  assert.match(buildCaptchaSign(deviceId, timestamp), /^1\.[0-9a-f]{32}$/);
});

test('initCaptchaToken sends the expected request and returns expiry', async () => {
  const now = 1_700_000_000_000;
  const deviceId = 'a'.repeat(32);
  let captured;
  const result = await initCaptchaToken({
    action: 'GET:/drive/v1/files',
    auth: {
      deviceId,
      userId: 'user-1',
      accessToken: 'access-token',
      tokenType: 'Bearer',
      accessTokenExpiresAt: now + 3_600_000
    },
    existingToken: 'old-token',
    now: () => now,
    fetchImpl: async (url, init) => {
      captured = { url, init, body: JSON.parse(init.body) };
      return jsonResponse({ captcha_token: 'new-token', expires_in: 300 });
    }
  });

  assert.equal(captured.url, 'https://user.mypikpak.com/v1/shield/captcha/init');
  assert.equal(captured.init.method, 'POST');
  assert.equal(captured.init.headers.authorization, 'Bearer access-token');
  assert.equal(captured.init.headers['x-device-id'], deviceId);
  assert.equal(captured.init.headers['x-client-id'], WEB_CLIENT.clientId);
  assert.equal(captured.body.action, 'GET:/drive/v1/files');
  assert.equal(captured.body.device_id, deviceId);
  assert.equal(captured.body.captcha_token, 'old-token');
  assert.equal(captured.body.meta.user_id, 'user-1');
  assert.equal(captured.body.meta.timestamp, String(now));
  assert.equal(captured.body.meta.captcha_sign, referenceSign(deviceId, String(now)));
  assert.equal(result.token, 'new-token');
  assert.equal(result.expiresAt, now + 300_000);
});

test('initCaptchaToken surfaces a browser challenge as CAPTCHA_CHALLENGE', async () => {
  await assert.rejects(
    () => initCaptchaToken({
      action: 'GET:/drive/v1/files',
      auth: { deviceId: 'b'.repeat(32), userId: '', accessToken: '' },
      fetchImpl: async () => jsonResponse({ url: 'https://verify.example/challenge' })
    }),
    (error) => error.code === 'CAPTCHA_CHALLENGE'
  );
});

test('initCaptchaToken maps API errors', async () => {
  await assert.rejects(
    () => initCaptchaToken({
      action: 'GET:/drive/v1/files',
      auth: { deviceId: 'c'.repeat(32), userId: '', accessToken: '' },
      fetchImpl: async () => jsonResponse({ error: 'invalid_argument', error_code: 3, error_description: 'bad sign' }, 400)
    }),
    (error) => error.code === 'INVALID_ARGUMENT'
  );
});


test('initCaptchaToken retries a transient network failure', async () => {
  let attempts = 0;
  const result = await initCaptchaToken({
    action: 'GET:/drive/v1/files',
    auth: { deviceId: 'd'.repeat(32), userId: '', accessToken: '' },
    fetchImpl: async () => {
      attempts += 1;
      if (attempts === 1) throw new TypeError('Failed to fetch');
      return jsonResponse({ captcha_token: 'retry-token', expires_in: 120 });
    }
  });
  assert.equal(attempts, 2);
  assert.equal(result.token, 'retry-token');
});