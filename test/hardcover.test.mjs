import test from 'node:test';
import assert from 'node:assert/strict';
import { fromBook, fromSearchDoc } from '../src/hardcover.mjs';
import { validAuthorId, validBookId, validSeriesId } from '../src/catalog.mjs';

test('maps a Hardcover search hit onto a catalog card', () => {
  const book = fromSearchDoc({
    id: '312460',
    title: 'Dune',
    author_names: ['Frank Herbert'],
    image: { url: 'https://assets.hardcover.app/dune.jpg' },
    release_year: 1965,
    isbns: ['9780441172719'],
    pages: 528,
    genres: ['Science Fiction'],
    rating: 4.33,
    slug: 'dune',
    featured_series: { series: { id: 1150, name: 'Dune' }, position: 1 },
  });
  assert.equal(book.id, 'HC312460');
  assert.equal(book.authors[0], 'Frank Herbert');
  assert.equal(book.isbn, '9780441172719');
  assert.equal(book.series.title, 'Dune');
  assert.equal(book.series.id, 'HC1150');
  assert.equal(validBookId(book.id), true);
});

test('maps a Hardcover book record with cached contributors', () => {
  const book = fromBook({
    id: 312460,
    title: 'Dune',
    cached_image: { url: 'https://assets.hardcover.app/dune.jpg' },
    cached_contributors: [{ author: { name: 'Frank Herbert' } }],
    cached_featured_series: { series: { name: 'Dune' }, position: 1 },
    release_year: 1965,
  });
  assert.equal(book.id, 'HC312460');
  assert.deepEqual(book.authors, ['Frank Herbert']);
});

test('accepts Open Library and Hardcover ids', () => {
  assert.equal(validBookId('OL893414W'), true);
  assert.equal(validBookId('HC312460'), true);
  assert.equal(validBookId('nope'), false);
  assert.equal(validAuthorId('HC171873'), true);
  assert.equal(validSeriesId('HC1150'), true);
});
