// Scan the comic library folder, match creators and series, and record titles the user already owns
import fs from 'node:fs/promises';
import path from 'node:path';
import { can } from './auth.mjs';
import { getAuthor, getSeries, searchAuthors, searchSeries, validAuthorId, validSeriesId } from './catalog.mjs';
import { parseFolderTemplate } from './naming.mjs';
import { watchAuthor, watchSeries } from './requests.mjs';
import { LIBRARY_DIR, save, state } from './store.mjs';
import { cleanTitle, firstAuthor, logWarn, norm, UserError } from './util.mjs';

const COMIC_EXT = new Set(['.cbz', '.cbr', '.cb7', '.pdf']);
const LOOKUP_LIMIT = 40;

const emptyLibrary = () => ({
  wizard: { completed: false, completedAt: null, completedBy: null },
  creators: [],
  series: [],
});

export function ensureLibraryState() {
  if (!state.library || typeof state.library !== 'object') state.library = emptyLibrary();
  if (!state.library.wizard || typeof state.library.wizard !== 'object') {
    state.library.wizard = { completed: false, completedAt: null, completedBy: null };
  }
  if (!Array.isArray(state.library.creators)) state.library.creators = [];
  if (!Array.isArray(state.library.series)) state.library.series = [];
  return state.library;
}

async function walkLibrary(dir, out = []) {
  let entries = [];
  try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) await walkLibrary(p, out);
    else if (COMIC_EXT.has(path.extname(e.name).toLowerCase())) out.push(p);
  }
  return out;
}

async function readSidecar(filePath) {
  try {
    return JSON.parse(await fs.readFile(path.join(path.dirname(filePath), 'metadata.json'), 'utf8'));
  } catch {
    return null;
  }
}

function stripYear(name) {
  return String(name || '').replace(/\s*[\(\[]\d{4}[\)\]]\s*$/, '').trim();
}

function templateFolders() {
  try { return parseFolderTemplate(state.settings?.library?.folderTemplate); } catch { return ['{series}', '{title}']; }
}

function valuesFromFolders(filePath) {
  const rel = path.relative(LIBRARY_DIR, filePath);
  const parts = rel.split(path.sep).filter(Boolean);
  const folders = parts.slice(0, -1);
  const fileTitle = path.basename(filePath, path.extname(filePath));
  const tokens = templateFolders().map((folder) => [...folder.matchAll(/\{(author|title|series|year|isbn|issue|publisher|volume)\}/g)].map((m) => m[1]));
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
  return { ...found, fileTitle, path: filePath };
}

function namesClose(a, b) {
  const left = norm(stripYear(a) || a);
  const right = norm(stripYear(b) || b);
  if (!left || !right) return false;
  if (left === right) return true;
  const lt = left.split(' ').filter(Boolean);
  const rt = right.split(' ').filter(Boolean);
  if (lt.length < 2 || rt.length < 2) return false;
  const [shorter, longer] = lt.length <= rt.length ? [lt, rt] : [rt, lt];
  return shorter.every((token) => longer.includes(token)) && longer.length - shorter.length <= 1;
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

async function collectItems() {
  const files = await walkLibrary(LIBRARY_DIR);
  const items = [];
  for (const file of files) {
    const parsed = valuesFromFolders(file);
    const meta = await readSidecar(file);
    const title = cleanTitle(meta?.title || parsed.title || parsed.fileTitle) || parsed.fileTitle;
    const seriesRaw = meta?.series?.title || meta?.series || parsed.series || '';
    const seriesName = stripYear(typeof seriesRaw === 'string' ? seriesRaw : '');
    const creators = creatorNames(meta, parsed);
    items.push({
      path: file,
      title,
      seriesName,
      creators,
      catalogId: meta?.catalogId || meta?.comicvineId || meta?.openLibraryId || '',
      key: `${norm(seriesName)}::${norm(title) || title}`,
    });
  }
  return items;
}

async function matchCreator(name) {
  if (!name) return null;
  try {
    const hits = await searchAuthors(name, { limit: 8 });
    return hits.find((hit) => norm(hit.name) === norm(name)) || hits.find((hit) => namesClose(hit.name, name)) || null;
  } catch (e) {
    logWarn('Library creator match:', e.code || e.message);
    return null;
  }
}

async function matchSeries(name) {
  if (!name) return null;
  try {
    const hits = await searchSeries(name, { limit: 8 });
    return hits.find((hit) => norm(hit.name) === norm(name) || namesClose(hit.name, name)) || null;
  } catch (e) {
    logWarn('Library series match:', e.code || e.message);
    return null;
  }
}

function ownedCreator(creator) {
  const lib = ensureLibraryState();
  return lib.creators.find((row) => (creator.id && row.id === creator.id) || namesClose(row.name, creator.name));
}

function ownedSeries(series) {
  const lib = ensureLibraryState();
  return lib.series.find((row) => (series.id && row.id === series.id) || namesClose(row.name, series.name));
}

export async function scanLibrary({ matchCatalog = true } = {}) {
  const items = await collectItems();
  const creatorMap = new Map();
  const seriesMap = new Map();
  for (const item of items) {
    if (item.seriesName) {
      const seriesKey = norm(item.seriesName);
      if (!seriesMap.has(seriesKey)) {
        seriesMap.set(seriesKey, { name: item.seriesName, books: [] });
      }
      seriesMap.get(seriesKey).books.push(item);
    }
    for (const name of item.creators) {
      const key = norm(name) || 'unknown';
      if (!creatorMap.has(key)) creatorMap.set(key, { name, books: [] });
      creatorMap.get(key).books.push(item);
    }
  }

  const creators = [];
  let lookups = 0;
  for (const group of creatorMap.values()) {
    const unique = [...new Map(group.books.map((b) => [b.key, b])).values()];
    const row = {
      id: '',
      name: group.name,
      booksCount: unique.length,
      books: unique.map((b) => ({ title: b.title, catalogId: b.catalogId })),
      image: '',
      matched: false,
      alreadyAdded: false,
    };
    if (matchCatalog && lookups < LOOKUP_LIMIT) {
      lookups += 1;
      const hit = await matchCreator(group.name);
      if (hit) {
        row.id = hit.foreignId || hit.id || '';
        row.name = hit.name || row.name;
        row.image = hit.image || '';
        row.matched = true;
      }
    }
    row.alreadyAdded = !!ownedCreator(row);
    creators.push(row);
  }

  const series = [];
  for (const group of seriesMap.values()) {
    const unique = [...new Map(group.books.map((b) => [b.key, b])).values()];
    const row = {
      id: '',
      name: group.name,
      booksCount: unique.length,
      books: unique.map((b) => ({ title: b.title })),
      matched: false,
      alreadyAdded: false,
    };
    if (matchCatalog && lookups < LOOKUP_LIMIT) {
      lookups += 1;
      const hit = await matchSeries(group.name);
      if (hit) {
        row.id = hit.id || '';
        row.name = hit.name || row.name;
        row.matched = true;
      }
    }
    row.alreadyAdded = !!ownedSeries(row);
    series.push(row);
  }

  creators.sort((a, b) => a.name.localeCompare(b.name));
  series.sort((a, b) => a.name.localeCompare(b.name));
  const lib = ensureLibraryState();
  return {
    libraryDir: LIBRARY_DIR,
    fileCount: items.length,
    bookCount: new Set(items.map((i) => i.key)).size,
    empty: items.length === 0,
    wizardCompleted: !!lib.wizard.completed,
    offerWizard: items.length === 0 || !lib.wizard.completed,
    creators,
    series,
    ownedCreators: lib.creators,
    ownedSeries: lib.series,
  };
}

export async function libraryStatus() {
  const scan = await scanLibrary({ matchCatalog: false });
  return {
    libraryDir: scan.libraryDir,
    fileCount: scan.fileCount,
    bookCount: scan.bookCount,
    empty: scan.empty,
    wizardCompleted: scan.wizardCompleted,
    offerWizard: scan.offerWizard,
    ownedCreatorCount: scan.ownedCreators.length,
    ownedSeriesCount: scan.ownedSeries.length,
  };
}

function publicOwnedCreator(row) {
  return {
    id: row.id || '',
    name: row.name,
    booksCount: row.booksCount || 0,
    addedAt: row.addedAt,
    addedBy: row.addedBy || null,
  };
}

function publicOwnedSeries(row) {
  return {
    id: row.id || '',
    name: row.name,
    booksCount: row.booksCount || 0,
    addedAt: row.addedAt,
    addedBy: row.addedBy || null,
  };
}

export function ownedLibrary() {
  const lib = ensureLibraryState();
  return {
    wizard: { ...lib.wizard },
    creators: lib.creators.map(publicOwnedCreator),
    series: lib.series.map(publicOwnedSeries),
  };
}

async function recordCreator(user, item) {
  const lib = ensureLibraryState();
  let id = String(item.id || '');
  let name = String(item.name || '').trim();
  if (id && validAuthorId(id)) {
    try {
      const author = await getAuthor(id);
      name = author.name || name;
    } catch { /* keep the scanned name */ }
  } else if (name) {
    const hit = await matchCreator(name);
    if (hit) {
      id = hit.foreignId || hit.id || '';
      name = hit.name || name;
    }
  }
  if (!name) throw new UserError('invalid_author');
  const existing = ownedCreator({ id, name });
  const row = existing || { id, name, booksCount: 0, addedAt: new Date().toISOString(), addedBy: user.id };
  row.id = id || row.id;
  row.name = name;
  row.booksCount = Number(item.booksCount) || row.booksCount || 0;
  if (!existing) lib.creators.push(row);
  if (item.monitor && id && validAuthorId(id) && can(user, 'request')) {
    await watchAuthor(user, await getAuthor(id));
  }
  return publicOwnedCreator(row);
}

async function recordSeries(user, item) {
  const lib = ensureLibraryState();
  let id = String(item.id || '');
  let name = String(item.name || '').trim();
  if (id && validSeriesId(id)) {
    try {
      const series = await getSeries(id);
      name = series.name || name;
    } catch { /* keep the scanned name */ }
  } else if (name) {
    const hit = await matchSeries(name);
    if (hit) {
      id = hit.id || '';
      name = hit.name || name;
    }
  }
  if (!name) throw new UserError('invalid_series');
  const existing = ownedSeries({ id, name });
  const row = existing || { id, name, booksCount: 0, addedAt: new Date().toISOString(), addedBy: user.id };
  row.id = id || row.id;
  row.name = name;
  row.booksCount = Number(item.booksCount) || row.booksCount || 0;
  if (!existing) lib.series.push(row);
  if (item.monitor && id && validSeriesId(id) && can(user, 'request')) {
    await watchSeries(user, await getSeries(id));
  }
  return publicOwnedSeries(row);
}

export async function addOwned(user, body = {}) {
  ensureLibraryState();
  const addedCreators = [];
  const addedSeries = [];
  for (const item of body.creators || []) {
    if (item?.add === false) continue;
    addedCreators.push(await recordCreator(user, item));
  }
  for (const item of body.series || []) {
    if (item?.add === false) continue;
    addedSeries.push(await recordSeries(user, item));
  }
  await save.library();
  return { creators: addedCreators, series: addedSeries, owned: ownedLibrary() };
}

export async function finishWizard(user) {
  const lib = ensureLibraryState();
  lib.wizard = {
    completed: true,
    completedAt: new Date().toISOString(),
    completedBy: user.id,
  };
  await save.library();
  return ownedLibrary();
}
