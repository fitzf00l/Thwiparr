import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'thwiparr-loading-'));
process.env.DATA_DIR = path.join(root, 'data');
process.env.LIBRARY_DIR = path.join(root, 'comics');
process.env.COMICVINE_API_KEY = 'test-key';
process.env.COMICVINE_BACKGROUND_GAP = '0';

const calls = [];
let delay = 5;
let failNext = 0;
const realFetch = globalThis.fetch;
globalThis.fetch = async (input) => {
  const u = new URL(String(input));
  if (u.hostname !== 'comicvine.gamespot.com') return realFetch(input);
  const p = u.pathname.replace('/api', '');
  calls.push({ p, params: Object.fromEntries(u.searchParams) });
  await new Promise((r) => setTimeout(r, delay));
  if (failNext) {
    const status = failNext;
    failNext = 0;
    return new Response('{}', { status });
  }
  const limit = Number(u.searchParams.get('limit') || 100);
  const filter = u.searchParams.get('filter') || '';
  const issue = (v, n) => ({ id: v * 1000 + n, name: `Issue ${n}`, issue_number: String(n), volume: { id: v, name: `Series ${v}` } });
  let results = [];
  const query = u.searchParams.get('query') || '';
  if (p === '/search/' && u.searchParams.get('resources') === 'person') {
    results = [{ id: 77, name: query }];
  } else if (p === '/search/' && u.searchParams.get('resources') === 'volume' && query !== 'horror') {
    results = [{ id: 500 + query.length, name: query, count_of_issues: 10 }];
  } else if (p === '/search/') {
    results = u.searchParams.get('resources') === 'volume'
      ? Array.from({ length: limit }, (_, i) => ({ id: 100 + i, name: `Series ${100 + i}`, start_year: '2001', publisher: { name: 'Pub' }, count_of_issues: 50 }))
      : [issue(1, 1)];
  } else if (p === '/issues/') {
    const v = Number(filter.replace('volume:', '')) || 1;
    results = Array.from({ length: limit }, (_, i) => issue(v, i + 1));
  }
  return new Response(JSON.stringify({ status_code: 1, results }), { status: 200 });
};

const { loadState, state } = await import('../src/store.mjs');
await loadState();
const util = await import('../src/util.mjs');
const index = await import('../src/library-index.mjs');
const library = await import('../src/library.mjs');
const discover = await import('../src/discover.mjs');
const comicvine = await import('../src/comicvine.mjs');
const { flushDiskCaches } = await import('../src/disk-cache.mjs');

for (const name of ['Saga', 'Paper Girls', 'Monstress']) {
  const dir = path.join(process.env.LIBRARY_DIR, name);
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, `${name} #1.cbz`), 'x');
}
await fs.writeFile(path.join(process.env.LIBRARY_DIR, 'Saga', 'metadata.json'), JSON.stringify({ series: 'Saga', writers: ['Brian Vaughan'] }));

test('status does not wait for the library index and lookups use it', async () => {
  const before = library.libraryStatus();
  assert.equal(before.indexing, true);
  assert.equal(before.fileCount, null);
  assert.equal(before.offerWizard, true);
  const [a, b] = await Promise.all([index.libraryIndex(), index.libraryIndex()]);
  assert.equal(a, b);
  assert.equal(library.libraryStatus().fileCount, 3);
  assert.equal(a.has({ id: 'x', title: 'Saga #1', series: { title: 'Saga' } }), true);
  assert.equal(a.has({ id: 'y', title: 'Saga #1', series: { title: 'Batman' } }), false);
  assert.equal(a.has({ id: 'z', title: 'Monstress #1' }), true);
});

test('discover fetches only the shown issues and stores rows on disk', async () => {
  state.settings.general.discoverGenres = ['horror'];
  state.settings.general.rowItems = 10;
  calls.length = 0;
  const list = await discover.discoverRowList();
  assert.deepEqual(list.map((r) => r.items), [null, null]);
  const row = await discover.discoverOne('horror');
  assert.equal(row.items.length, 10);
  assert.equal(row.items[0].publisher, 'Pub');
  assert.equal(calls.some((c) => c.p.startsWith('/volume/')), false);
  assert.deepEqual(calls.filter((c) => c.p === '/issues/').map((c) => c.params.limit), ['4', '4', '2']);
  await flushDiskCaches();
  const saved = await fs.readFile(path.join(process.env.DATA_DIR, 'cache', 'discover.json'), 'utf8');
  assert.equal(saved.includes('test-key'), false);
  assert.equal(JSON.parse(saved).version, 1);
  calls.length = 0;
  assert.equal((await discover.discoverRowList())[1].items.length, 10);
  assert.equal(calls.length, 0);
});

test('wizard scan returns folders first, matches in the background, and reuses matches', async () => {
  calls.length = 0;
  const scan = await library.startScan();
  assert.equal(scan.matching.state, 'running');
  assert.equal(scan.matching.total, 4);
  assert.equal(scan.series.every((s) => s.key && !s.matched), true);
  await library.scanFinished();
  const done = library.scanProgress();
  assert.equal(done.matching.state, 'done');
  assert.equal(done.matching.done, 4);
  assert.equal(done.series.every((s) => s.matched), true);
  assert.equal(calls.length, 4);
  assert.equal(calls.every((c) => c.p === '/search/'), true);

  calls.length = 0;
  const again = await library.startScan();
  assert.equal(again.matching.state, 'done');
  assert.equal(again.series.every((s) => s.matched), true);
  const user = { id: 'u1', role: 'admin' };
  const saved = await library.addOwned(user, { series: again.series, creators: again.creators });
  assert.equal(saved.series.length, 3);
  assert.equal(saved.creators[0].id, 'CVP77');
  assert.equal(calls.length, 0);
});

test('wizard matching can be cancelled', async () => {
  for (let i = 0; i < 5; i++) {
    const dir = path.join(process.env.LIBRARY_DIR, `Extra ${i}`);
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, `Extra ${i} 001.cbz`), 'x');
  }
  await index.refreshLibraryIndex();
  delay = 30;
  calls.length = 0;
  const scan = await library.startScan();
  assert.equal(scan.matching.total, 5);
  await library.cancelScan();
  await library.scanFinished();
  delay = 5;
  assert.equal(library.scanProgress().matching.state, 'cancelled');
  assert.ok(calls.length <= 1);
});

test('interactive catalog requests run before queued background ones', async () => {
  const queue = util.priorityQueue();
  const order = [];
  const first = queue(() => new Promise((r) => setTimeout(r, 10)));
  const bg = util.background(() => queue(() => order.push('background')));
  const fg = queue(() => order.push('interactive'));
  await Promise.all([first, bg, fg]);
  assert.deepEqual(order, ['interactive', 'background']);
});

test('an interactive caller promotes a background cache fill', async () => {
  const queue = util.priorityQueue();
  const order = [];
  const first = queue(() => new Promise((r) => setTimeout(r, 10)));
  const other = util.background(() => queue(() => order.push('other')));
  const fill = util.background(() => util.cached('promote-test', 1000, () => queue(() => order.push('fill'))));
  const joined = util.cached('promote-test', 1000, () => null);
  await Promise.all([first, other, fill, joined]);
  assert.deepEqual(order, ['fill', 'other']);
});

test('background Comic Vine work stops when rate limited', async () => {
  comicvine.resetComicvineBudget();
  failNext = 420;
  await assert.rejects(util.background(() => comicvine.matchSeries('Saga')), (e) => e.code === 'comicvine_rate_limited');
  await assert.rejects(util.background(() => comicvine.matchSeries('Saga')), (e) => e.code === 'comicvine_rate_limited');
  assert.equal((await comicvine.matchSeries('Saga')).length, 1);
  comicvine.resetComicvineBudget();
  await flushDiskCaches();
});
