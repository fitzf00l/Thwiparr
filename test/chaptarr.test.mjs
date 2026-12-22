import test from 'node:test';
import assert from 'node:assert/strict';
import { bookHasFile, hardcoverForeignId, lookupTerm, matchLibraryBook, pickLookup } from '../src/chaptarr.mjs';

test('maps a Leafarr Hardcover id onto a Chaptarr foreign id', () => {
  assert.equal(hardcoverForeignId('HC312460'), 'hc:312460');
  assert.equal(lookupTerm({ id: 'HC312460', title: 'Dune', authors: ['Frank Herbert'] }), 'hc:312460');
  assert.equal(lookupTerm({ id: 'OL123W', title: 'Dune', authors: ['Frank Herbert'] }), 'Dune Frank Herbert');
});

test('picks the matching Chaptarr lookup hit', () => {
  const hit = pickLookup([
    { title: 'The Road to Dune', author: { authorName: 'Frank Herbert' }, foreignBookId: 'gr:4472' },
    { title: 'Dune', author: { authorName: 'Frank Herbert' }, foreignBookId: 'hc:312460', hardcoverBookId: 'hc:312460' },
    { title: 'Dune Messiah', author: { authorName: 'Frank Herbert' }, foreignBookId: 'hc:1' },
  ], { id: 'HC312460', title: 'Dune', authors: ['Frank Herbert'] });
  assert.equal(hit.foreignBookId, 'hc:312460');
});

test('treats a Chaptarr row with files as available for that format', () => {
  const books = [
    { id: 1, title: 'Dune', mediaType: 'ebook', hardcoverBookId: 'hc:312460', hasFiles: true, author: { authorName: 'Frank Herbert' } },
    { id: 2, title: 'Dune', mediaType: 'audiobook', hardcoverBookId: 'hc:312460', hasFiles: false, author: { authorName: 'Frank Herbert' } },
  ];
  const ebook = matchLibraryBook(books, { id: 'HC312460', title: 'Dune', authors: ['Frank Herbert'] }, 'ebook');
  const audio = matchLibraryBook(books, { id: 'HC312460', title: 'Dune', authors: ['Frank Herbert'] }, 'audiobook');
  assert.equal(ebook.id, 1);
  assert.equal(bookHasFile(ebook), true);
  assert.equal(audio.id, 2);
  assert.equal(bookHasFile(audio), false);
});
