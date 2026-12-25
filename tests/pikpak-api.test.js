import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getDriveEntry,
  getShareFileInfo,
  listDriveFolder,
  pickDownloadUrl,
  resetCaptchaCache,
  resolveShare
} from '../lib/pikpak-api.js';

function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(body)
  };
}

function baseAuth(overrides = {}) {
  return {
    accessToken: '',
    tokenType: 'Bearer',
    userId: '',
    deviceId: 'a'.repeat(32),
    captchaToken: '',
    captchaExpiresAt: 0,
    accessTokenExpiresAt: 0,
    ...overrides
  };
}

test('pickDownloadUrl prefers web_content_link and falls back to the original media', () => {
  assert.equal(
    pickDownloadUrl({ web_content_link: 'https://dl.example/direct', medias: [{ link: { url: 'https://dl.example/media' } }] }),
    'https://dl.example/direct'
  );
  assert.equal(
    pickDownloadUrl({
      web_content_link: '',
      medias: [
        { media_name: '720P', link: { url: 'https://dl.example/720' } },
        { media_name: 'Original', is_origin: true, need_more_quota: false, link: { url: 'https://dl.example/original' } }
      ]
    }),
    'https://dl.example/original'
  );
  assert.throws(() => pickDownloadUrl({ web_content_link: '', medias: [] }), (error) => error.code === 'NO_DOWNLOAD_LINK');
  assert.throws(
    () => pickDownloadUrl({ web_content_link: '', medias: [{ need_more_quota: true, link: {} }] }),
    (error) => error.code === 'QUOTA_EXCEEDED'
  );
});

test('resolveShare resolves a pass-code-protected share status and sends captcha header', async () => {
  resetCaptchaCache();
  const calls = [];
  const auth = baseAuth();
  const result = await resolveShare('share-123', '', auth, {
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      if (url.includes('/v1/shield/captcha/init')) {
        return jsonResponse({ captcha_token: 'cap-token-1', expires_in: 300 });
      }
      if (url.includes('/drive/v1/share?')) {
        return jsonResponse({ share_status: 'PASS_CODE_EMPTY', share_status_text: '', files: [], pass_code_token: '' });
      }
      throw new Error(`unexpected URL: ${url}`);
    }
  });

  assert.equal(calls.length, 2);
  assert.equal(result.needsPassCode, true);
  assert.equal(result.status, 'PASS_CODE_EMPTY');
  const shareUrl = new URL(calls[1].url);
  assert.equal(shareUrl.pathname, '/drive/v1/share');
  assert.equal(shareUrl.searchParams.get('share_id'), 'share-123');
  assert.equal(shareUrl.searchParams.get('limit'), '100');
  assert.equal(calls[1].init.headers['x-captcha-token'], 'cap-token-1');
  assert.equal(calls[1].init.headers['x-device-id'], auth.deviceId);
  assert.equal(calls[1].init.headers['x-client-id'], 'YUMx5nI8ZU8Ap8pm');
});

test('listDriveFolder paginates and normalizes folders and files', async () => {
  resetCaptchaCache();
  const listCalls = [];
  const auth = baseAuth({ accessToken: 'access-token', accessTokenExpiresAt: Date.now() + 3_600_000 });
  const items = await listDriveFolder('parent-1', auth, {
    fetchImpl: async (url, init) => {
      if (url.includes('/v1/shield/captcha/init')) {
        return jsonResponse({ captcha_token: 'cap-token-2', expires_in: 300 });
      }
      if (url.includes('/drive/v1/files?')) {
        listCalls.push({ url, init });
        if (listCalls.length === 1) {
          return jsonResponse({
            files: [
              { id: 'f1', name: 'movie.mp4', kind: 'drive#file', size: '1234', parent_id: 'parent-1' },
              { id: 'd1', name: 'Extras', kind: 'drive#folder', parent_id: 'parent-1' }
            ],
            next_page_token: 'page-2'
          });
        }
        return jsonResponse({
          files: [{ id: 'f2', name: 'readme.txt', kind: 'drive#file', size: '10', parent_id: 'parent-1' }],
          next_page_token: ''
        });
      }
      throw new Error(`unexpected URL: ${url}`);
    }
  });

  assert.equal(listCalls.length, 2);
  assert.equal(items.length, 3);
  assert.equal(items[0].name, 'movie.mp4');
  assert.equal(items[0].size, 1234);
  assert.equal(items[1].kind, 'folder');
  assert.equal(items[2].name, 'readme.txt');

  const firstUrl = new URL(listCalls[0].url);
  assert.equal(firstUrl.searchParams.get('parent_id'), 'parent-1');
  assert.equal(firstUrl.searchParams.get('with_audit'), 'true');
  assert.deepEqual(JSON.parse(firstUrl.searchParams.get('filters')), {
    trashed: { eq: false },
    phase: { eq: 'PHASE_TYPE_COMPLETE' }
  });
  assert.equal(listCalls[0].init.headers.authorization, 'Bearer access-token');
  const secondUrl = new URL(listCalls[1].url);
  assert.equal(secondUrl.searchParams.get('page_token'), 'page-2');
});

test('getDriveEntry requests a FETCH usage link', async () => {
  resetCaptchaCache();
  let fileRequest;
  const auth = baseAuth({ accessToken: 'access-token', accessTokenExpiresAt: Date.now() + 3_600_000 });
  const data = await getDriveEntry('file-1', auth, {
    fetchImpl: async (url, init) => {
      if (url.includes('/v1/shield/captcha/init')) {
        return jsonResponse({ captcha_token: 'cap-token-3', expires_in: 300 });
      }
      fileRequest = { url, init };
      return jsonResponse({ id: 'file-1', name: 'movie.mp4', web_content_link: 'https://dl.example/movie' });
    }
  });

  assert.equal(data.web_content_link, 'https://dl.example/movie');
  const url = new URL(fileRequest.url);
  assert.equal(url.pathname, '/drive/v1/files/file-1');
  assert.equal(url.searchParams.get('usage'), 'FETCH');
  assert.ok([...url.searchParams.keys()].some((key) => key.startsWith('unzip_')));
  assert.equal(fileRequest.init.headers.authorization, 'Bearer access-token');
  assert.equal(fileRequest.init.headers['x-captcha-token'], 'cap-token-3');
});

test('getShareFileInfo extracts file_info and passes the pass code token', async () => {
  resetCaptchaCache();
  let infoRequest;
  const data = await getShareFileInfo('share-9', 'file-9', 'pass-token-9', baseAuth(), {
    fetchImpl: async (url, init) => {
      if (url.includes('/v1/shield/captcha/init')) {
        return jsonResponse({ captcha_token: 'cap-token-4', expires_in: 300 });
      }
      infoRequest = { url, init };
      return jsonResponse({ file_info: { id: 'file-9', name: 'shared.mp4', web_content_link: 'https://dl.example/shared' } });
    }
  });

  assert.equal(data.id, 'file-9');
  assert.equal(data.web_content_link, 'https://dl.example/shared');
  const url = new URL(infoRequest.url);
  assert.equal(url.pathname, '/drive/v1/share/file_info');
  assert.equal(url.searchParams.get('share_id'), 'share-9');
  assert.equal(url.searchParams.get('file_id'), 'file-9');
  assert.equal(url.searchParams.get('pass_code_token'), 'pass-token-9');
});



test('listDriveFolder retries transient network failures and recovers', async () => {
  resetCaptchaCache();
  let listAttempts = 0;
  const auth = baseAuth({ accessToken: 'access-token', accessTokenExpiresAt: Date.now() + 3_600_000 });
  const items = await listDriveFolder('parent-1', auth, {
    fetchImpl: async (url) => {
      if (url.includes('/v1/shield/captcha/init')) {
        return jsonResponse({ captcha_token: 'cap-retry-1', expires_in: 300 });
      }
      listAttempts += 1;
      if (listAttempts === 1) throw new TypeError('Failed to fetch');
      return jsonResponse({
        files: [{ id: 'f1', name: 'recovered.mp4', kind: 'drive#file', size: '42', parent_id: 'parent-1' }],
        next_page_token: ''
      });
    }
  });
  assert.equal(listAttempts, 2);
  assert.equal(items.length, 1);
  assert.equal(items[0].name, 'recovered.mp4');
});

test('listDriveFolder gives up with NETWORK after three failed attempts', async () => {
  resetCaptchaCache();
  let listAttempts = 0;
  const auth = baseAuth({ accessToken: 'access-token', accessTokenExpiresAt: Date.now() + 3_600_000 });
  await assert.rejects(
    () => listDriveFolder('parent-1', auth, {
      fetchImpl: async (url) => {
        if (url.includes('/v1/shield/captcha/init')) {
          return jsonResponse({ captcha_token: 'cap-retry-2', expires_in: 300 });
        }
        listAttempts += 1;
        throw new TypeError('Failed to fetch');
      }
    }),
    (error) => error.code === 'NETWORK' && error.pauseQueue === true
  );
  assert.equal(listAttempts, 3);
});