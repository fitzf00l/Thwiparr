import test from 'node:test';
import assert from 'node:assert/strict';
import { scoreRelease } from '../src/indexers.mjs';
import { state } from '../src/store.mjs';

state.settings = {
  general: { preferredFormats: ['cbz', 'cbr', 'cb7', 'pdf'], requireAuthor: false, contentLanguage: 'english' },
  qbit: { enabled: true, url: 'http://qbit' },
  sab: { enabled: false },
  nzbget: { enabled: false },
  transmission: { enabled: false },
};

const book = {
  title: 'The Amazing Spider-Man #1',
  series: { title: 'The Amazing Spider-Man', seq: '1' },
  issue: '1',
  writers: ['Stan Lee'],
  artists: ['Steve Ditko'],
  authors: ['Stan Lee'],
  publisher: 'Marvel',
  language: 'english',
};

test('prefers a CBZ release that names the series and issue', () => {
  const good = scoreRelease(book, { title: 'The Amazing Spider-Man 001 (1963) (Stan Lee) (digital) CBZ', size: 40_000_000, protocol: 'torrent', seeders: 12 });
  const poor = scoreRelease(book, { title: 'Some Other Comic PDF scan', size: 20_000, protocol: 'torrent', seeders: 1 });
  assert.equal(good.ok, true);
  assert.ok(good.score > poor.score);
  assert.ok(good.plus.includes('issue'));
  assert.ok(good.plus.includes('format'));
});

test('rejects a torrent with no seeders for automatic grab', () => {
  const rel = scoreRelease(book, { title: 'The Amazing Spider-Man 001 CBZ', size: 30_000_000, protocol: 'torrent', seeders: 0 });
  assert.equal(rel.ok, false);
  assert.ok(rel.minus.includes('no_seeders'));
});

test('rejects the wrong issue number', () => {
  const wrong = scoreRelease(book, { title: 'The Amazing Spider-Man 002 CBZ', size: 30_000_000, protocol: 'torrent', seeders: 8 });
  const exact = scoreRelease(book, { title: 'The Amazing Spider-Man 001 CBZ', size: 30_000_000, protocol: 'torrent', seeders: 8 });
  assert.equal(wrong.ok, false);
  assert.ok(wrong.minus.includes('wrong_issue'));
  assert.equal(exact.ok, true);
});

test('comic scoring rejects an ebook release', () => {
  const rel = scoreRelease(book, { title: 'Stan Lee Amazing Spider-Man EPUB', size: 1_200_000, protocol: 'torrent', seeders: 10 });
  assert.equal(rel.ok, false);
  assert.ok(rel.minus.includes('wrong_media'));
});
