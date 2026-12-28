import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

test('library scan groups creators and series already on disk', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'thwiparr-lib-'));
  process.env.DATA_DIR = path.join(root, 'data');
  process.env.LIBRARY_DIR = path.join(root, 'comics');
  const { loadState } = await import('../src/store.mjs');
  const { scanLibrary } = await import('../src/library.mjs');
  await loadState();

  const empty = await scanLibrary({ matchCatalog: false });
  assert.equal(empty.empty, true);
  assert.equal(empty.fileCount, 0);
  assert.equal(empty.offerWizard, true);
  assert.deepEqual(empty.creators, []);

  const saga = path.join(process.env.LIBRARY_DIR, 'Saga (2012)', 'Saga 001');
  await fs.mkdir(saga, { recursive: true });
  await fs.writeFile(path.join(saga, 'Saga 001.cbz'), 'cbz');
  await fs.writeFile(path.join(saga, 'metadata.json'), JSON.stringify({
    title: 'Saga #1', series: 'Saga', writers: ['Brian K. Vaughan'], artists: ['Fiona Staples'],
  }));
  const batman = path.join(process.env.LIBRARY_DIR, 'Absolute Batman (2024)');
  await fs.mkdir(batman, { recursive: true });
  await fs.writeFile(path.join(batman, 'Absolute Batman 001.cbz'), 'cbz');

  const scan = await scanLibrary({ matchCatalog: false });
  assert.equal(scan.empty, false);
  assert.equal(scan.fileCount, 2);
  assert.equal(scan.series.some((s) => s.name === 'Saga' && s.booksCount === 1), true);
  assert.equal(scan.series.some((s) => s.name === 'Absolute Batman'), true);
  assert.equal(scan.creators.some((c) => c.name === 'Brian K. Vaughan' && c.booksCount === 1), true);
  assert.equal(scan.creators.some((c) => c.name === 'Fiona Staples'), true);
});
