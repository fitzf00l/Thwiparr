// Scan the comic library folder, match creators and series, and record titles the user already owns
import { can } from './auth.mjs';
import {
  canMatchSeries, catalogId, getAuthor, getSeries, matchAuthors, matchSeries as findSeries, validAuthorId, validSeriesId,
} from './catalog.mjs';
import { diskCache } from './disk-cache.mjs';
import { libraryIndex, peekLibraryIndex, refreshLibraryIndex, stripYear } from './library-index.mjs';
import { watchAuthor, watchSeries } from './requests.mjs';
import { LIBRARY_DIR, save, state } from './store.mjs';
import { background, logWarn, norm, UserError } from './util.mjs';

const LOOKUP_LIMIT = { creators: 30, series: 40 };
const DAY = 24 * 60 * 60e3;
const matches = diskCache('matches', { max: 20000 });
const STOP_CODES = new Set(['comicvine_rate_limited', 'comicvine_bad_key', 'comicvine_unreachable', 'comicvine_not_configured']);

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

const matchKey = (kind, name) => `${catalogId()}:${kind}:${norm(name)}`;
const matchFresh = (hit) => Date.now() - hit.at < (hit.value ? 30 : 7) * DAY;

function storedMatch(kind, name) {
  const hit = matches.get(matchKey(kind, name));
  return hit || null;
}

function storedById(kind, id) {
  const prefix = `${catalogId()}:${kind}:`;
  for (const [key, hit] of matches.entries()) if (key.startsWith(prefix) && hit.value?.id === id) return hit.value;
  return null;
}

async function lookup(kind, name) {
  if (kind === 'creators') {
    const hits = await matchAuthors(name);
    const hit = hits.find((x) => norm(x.name) === norm(name)) || hits.find((x) => namesClose(x.name, name));
    return hit ? { id: hit.foreignId || hit.id || '', name: hit.name || name, image: hit.image || '' } : null;
  }
  const hits = await findSeries(name);
  const exact = hits.filter((x) => norm(x.name) === norm(name)).sort((x, y) => (y.booksCount || 0) - (x.booksCount || 0));
  const hit = exact[0] || hits.find((x) => namesClose(x.name, name));
  return hit ? { id: hit.id || '', name: hit.name || name, image: '' } : null;
}

function matchable(kind) {
  return kind === 'creators' || canMatchSeries();
}

function applyMatch(row, value) {
  if (!value) {
    if (row.matched) Object.assign(row, { id: '', name: row.folderName, matched: false, ...('image' in row ? { image: '' } : {}) });
    return;
  }
  row.id = value.id || '';
  row.name = value.name || row.name;
  if ('image' in row) row.image = value.image || '';
  row.matched = true;
}

function ownedLookup(list) {
  const byId = new Map();
  const byToken = new Map();
  for (const row of list) {
    if (row.id) byId.set(row.id, row);
    for (const token of norm(stripYear(row.name) || row.name).split(' ')) {
      if (!token) continue;
      if (!byToken.has(token)) byToken.set(token, []);
      byToken.get(token).push(row);
    }
  }
  return (item) => {
    if (item.id && byId.has(item.id)) return byId.get(item.id);
    for (const token of norm(stripYear(item.name) || item.name).split(' ')) {
      const hit = byToken.get(token)?.find((row) => namesClose(row.name, item.name));
      if (hit) return hit;
    }
    return undefined;
  };
}

const findOwned = (list, item) => list.find((row) => (item.id && row.id === item.id) || namesClose(row.name, item.name));
const ownedCreator = (creator) => findOwned(ensureLibraryState().creators, creator);
const ownedSeries = (series) => findOwned(ensureLibraryState().series, series);

function groupRows(index) {
  const groups = { creators: new Map(), series: new Map() };
  const add = (map, key, name, item) => {
    let group = map.get(key);
    if (!group) map.set(key, (group = { key, name, books: new Map() }));
    if (!group.books.has(item.key)) group.books.set(item.key, item);
  };
  for (const item of index.items) {
    if (item.seriesName) add(groups.series, norm(item.seriesName), item.seriesName, item);
    for (const name of item.creators) add(groups.creators, norm(name) || 'unknown', name, item);
  }
  const rows = (kind) => [...groups[kind].values()].map((group) => {
    const books = [...group.books.values()];
    const row = {
      key: group.key,
      folderName: group.name,
      id: '',
      name: group.name,
      booksCount: books.length,
      ...(kind === 'creators' ? { image: '' } : {}),
      matched: false,
      alreadyAdded: false,
    };
    return row;
  }).sort((a, b) => a.name.localeCompare(b.name));
  return { creators: rows('creators'), series: rows('series') };
}

function markOwned(kind, row) {
  row.alreadyAdded = !!(kind === 'creators' ? ownedCreator(row) : ownedSeries(row));
}

function scanResult(index, rows, matching) {
  const lib = ensureLibraryState();
  return {
    libraryDir: LIBRARY_DIR,
    fileCount: index.fileCount,
    bookCount: index.bookCount,
    empty: index.fileCount === 0,
    wizardCompleted: !!lib.wizard.completed,
    offerWizard: index.fileCount === 0 || !lib.wizard.completed,
    creators: rows.creators,
    series: rows.series,
    ownedCreators: lib.creators,
    ownedSeries: lib.series,
    matching,
  };
}

const idle = () => ({ state: 'idle', revision: 0, done: 0, total: 0, error: null });

function applyStored(rows, useMatches = true) {
  const lib = ensureLibraryState();
  for (const kind of ['creators', 'series']) {
    const owned = ownedLookup(lib[kind]);
    for (const row of rows[kind]) {
      if (useMatches && matchable(kind)) applyMatch(row, storedMatch(kind, row.folderName)?.value);
      row.alreadyAdded = !!owned(row);
    }
  }
}

function pendingLookups(rows, limit = Infinity) {
  const todo = [];
  for (const kind of ['creators', 'series']) {
    if (!matchable(kind)) continue;
    const missing = [];
    const stale = [];
    for (const row of rows[kind]) {
      const hit = storedMatch(kind, row.folderName);
      if (!hit) missing.push({ kind, row });
      else if (!matchFresh(hit)) stale.push({ kind, row });
    }
    todo.push(...[...missing, ...stale].slice(0, LOOKUP_LIMIT[kind]));
  }
  return todo.slice(0, limit);
}

async function runLookups(todo, matching, signal) {
  for (const { kind, row } of todo) {
    if (signal?.aborted) break;
    try {
      const value = await matches.fill(matchKey(kind, row.folderName), () => lookup(kind, row.folderName));
      applyMatch(row, value);
      markOwned(kind, row);
    } catch (e) {
      if (e.code === 'cancelled' || signal?.aborted) break;
      logWarn(`Library ${kind === 'creators' ? 'creator' : 'series'} match:`, e.code || e.message);
      if (STOP_CODES.has(e.code)) {
        matching.error = e.code;
        break;
      }
    }
    matching.done += 1;
    matching.revision += 1;
  }
  matching.state = signal?.aborted ? 'cancelled' : 'done';
}

export async function scanLibrary({ matchCatalog = true } = {}) {
  const [index] = await Promise.all([refreshLibraryIndex(), matches.load()]);
  const rows = groupRows(index);
  const matching = idle();
  if (matchCatalog) {
    applyStored(rows);
    const todo = pendingLookups(rows, 40);
    Object.assign(matching, { state: 'running', total: todo.length });
    await runLookups(todo, matching);
  } else {
    applyStored(rows, false);
  }
  return scanResult(index, rows, matching);
}

let job = null;
let starting = null;

function jobView() {
  if (!job) return { matching: idle() };
  return scanResult(job.index, job.rows, { ...job.matching });
}

function planJob(current, index) {
  current.index = index;
  current.rows = groupRows(index);
  applyStored(current.rows);
  const todo = pendingLookups(current.rows);
  current.matching.total = todo.length;
  return todo;
}

export function startScan() {
  if (job?.matching.state === 'running') return Promise.resolve(jobView());
  starting ||= (async () => {
    try {
      const [index] = await Promise.all([libraryIndex(), matches.load()]);
      const controller = new AbortController();
      const matching = { state: 'running', revision: 0, done: 0, total: 0, error: null };
      const current = { matching, controller };
      const todo = planJob(current, index);
      const stale = Date.now() - index.at > 30e3;
      job = current;
      if (!todo.length && !stale) {
        matching.state = 'done';
        return jobView();
      }
      current.finished = background(async () => {
        let work = todo;
        if (stale) {
          const fresh = await refreshLibraryIndex();
          if (controller.signal.aborted) return;
          work = planJob(current, fresh);
          matching.revision += 1;
        }
        await runLookups(work, matching, controller.signal);
        matching.revision += 1;
      }, { signal: controller.signal })
        .catch((e) => Object.assign(matching, { state: 'done', error: e.code || 'library_scan_failed' }));
      return jobView();
    } finally {
      starting = null;
    }
  })();
  return starting;
}

export const scanProgress = () => jobView();

export async function cancelScan() {
  if (starting) await starting.catch(() => {});
  if (job?.matching.state === 'running') {
    job.matching.state = 'cancelled';
    job.matching.revision += 1;
    job.controller.abort();
  }
  return { matching: job ? { ...job.matching } : idle() };
}

export const scanFinished = () => job?.finished || Promise.resolve();

function statusOf(index) {
  const lib = ensureLibraryState();
  const wizardCompleted = !!lib.wizard.completed;
  return {
    libraryDir: LIBRARY_DIR,
    fileCount: index ? index.fileCount : null,
    bookCount: index ? index.bookCount : null,
    empty: index ? index.fileCount === 0 : null,
    indexing: !index,
    wizardCompleted,
    offerWizard: index ? index.fileCount === 0 || !wizardCompleted : !wizardCompleted,
    ownedCreatorCount: lib.creators.length,
    ownedSeriesCount: lib.series.length,
  };
}

export function libraryStatus() {
  return statusOf(peekLibraryIndex());
}

export async function libraryCounts() {
  return statusOf(await libraryIndex());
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

const later = [];
let laterRunning = null;

function matchLater(kind, row) {
  if (!matchable(kind) || later.length >= LOOKUP_LIMIT[kind]) return;
  later.push({ kind, row });
  laterRunning ||= background(async () => {
    while (later.length) {
      const next = later.shift();
      if (next.row.id) continue;
      try {
        const hit = storedMatch(next.kind, next.row.name);
        const value = hit ? hit.value : await matches.fill(matchKey(next.kind, next.row.name), () => lookup(next.kind, next.row.name));
        if (value?.id && !next.row.id) {
          next.row.id = value.id;
          next.row.name = value.name || next.row.name;
          await save.library();
        }
      } catch (e) {
        if (STOP_CODES.has(e.code)) {
          later.length = 0;
          break;
        }
      }
    }
  }).finally(() => { laterRunning = null; });
}

async function resolveOwned(kind, item) {
  const valid = kind === 'creators' ? validAuthorId : validSeriesId;
  let id = valid(item.id) ? String(item.id) : '';
  let name = String(item.name || '').trim();
  const source = String(item.folderName || name).trim();
  const hit = source ? storedMatch(kind, source) : null;
  if (id) {
    const known = hit?.value?.id === id ? hit.value : storedById(kind, id);
    if (known) name = known.name || name;
    else if (!name) {
      const found = kind === 'creators' ? await getAuthor(id) : await getSeries(id);
      name = found.name || name;
    }
    return { id, name, pending: false };
  }
  if (hit) {
    if (hit.value) ({ id, name } = { id: hit.value.id || '', name: hit.value.name || name });
    return { id, name, pending: false };
  }
  return { id: '', name, pending: true };
}

async function recordCreator(user, item) {
  const lib = ensureLibraryState();
  const { id, name, pending } = await resolveOwned('creators', item);
  if (!name) throw new UserError('invalid_author');
  const existing = ownedCreator({ id, name });
  const row = existing || { id, name, booksCount: 0, addedAt: new Date().toISOString(), addedBy: user.id };
  row.id = id || row.id;
  row.name = name;
  row.booksCount = Number(item.booksCount) || row.booksCount || 0;
  if (!existing) lib.creators.push(row);
  if (pending && !row.id) matchLater('creators', row);
  if (item.monitor && id && validAuthorId(id) && can(user, 'request')) {
    await watchAuthor(user, { foreignId: id, name });
  }
  return publicOwnedCreator(row);
}

async function recordSeries(user, item) {
  const lib = ensureLibraryState();
  const { id, name, pending } = await resolveOwned('series', item);
  if (!name) throw new UserError('invalid_series');
  const existing = ownedSeries({ id, name });
  const row = existing || { id, name, booksCount: 0, addedAt: new Date().toISOString(), addedBy: user.id };
  row.id = id || row.id;
  row.name = name;
  row.booksCount = Number(item.booksCount) || row.booksCount || 0;
  if (!existing) lib.series.push(row);
  if (pending && !row.id) matchLater('series', row);
  if (item.monitor && id && validSeriesId(id) && can(user, 'request')) {
    await watchSeries(user, { id, name });
  }
  return publicOwnedSeries(row);
}

export async function addOwned(user, body = {}) {
  ensureLibraryState();
  await matches.load();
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
