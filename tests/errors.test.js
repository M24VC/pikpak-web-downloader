import test from 'node:test';
import assert from 'node:assert/strict';
import { mapApiError, mapShareStatus, toPublicError } from '../lib/errors.js';

test('mapApiError maps captcha, auth, rate limit, quota and not-found responses', () => {
  const captcha = mapApiError(400, { error: 'captcha_required', error_code: 9 }, 'GET:/drive/v1/files');
  assert.equal(captcha.code, 'CAPTCHA_REQUIRED');
  assert.equal(captcha.pauseQueue, true);

  const auth = mapApiError(401, { error: 'unauthenticated', error_code: 16 }, 'GET:/drive/v1/files');
  assert.equal(auth.code, 'TOKEN_EXPIRED');
  assert.equal(auth.pauseQueue, true);

  const rate = mapApiError(429, { error: 'too_many_requests' }, 'GET:/drive/v1/files');
  assert.equal(rate.code, 'RATE_LIMITED');
  assert.equal(rate.pauseQueue, true);

  const quota = mapApiError(403, { error: 'daily_download_size_exceeded', error_description: 'quota exceeded' }, 'GET:/drive/v1/files/f1');
  assert.equal(quota.code, 'QUOTA_EXCEEDED');

  const notFound = mapApiError(404, { error: 'file_not_found' }, 'GET:/drive/v1/files/f1');
  assert.equal(notFound.code, 'FILE_NOT_FOUND');
});

test('mapShareStatus maps pass code states', () => {
  assert.equal(mapShareStatus('PASS_CODE_EMPTY').code, 'PASS_CODE_REQUIRED');
  assert.equal(mapShareStatus('PASS_CODE_EMPTY').needsPassCode, true);
  assert.equal(mapShareStatus('PASS_CODE_ERROR').code, 'PASS_CODE_WRONG');
  assert.equal(mapShareStatus('PASS_CODE_ERROR').needsPassCode, true);
  assert.equal(mapShareStatus('NOT_FOUND').code, 'SHARE_NOT_FOUND');
  assert.equal(mapShareStatus('EXPIRED').code, 'SHARE_EXPIRED');
});

test('toPublicError returns a structured-clone-friendly object', () => {
  const error = mapApiError(429, { error: 'rate_limited' }, 'GET:/drive/v1/files');
  assert.deepEqual(toPublicError(error), {
    code: 'RATE_LIMITED',
    message: '請求太頻繁，請稍後再試。',
    pauseQueue: true,
    needsPassCode: false
  });
});
