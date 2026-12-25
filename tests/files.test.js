import test from 'node:test';
import assert from 'node:assert/strict';
import { buildDownloadPath, normalizeEntry, normalizeRootFolder, sanitizeSegment, summarizeItems } from '../lib/files.js';

test('sanitizeSegment removes characters invalid on Windows and Chrome downloads', () => {
  assert.equal(sanitizeSegment('a<b>:c?d*e|f"g'), 'a_b__c_d_e_f_g');
  assert.equal(sanitizeSegment('  name...  '), 'name');
  assert.equal(sanitizeSegment('CON'), '_CON');
  assert.equal(sanitizeSegment('nul.txt'), '_nul.txt');
  assert.equal(sanitizeSegment('..'), '未命名');
  assert.equal(sanitizeSegment('', 'fallback'), 'fallback');
});

test('sanitizeSegment preserves extensions when shortening long names', () => {
  const longName = `${'a'.repeat(200)}.mp4`;
  const safe = sanitizeSegment(longName);
  assert.ok(safe.length <= 110);
  assert.ok(safe.endsWith('.mp4'));
});

test('buildDownloadPath keeps folder hierarchy and respects total length', () => {
  assert.equal(buildDownloadPath('PikPak', ['Movies', 'film.mp4']), 'PikPak/Movies/film.mp4');
  const longPath = buildDownloadPath('PikPak', [
    'Very Long Folder Name '.repeat(6),
    'Another Long Folder '.repeat(6),
    'final-video-file-name.mp4'
  ]);
  assert.ok(longPath.length <= 230);
  assert.ok(longPath.startsWith('PikPak/'));
  assert.ok(longPath.endsWith('.mp4'));
});

test('normalizeRootFolder allows nested custom folders and strips unsafe segments', () => {
  assert.equal(normalizeRootFolder(''), 'PikPak');
  assert.equal(normalizeRootFolder('  我的下載 / PikPak  '), '我的下載/PikPak');
  assert.equal(normalizeRootFolder('../../etc/passwd'), 'etc/passwd');
  assert.equal(normalizeRootFolder('a\\b\\c'), 'a/b/c');
  assert.equal(normalizeRootFolder('a/b/c/d/e/f'), 'a/b/c/d');
  assert.equal(normalizeRootFolder('bad<name>'), 'bad_name_');
  assert.equal(normalizeRootFolder('C:/Users/me'), 'C_/Users/me');
  assert.equal(normalizeRootFolder('///'), 'PikPak');
});

test('buildDownloadPath accepts a multi-level custom root folder', () => {
  assert.equal(buildDownloadPath('我的下載/影片', ['Movies', 'film.mp4']), '我的下載/影片/Movies/film.mp4');
  assert.equal(buildDownloadPath('我的下載/影片', []), '我的下載/影片');
  const longRoot = buildDownloadPath(`${'長'.repeat(80)}/${'寬'.repeat(80)}`, [`${'長'.repeat(110)}.mp4`]);
  assert.ok(longRoot.length <= 200);
  assert.ok(longRoot.endsWith('.mp4'));
  const tight = buildDownloadPath('a'.repeat(120), [`${'b'.repeat(100)}.mp4`]);
  assert.ok(tight.length <= 200);
  assert.ok(tight.endsWith('.mp4'));
});

test('normalizeEntry and summarizeItems normalize folder and file metadata', () => {
  const folder = normalizeEntry({ id: 'd1', name: 'Movies', kind: 'drive#folder', parent_id: 'root' });
  const file = normalizeEntry({ id: 'f1', name: 'movie.mp4', kind: 'drive#file', size: '4096', parent_id: 'd1' });
  assert.deepEqual(folder, {
    id: 'd1', kind: 'folder', name: 'Movies', size: 0, parentId: 'root', mimeType: '', modifiedTime: '', hash: ''
  });
  assert.equal(file.kind, 'file');
  assert.equal(file.size, 4096);
  assert.deepEqual(summarizeItems([folder, file]), {
    totalFiles: 1, totalFolders: 1, totalBytes: 4096, totalItems: 2
  });
});
