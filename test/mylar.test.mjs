import test from 'node:test';
import assert from 'node:assert/strict';
import { comicvineIssueId, comicvineVolumeId } from '../src/mylar.mjs';

test('maps Thwiparr Comic Vine ids onto Mylar ids', () => {
  assert.equal(comicvineIssueId('CVI1001'), '1001');
  assert.equal(comicvineVolumeId('CVV2127'), '2127');
  assert.equal(comicvineIssueId('OL123W'), '');
});
