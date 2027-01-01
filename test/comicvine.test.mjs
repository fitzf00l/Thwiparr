import test from 'node:test';
import assert from 'node:assert/strict';
import { fromIssue, fromVolumeHit, issueTitle, rolesOf } from '../src/comicvine.mjs';
import { parseDiscoverFilters, validAuthorId, validBookId, validSeriesId } from '../src/catalog.mjs';

test('maps a Comic Vine issue onto a catalog card', () => {
  const issue = fromIssue({
    id: 1001,
    name: 'With Great Power',
    issue_number: '1',
    image: { medium_url: 'https://comicvine.gamespot.com/asm1.jpg' },
    cover_date: '1963-03-01',
    volume: { id: 2127, name: 'The Amazing Spider-Man' },
    person_credits: [
      { id: 4040, name: 'Stan Lee', role: 'writer' },
      { id: 4041, name: 'Steve Ditko', role: 'artist' },
    ],
  }, { publisher: 'Marvel' });
  assert.equal(issue.id, 'CVI1001');
  assert.equal(issue.series.title, 'The Amazing Spider-Man');
  assert.equal(issue.issue, '1');
  assert.equal(issue.writers[0], 'Stan Lee');
  assert.equal(issue.artists[0], 'Steve Ditko');
  assert.equal(issue.publisher, 'Marvel');
  assert.equal(issue.coverDate, '1963-03-01');
  assert.equal(validBookId(issue.id), true);
});

test('builds an issue title from series and number', () => {
  assert.equal(issueTitle('Saga', '1', 'Chapter One'), 'Saga #1: Chapter One');
  assert.equal(issueTitle('Saga', '1', 'Saga'), 'Saga #1');
});

test('splits writer and artist credits', () => {
  const roles = rolesOf([
    { id: 1, name: 'Brian K. Vaughan', role: 'writer' },
    { id: 2, name: 'Fiona Staples', role: 'artist, cover' },
  ]);
  assert.deepEqual(roles.writers, ['Brian K. Vaughan']);
  assert.deepEqual(roles.artists, ['Fiona Staples']);
});

test('maps a Comic Vine volume onto a series card', () => {
  const series = fromVolumeHit({ id: 2127, name: 'The Amazing Spider-Man', count_of_issues: 100, publisher: { name: 'Marvel' }, start_year: '1963' });
  assert.equal(series.id, 'CVV2127');
  assert.equal(series.publisher, 'Marvel');
});

test('normalizes Discover year filters to full dates', () => {
  assert.equal(parseDiscoverFilters({ from: '1999' }).from, '1999-01-01');
  assert.equal(parseDiscoverFilters({ to: '1999' }).to, '1999-12-31');
});

test('accepts Open Library and Comic Vine ids', () => {
  assert.equal(validBookId('OL893414W'), true);
  assert.equal(validBookId('CVI1001'), true);
  assert.equal(validBookId('HC312460'), false);
  assert.equal(validAuthorId('CVP4040'), true);
  assert.equal(validSeriesId('CVV2127'), true);
});
