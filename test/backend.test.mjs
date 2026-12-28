import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { comicsBackend, fulfillInManager, testIssuarr, testMylar } from '../src/mylar.mjs';
import { findReleases, testProwlarr } from '../src/indexers.mjs';
import { state } from '../src/store.mjs';

function listen(handler) {
  const server = http.createServer(handler);
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ server, url: `http://127.0.0.1:${port}` });
    });
  });
}

function json(res, code, body) {
  res.writeHead(code, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

test('chooses Issuarr or Mylar from comicsBackend and keeps the other available', () => {
  assert.equal(comicsBackend({
    general: { comicsBackend: 'issuarr' },
    mylar: { enabled: true, url: 'http://mylar', apiKey: 'm' },
    issuarr: { enabled: true, url: 'http://issuarr', apiKey: 'i' },
  }), 'issuarr');
  assert.equal(comicsBackend({
    general: { comicsBackend: 'mylar' },
    mylar: { enabled: true, url: 'http://mylar', apiKey: 'm' },
    issuarr: { enabled: false, url: 'http://issuarr', apiKey: 'i' },
  }), 'mylar');
  assert.equal(comicsBackend({
    general: { comicsBackend: 'indexers' },
    mylar: { enabled: true, url: 'http://mylar', apiKey: 'm' },
    issuarr: { enabled: true, url: 'http://issuarr', apiKey: 'i' },
  }), null);
  assert.equal(comicsBackend({
    general: {},
    mylar: { enabled: true, url: 'http://mylar', apiKey: 'm' },
  }), 'mylar');
});

test('tests Mylar and Issuarr and reports a bad key or unreachable host', async () => {
  const { server, url } = await listen((req, res) => {
    const key = req.headers['x-api-key'] || new URL(req.url, 'http://x').searchParams.get('apikey');
    if (key !== 'good-key') return json(res, 401, { error: 'no' });
    json(res, 200, { success: true, data: { current_version: '1.2.3', install_type: 'docker' } });
  });
  try {
    assert.deepEqual(await testMylar({ url, apiKey: 'good-key' }), { version: '1.2.3', appName: 'Mylar' });
    assert.deepEqual(await testIssuarr({ url, apiKey: 'good-key' }), { version: '1.2.3', appName: 'Issuarr' });
    await assert.rejects(() => testIssuarr({ url, apiKey: 'bad' }), (e) => e.code === 'issuarr_bad_key');
    await assert.rejects(() => testMylar({ url: '', apiKey: '' }), (e) => e.code === 'mylar_incomplete');
    await assert.rejects(() => testIssuarr({ url: 'http://127.0.0.1:1', apiKey: 'good-key' }), (e) => e.code === 'issuarr_unreachable');
  } finally {
    server.close();
  }
});

test('sends a comic request to Issuarr with addComic and queueIssue', async () => {
  const calls = [];
  const { server, url } = await listen((req, res) => {
    const u = new URL(req.url, 'http://x');
    calls.push({ cmd: u.searchParams.get('cmd'), id: u.searchParams.get('id'), key: req.headers['x-api-key'], queryKey: u.searchParams.get('apikey') });
    const cmd = u.searchParams.get('cmd');
    if (cmd === 'getIssueInfo') return json(res, 200, { success: true, data: [{ IssueID: '1001', Status: 'Wanted' }] });
    if (cmd === 'addComic') return json(res, 200, { success: true, data: 'OK' });
    if (cmd === 'getComic') return json(res, 200, { success: true, data: { comic: [{ ComicID: '2127' }], issues: [] } });
    if (cmd === 'queueIssue') return res.end('OK');
    json(res, 200, { success: false, error: { message: 'unknown' } });
  });
  state.settings = {
    ...(state.settings || {}),
    general: { comicsBackend: 'issuarr' },
    issuarr: { enabled: true, url, apiKey: 'issuarr-secret' },
    mylar: { enabled: false, url: '', apiKey: '' },
  };
  try {
    const result = await fulfillInManager({
      id: 'CVI1001', title: 'Saga #1', series: { id: 'CVV2127', title: 'Saga', seq: '1' },
    }, 'issuarr');
    assert.equal(result.app, 'issuarr');
    assert.equal(result.issueId, '1001');
    assert.equal(result.volumeId, '2127');
    assert.ok(calls.some((c) => c.cmd === 'addComic' && c.id === '2127'));
    assert.ok(calls.some((c) => c.cmd === 'queueIssue' && c.id === '1001'));
    assert.ok(calls.every((c) => c.key === 'issuarr-secret'));
    assert.ok(calls.every((c) => !c.queryKey));
  } finally {
    server.close();
  }
});

test('tests Prowlarr and searches comic categories', async () => {
  const seen = [];
  const { server, url } = await listen((req, res) => {
    seen.push({ path: req.url, key: req.headers['x-api-key'] });
    if (req.headers['x-api-key'] !== 'prowlarr-secret') return json(res, 401, { message: 'Unauthorized' });
    if (req.url.startsWith('/api/v1/system/status')) return json(res, 200, { version: '1.28.0' });
    if (req.url.startsWith('/api/v1/indexer')) return json(res, 200, [{ name: 'Comic Indexer', protocol: 'torrent', enable: true }]);
    if (req.url.startsWith('/api/v1/search')) {
      return json(res, 200, [{
        title: 'Saga 001 (2012) CBZ', guid: 'saga-1', downloadUrl: `${url}/download/saga`,
        size: 40_000_000, categories: [{ id: 7030 }], protocol: 'torrent', seeders: 8, indexer: 'Comic Indexer', indexerId: 3,
      }]);
    }
    json(res, 404, {});
  });
  state.settings = {
    general: { preferredFormats: ['cbz', 'cbr', 'cb7', 'pdf'], requireAuthor: false, contentLanguage: 'english', comicsBackend: 'indexers' },
    prowlarr: { enabled: true, url, apiKey: 'prowlarr-secret', categories: '7030,7000' },
    indexers: [],
    qbit: { enabled: true, url: 'http://qbit' },
    sab: { enabled: false },
    nzbget: { enabled: false },
    transmission: { enabled: false },
  };
  try {
    const tested = await testProwlarr({ url, apiKey: 'prowlarr-secret' });
    assert.equal(tested.version, '1.28.0');
    assert.equal(tested.indexers[0].name, 'Comic Indexer');
    await assert.rejects(() => testProwlarr({ url, apiKey: '' }), (e) => e.code === 'prowlarr_incomplete');
    await assert.rejects(() => testProwlarr({ url, apiKey: 'wrong' }), (e) => e.code === 'prowlarr_bad_key');
    await assert.rejects(() => testProwlarr({ url: 'http://127.0.0.1:1', apiKey: 'prowlarr-secret' }), (e) => e.code === 'prowlarr_unreachable');
    const releases = await findReleases({
      title: 'Saga #1', series: { title: 'Saga', seq: '1' }, issue: '1', writers: ['Brian K. Vaughan'], language: 'english',
    });
    assert.ok(releases.some((r) => r.title.includes('Saga') && r.indexer.includes('Prowlarr')));
    const search = seen.find((s) => s.path.startsWith('/api/v1/search'));
    assert.ok(search.path.includes('categories=7030'));
    assert.ok(search.path.includes('categories=7000'));
    assert.equal(search.key, 'prowlarr-secret');
    assert.ok(!search.path.includes('prowlarr-secret'));
  } finally {
    server.close();
  }
});
