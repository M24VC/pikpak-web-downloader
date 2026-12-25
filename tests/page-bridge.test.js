import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bridgeSource = fs.readFileSync(path.join(root, 'content', 'page-bridge.js'), 'utf8');

function loadBridge({ href, router = null, nuxt = null }) {
  const url = new URL(href);
  const location = {
    href: url.href,
    origin: url.origin,
    pathname: url.pathname,
    search: url.search,
    hash: url.hash
  };
  const windowObject = {
    location,
    addEventListener() {},
    removeEventListener() {},
    postMessage() {},
    useNuxtApp: nuxt ? () => nuxt : undefined
  };
  const app = router ? { __vue_app__: { config: { globalProperties: { $router: { currentRoute: { value: router } } } } } } : null;
  const documentObject = {
    querySelector(selector) {
      return selector === '#app' ? app : null;
    }
  };
  const sandbox = {
    window: windowObject,
    document: documentObject,
    location,
    URL,
    console,
    setTimeout,
    clearTimeout,
    Date,
    Math
  };
  vm.createContext(sandbox);
  vm.runInContext(bridgeSource, sandbox, { filename: 'page-bridge.js' });
  return windowObject.__PPD_BRIDGE__.getContext();
}

test('page-bridge detects drive root, folder, legacy files path and recent', () => {
  const rootContext = loadBridge({ href: 'https://mypikpak.com/drive/all' });
  assert.equal(rootContext.pageType, 'drive');
  assert.equal(rootContext.mode, 'drive-all');
  assert.equal(rootContext.parentId, null);

  const folderContext = loadBridge({ href: 'https://mypikpak.com/drive/all/folder-123' });
  assert.equal(folderContext.mode, 'drive-all');
  assert.equal(folderContext.parentId, 'folder-123');

  const legacyContext = loadBridge({ href: 'https://mypikpak.com/drive/all/files' });
  assert.equal(legacyContext.mode, 'drive-all');
  assert.equal(legacyContext.parentId, null);

  const recentContext = loadBridge({ href: 'https://mypikpak.com/drive/recent' });
  assert.equal(recentContext.mode, 'drive-recent');

  const unsupported = loadBridge({ href: 'https://mypikpak.com/drive/star' });
  assert.equal(unsupported.mode, 'unsupported');
});

test('page-bridge reads share store data from Nuxt Pinia', () => {
  const nuxt = {
    $router: { currentRoute: { value: { name: 'share', params: { share_id: 'share-123' }, path: '/s/share-123' } } },
    $pinia: {
      state: {
        value: {
          share: {
            data: { share_status: 'OK', pass_code_token: 'pass-token', title: 'My Share' },
            curDirFiles: [{ id: 'f1', parent_id: 'folder-a' }],
            dirs: [],
            detail: {}
          }
        }
      }
    }
  };
  const context = loadBridge({ href: 'https://mypikpak.com/s/share-123', nuxt });
  assert.equal(context.pageType, 'share');
  assert.equal(context.mode, 'share');
  assert.equal(context.shareId, 'share-123');
  assert.equal(context.parentId, 'folder-a');
  assert.equal(context.passCodeToken, 'pass-token');
  assert.equal(context.title, 'My Share');
});

test('page-bridge falls back to detail cache for an empty share folder', () => {
  const nuxt = {
    $router: { currentRoute: { value: { name: 'share', params: { share_id: 'share-456' }, path: '/s/share-456' } } },
    $pinia: {
      state: {
        value: {
          share: {
            data: { share_status: 'OK', pass_code_token: '', title: 'Empty Folder Share' },
            curDirFiles: [],
            dirs: [],
            detail: {
              'folder-one': { files: [] },
              'folder-two': { files: [] }
            }
          }
        }
      }
    }
  };
  const context = loadBridge({ href: 'https://mypikpak.com/s/share-456', nuxt });
  assert.equal(context.pageType, 'share');
  assert.equal(context.parentId, 'folder-two');
});
