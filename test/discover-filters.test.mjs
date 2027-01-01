import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'thwiparr-discover-filters-'));
process.env.DATA_DIR = path.join(root, 'data');
process.env.LIBRARY_DIR = path.join(root, 'comics');
process.env.COMICVINE_API_KEY = 'test-key';
process.env.COMICVINE_BACKGROUND_GAP = '0';

const calls = [];
const realFetch = globalThis.fetch;
globalThis.fetch = async (input) => {
  const u = new URL(String(input));
  if (u.hostname !== 'comicvine.gamespot.com') return realFetch(input);
  const p = u.pathname.replace('/api', '');
  calls.push({ p, params: Object.fromEntries(u.searchParams) });
  const limit = Number(u.searchParams.get('limit') || 100);
  const filter = u.searchParams.get('filter') || '';
  const query = u.searchParams.get('query') || '';
  const issue = (v, n, date) => ({
    id: v * 1000 + n,
    name: `Issue ${n}`,
    issue_number: String(n),
    cover_date: date,
    volume: { id: v, name: `Series ${v}` },
  });
  let results = [];
  if (p === '/search/' && u.searchParams.get('resources') === 'volume') {
    results = [
      { id: 11, name: `${query} Marvel`, start_year: '2011', publisher: { name: 'Marvel' }, count_of_issues: 12 },
      { id: 22, name: `${query} Image`, start_year: '2014', publisher: { name: 'Image' }, count_of_issues: 8 },
    ].slice(0, limit);
  } else if (p === '/volumes/') {
    results = [
      { id: 11, publisher: { name: 'Marvel' } },
      { id: 22, publisher: { name: 'Image' } },
    ];
  } else if (p === '/issues/' && filter.includes('volume:')) {
    const volume = Number((filter.match(/volume:(\d+)/) || [])[1] || 1);
    const date = volume === 11 ? '2011-04-01' : '2014-09-01';
    results = Array.from({ length: limit }, (_, i) => issue(volume, i + 1, date));
    if (filter.includes('cover_date:2011-01-01|2011-12-31') && volume !== 11) results = [];
  } else if (p === '/issues/') {
    results = [
      issue(11, 1, '2011-04-01'),
      issue(22, 1, '2014-09-01'),
      issue(11, 2, '2011-06-01'),
    ].slice(0, limit);
    if (filter.includes('cover_date:2011-01-01|2011-12-31')) results = results.filter((row) => row.cover_date.startsWith('2011'));
  }
  return new Response(JSON.stringify({ status_code: 1, results }), { status: 200 });
};

const { loadState, state } = await import('../src/store.mjs');
await loadState();
state.settings.comicvine = { enabled: true, apiKey: 'test-key' };
state.settings.general.discoverGenres = ['horror', 'fantasy'];
state.settings.general.rowItems = 4;
const catalog = await import('../src/catalog.mjs');
const discover = await import('../src/discover.mjs');
const comicvine = await import('../src/comicvine.mjs');

test('parses a date or year range and swaps reversed bounds', () => {
  assert.deepEqual(catalog.parseDiscoverFilters({ from: '2010', to: '2012-06' }), {
    from: '2010-01-01', to: '2012-06-30', publisher: '', genre: '',
  });
  assert.deepEqual(catalog.parseDiscoverFilters({ from: '2020-05-02', to: '2019-01-01', publisher: ' Marvel ', genre: 'Science Fiction' }), {
    from: '2019-01-01', to: '2020-05-02', publisher: 'Marvel', genre: 'science_fiction',
  });
  assert.equal(catalog.discoverFiltersActive(catalog.parseDiscoverFilters({})), false);
  assert.equal(catalog.discoverFilterKey(catalog.parseDiscoverFilters({})), '');
  assert.equal(catalog.coverDateFilter(catalog.parseDiscoverFilters({ from: '2011', to: '2011' })), 'cover_date:2011-01-01|2011-12-31');
});

test('filters catalog items by date, publisher, and genre', () => {
  const items = [
    { id: '1', year: '2011', coverDate: '2011-03-01', publisher: 'Marvel', subjects: [] },
    { id: '2', year: '2014', coverDate: '2014-08-01', publisher: 'Image', subjects: ['Horror'] },
    { id: '3', year: '2011', publisher: 'Marvel Comics', subjects: ['science fiction'] },
    { id: '4', year: null, publisher: 'Marvel', subjects: [] },
  ];
  const filters = catalog.parseDiscoverFilters({ from: '2011-01-01', to: '2011-12-31', publisher: 'marvel' });
  assert.deepEqual(catalog.filterCatalogItems(items, filters, { rowId: 'recent' }).map((item) => item.id), ['1', '3']);
  assert.deepEqual(catalog.filterCatalogItems(items, catalog.parseDiscoverFilters({ genre: 'horror' }), { rowId: 'horror' }).map((item) => item.id), ['1', '2', '3', '4']);
  assert.deepEqual(catalog.filterCatalogItems(items, catalog.parseDiscoverFilters({ genre: 'horror' }), { rowId: 'recent' }).map((item) => item.id), ['1', '2', '4']);
  assert.deepEqual(catalog.discoverPlan(['superhero', 'horror'], catalog.parseDiscoverFilters({ genre: 'horror' })).map((row) => row.id), ['recent', 'horror']);
});

test('unfiltered Comic Vine discover keeps the previous request sizes', async () => {
  calls.length = 0;
  const recent = await comicvine.trendingBooks({ limit: 4 });
  assert.equal(recent.length, 3);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].params.limit, '4');
  assert.equal(calls[0].params.filter, undefined);
  calls.length = 0;
  const horror = await comicvine.subjectBooks('horror', { limit: 4 });
  assert.equal(horror.length, 4);
  assert.equal(calls.filter((c) => c.p === '/search/').length, 1);
  assert.equal(calls.find((c) => c.p === '/search/').params.limit, '2');
  assert.deepEqual(calls.filter((c) => c.p === '/issues/').map((c) => c.params.limit), ['4']);
  assert.equal(calls.some((c) => c.p === '/volumes/'), false);
});

test('date, publisher, and genre filters change Discover rows without extra issue paging', async () => {
  const filters = catalog.parseDiscoverFilters({ from: '2011', to: '2011', publisher: 'Marvel', genre: 'horror' });
  const list = await discover.discoverRowList({ filters });
  assert.deepEqual(list.map((row) => row.id), ['recent', 'horror']);

  calls.length = 0;
  const recent = await discover.discoverOne('recent', { filters });
  assert.equal(recent.items.length > 0, true);
  assert.equal(recent.items.every((item) => String(item.year) === '2011' && /marvel/i.test(item.publisher)), true);
  assert.equal(calls.filter((c) => c.p === '/issues/').length, 1);
  assert.equal(calls.find((c) => c.p === '/issues/').params.filter, 'cover_date:2011-01-01|2011-12-31');
  assert.equal(calls.filter((c) => c.p === '/volumes/').length, 1);

  calls.length = 0;
  const horror = await discover.discoverOne('horror', { filters });
  assert.equal(horror.items.length > 0, true);
  assert.equal(horror.items.every((item) => item.publisher === 'Marvel' && String(item.year) === '2011'), true);
  assert.equal(calls.filter((c) => c.p === '/search/')[0].params.limit, '20');
  assert.equal(calls.filter((c) => c.p === '/issues/').every((c) => c.params.limit === '4'), true);
  assert.equal(calls.filter((c) => c.p === '/issues/').every((c) => String(c.params.filter).includes('cover_date:2011-01-01|2011-12-31')), true);
  await assert.rejects(() => discover.discoverOne('fantasy', { filters }), (e) => e.status === 404 || e.code === 'not_found');
});
