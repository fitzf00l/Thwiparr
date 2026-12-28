// One shared index of the comic library folder for status, availability, and the wizard
import fs from 'node:fs/promises';
import path from 'node:path';
import { diskCache } from './disk-cache.mjs';
import { currentTemplate } from './naming.mjs';
import { LIBRARY_DIR, state } from './store.mjs';
import { cleanTitle, firstAuthor, logWarn, norm } from './util.mjs';

const COMIC_EXT = new Set(['.cbz', '.cbr', '.cb7', '.pdf']);
const MAX_AGE = 5 * 60e3;
const store = diskCache('library-index', { max: 1 });

let current = null;
let building = null;
let again = false;
let loaded = null;

export function stripYear(name) {
  return String(name || '').replace(/\s*[\(\[]\d{4}[\)\]]\s*$/, '').trim();
}

const templateKey = () => currentTemplate(state.settings).join('/');
const storeKey = () => `${path.resolve(LIBRARY_DIR)}|${templateKey()}`;

function templateTokens() {
  return currentTemplate(state.settings).map((folder) => [...folder.matchAll(/\{(author|title|series|year|isbn|issue|publisher|volume)\}/g)].map((m) => m[1]));
}

function valuesFromFolders(filePath, tokens) {
  const parts = path.relative(LIBRARY_DIR, filePath).split(path.sep).filter(Boolean);
  const folders = parts.slice(0, -1);
  const fileTitle = path.basename(filePath, path.extname(filePath));
  const found = { author: '', title: '', series: '' };
  tokens.forEach((names, i) => {
    const value = folders[i] || '';
    if (!value) return;
    if (names.includes('author') && !found.author) found.author = value;
    if (names.includes('series') && !found.series) found.series = value;
    if (names.includes('title') && !found.title) found.title = value;
  });
  if (!found.series && folders.length >= 1) found.series = folders[0];
  if (!found.title) found.title = folders.length >= 2 ? folders[folders.length - 1] : fileTitle;
  return { ...found, fileTitle, root: folders[0] || '' };
}

function creatorNames(meta, parsed) {
  const out = [];
  const push = (v) => {
    if (Array.isArray(v)) v.forEach(push);
    else if (v) {
      const name = firstAuthor(String(v).trim()) || String(v).trim();
      if (name) out.push(name);
    }
  };
  push(meta?.writers);
  push(meta?.artists);
  push(meta?.authors);
  if (!out.length && parsed.author) push(parsed.author);
  return [...new Set(out)];
}

async function readSidecar(dir) {
  try {
    return JSON.parse(await fs.readFile(path.join(dir, 'metadata.json'), 'utf8'));
  } catch {
    return null;
  }
}

async function collectItems() {
  const tokens = templateTokens();
  const items = [];
  const walk = async (dir) => {
    let entries;
    try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch { return; }
    const files = [];
    const dirs = [];
    let sidecar = false;
    for (const e of entries) {
      if (e.isDirectory()) dirs.push(e.name);
      else if (e.name === 'metadata.json') sidecar = true;
      else if (COMIC_EXT.has(path.extname(e.name).toLowerCase())) files.push(e.name);
    }
    const meta = sidecar && files.length ? await readSidecar(dir) : null;
    for (const name of files) {
      const file = path.join(dir, name);
      const parsed = valuesFromFolders(file, tokens);
      const title = cleanTitle(meta?.title || parsed.title || parsed.fileTitle) || parsed.fileTitle;
      const seriesRaw = meta?.series?.title || meta?.series || parsed.series || '';
      const seriesName = stripYear(typeof seriesRaw === 'string' ? seriesRaw : '');
      items.push({
        path: file,
        title,
        seriesName,
        creators: creatorNames(meta, parsed),
        catalogId: meta?.catalogId || meta?.comicvineId || meta?.openLibraryId || '',
        key: `${norm(seriesName)}::${norm(title) || title}`,
        fileKey: norm(cleanTitle(String(parsed.fileTitle).replace(/\s*\(\d{4}\)\s*$/, ''))),
        rootKey: norm(parsed.root),
      });
    }
    for (const name of dirs) await walk(path.join(dir, name));
  };
  await walk(LIBRARY_DIR);
  return items;
}

function buildIndex(items, at, key) {
  const bySeries = new Map();
  for (const item of items) {
    const bucket = bySeries.get(item.rootKey);
    if (bucket) bucket.push(item.fileKey);
    else bySeries.set(item.rootKey, [item.fileKey]);
  }
  const loose = bySeries.get('') || [];
  bySeries.delete('');
  const memo = new Map();
  const seriesMemo = new Map();

  const titleHit = (fileKey, wanted) => fileKey === wanted || fileKey.includes(wanted) || wanted.includes(fileKey);
  const anyHit = (bucket, wanted) => bucket.some((fileKey) => titleHit(fileKey, wanted));
  const bucketsFor = (series) => {
    let found = seriesMemo.get(series);
    if (!found) {
      found = [];
      for (const [name, bucket] of bySeries) {
        if (name === series || name.includes(series) || series.includes(name)) found.push(bucket);
      }
      seriesMemo.set(series, found);
    }
    return found;
  };

  const has = (book) => {
    const id = `${book.id || ''}|${book.title || ''}|${book.series?.title || ''}`;
    const known = memo.get(id);
    if (known !== undefined) return known;
    const wanted = norm(cleanTitle(book.title));
    const series = norm(book.series?.title || '');
    let hit = anyHit(loose, wanted);
    if (!hit) {
      const buckets = series ? bucketsFor(series) : bySeries.values();
      for (const bucket of buckets) {
        if (anyHit(bucket, wanted)) { hit = true; break; }
      }
    }
    if (memo.size > 20000) memo.clear();
    memo.set(id, hit);
    return hit;
  };

  return {
    at,
    key,
    items,
    fileCount: items.length,
    bookCount: new Set(items.map((i) => i.key)).size,
    has,
  };
}

function restore() {
  loaded ||= (async () => {
    await store.load();
    const key = storeKey();
    const saved = store.get(key);
    if (!current && Array.isArray(saved?.value)) current = buildIndex(saved.value, 0, key);
  })();
  return loaded;
}

function rebuild() {
  if (building) return building;
  building = (async () => {
    try {
      do {
        again = false;
        const key = storeKey();
        const items = await collectItems();
        current = buildIndex(items, Date.now(), key);
        store.set(key, items);
      } while (again);
      return current;
    } finally {
      building = null;
    }
  })();
  return building;
}

function rebuildLater() {
  rebuild().catch((e) => logWarn('Library index:', e.message));
}

export function peekLibraryIndex() {
  if (current && current.key !== storeKey()) current = null;
  if (!current || Date.now() - current.at > MAX_AGE) rebuildLater();
  return current;
}

export async function libraryIndex() {
  await restore();
  return peekLibraryIndex() || rebuild();
}

export async function refreshLibraryIndex() {
  await restore();
  if (building) again = true;
  return rebuild();
}

export async function startLibraryIndex() {
  await restore();
  rebuildLater();
}
