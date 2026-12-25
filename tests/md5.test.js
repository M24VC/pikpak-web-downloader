import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { md5 } from '../lib/md5.js';

function nodeMd5(value) {
  return createHash('md5').update(value, 'utf8').digest('hex');
}

test('md5 matches known RFC vectors', () => {
  assert.equal(md5(''), 'd41d8cd98f00b204e9800998ecf8427e');
  assert.equal(md5('a'), '0cc175b9c0f1b6a831c399e269772661');
  assert.equal(md5('abc'), '900150983cd24fb0d6963f7d28e17f72');
  assert.equal(md5('message digest'), 'f96b697d7cb7938d525a2f31aaf161d0');
});

test('md5 handles UTF-8 input and multiple blocks', () => {
  const samples = [
    '中文測試',
    'PikPak 網頁下載器',
    'x'.repeat(55),
    'x'.repeat(56),
    'x'.repeat(64),
    'x'.repeat(1000),
    'emoji 🚀 download 檔案.mp4'
  ];
  for (const sample of samples) {
    assert.equal(md5(sample), nodeMd5(sample), `md5 mismatch for length ${sample.length}`);
  }
});
