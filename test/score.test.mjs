import test from 'node:test';
import assert from 'node:assert/strict';
import { scoreRelease } from '../src/indexers.mjs';
import { state } from '../src/store.mjs';

state.settings = {
  general: { preferredFormats: ['epub', 'azw3', 'mobi', 'pdf'], preferredAudioFormats: ['m4b', 'm4a', 'mp3', 'flac'], requireAuthor: false, contentLanguage: 'english' },
  qbit: { enabled: true, url: 'http://qbit' },
  sab: { enabled: false },
  nzbget: { enabled: false },
  transmission: { enabled: false },
};

const book = { title: 'Dune', authors: ['Frank Herbert'], isbn: '9780441172719', language: 'english' };

test('prefers an EPUB retail release that names the author', () => {
  const good = scoreRelease(book, { title: 'Frank Herbert - Dune [EPUB] Retail', size: 1_200_000, protocol: 'torrent', seeders: 12 });
  const poor = scoreRelease(book, { title: 'Some Other Book PDF scan', size: 20_000, protocol: 'torrent', seeders: 1 });
  assert.equal(good.ok, true);
  assert.ok(good.score > poor.score);
  assert.ok(good.plus.includes('author'));
  assert.ok(good.plus.includes('format'));
});

test('rejects a torrent with no seeders for automatic grab', () => {
  const rel = scoreRelease(book, { title: 'Frank Herbert Dune epub', size: 900_000, protocol: 'torrent', seeders: 0 });
  assert.equal(rel.ok, false);
  assert.ok(rel.minus.includes('no_seeders'));
});

test('short titles reject a sequel that only shares the first word', () => {
  const sequel = scoreRelease(book, { title: 'Dune Messiah by Frank Herbert [ENG / EPUB]', size: 900_000, protocol: 'torrent', seeders: 8 });
  const exact = scoreRelease(book, { title: 'Dune by Frank Herbert [ENG / EPUB]', size: 900_000, protocol: 'torrent', seeders: 8 });
  assert.equal(sequel.ok, false);
  assert.ok(sequel.minus.includes('extra_title'));
  assert.equal(exact.ok, true);
});

test('short titles need the author in the release name', () => {
  const short = { title: 'It', authors: ['Stephen King'], language: 'english' };
  const miss = scoreRelease(short, { title: 'It EPUB', size: 800_000, protocol: 'torrent', seeders: 4 });
  const hit = scoreRelease(short, { title: 'Stephen King - It EPUB', size: 800_000, protocol: 'torrent', seeders: 4 });
  assert.equal(miss.ok, false);
  assert.equal(hit.ok, true);
});

test('prefers an unabridged M4B audiobook and rejects an ebook release', () => {
  const audio = { ...book, mediaType: 'audiobook' };
  const good = scoreRelease(audio, { title: 'Frank Herbert - Dune [M4B] Unabridged', size: 700_000_000, protocol: 'torrent', seeders: 10 });
  const ebook = scoreRelease(audio, { title: 'Frank Herbert - Dune [EPUB] Retail', size: 1_200_000, protocol: 'torrent', seeders: 12 });
  assert.equal(good.ok, true);
  assert.ok(good.plus.includes('format'));
  assert.ok(good.plus.includes('unabridged'));
  assert.equal(ebook.ok, false);
  assert.ok(ebook.minus.includes('wrong_media'));
});

test('ebook scoring rejects an audiobook release', () => {
  const rel = scoreRelease(book, { title: 'Frank Herbert - Dune M4B Unabridged', size: 700_000_000, protocol: 'torrent', seeders: 10 });
  assert.equal(rel.ok, false);
  assert.ok(rel.minus.includes('wrong_media'));
});
