// Request lifecycle: approve, download, import into the comic library folder
import fs from 'node:fs/promises';
import fss from 'node:fs';
import path from 'node:path';
import { applyEdition, authorBooks, getBook, seriesBooks } from './catalog.mjs';
import { backendEnabled, comicsBackend, fulfillInManager, managerAvailability, managerIssueState } from './mylar.mjs';
import { clientStatus, startClientDownload } from './downloads.mjs';
import { findReleases } from './indexers.mjs';
import { currentTemplate, folderParts, libraryPath } from './naming.mjs';
import { notify } from './notify.mjs';
import { LIBRARY_DIR, mediaOf, save, state } from './store.mjs';
import { can } from './auth.mjs';
import { cleanTitle, firstAuthor, log, logWarn, norm, randomId, safeName, UserError } from './util.mjs';

export const ACTIVE = ['downloading', 'processing'];
const COMIC_EXT = new Set(['.cbz', '.cbr', '.cb7', '.pdf']);
const COMIC_RANK = { '.cbz': 5, '.cbr': 4, '.cb7': 3, '.pdf': 1 };

const reqMedia = () => 'comic';
const sameMedia = (r, bookId) => r.bookId === bookId;

export function publicRequest(r) {
  const u = state.users.find((x) => x.id === r.requestedBy);
  const a = state.users.find((x) => x.id === r.decidedBy);
  return {
    id: r.id, bookId: r.bookId, mediaType: reqMedia(r), status: r.status, progress: r.progress || 0, eta: r.eta || '',
    message: r.message || null, createdAt: r.createdAt, updatedAt: r.updatedAt,
    stalled: r.status === 'downloading' && !!r.stalled,
    release: r.release ? { title: r.release.title, size: r.release.size, indexer: r.release.indexer, protocol: r.release.protocol || 'usenet', format: r.release.format || '' } : null,
    book: r.book,
    requestedBy: u ? { id: u.id, username: u.username } : null,
    decidedBy: a ? { id: a.id, username: a.username } : null,
  };
}

async function walkLibrary(dir, exts, out = []) {
  let entries = [];
  try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) await walkLibrary(p, exts, out);
    else if (exts.has(path.extname(e.name).toLowerCase())) out.push(p);
  }
  return out;
}

function itemFromPath(root, p) {
  const rel = path.relative(root, p);
  const parts = rel.split(path.sep);
  const fileTitle = path.basename(p, path.extname(p));
  const series = parts.length >= 2 ? parts[0] : '';
  return {
    path: p,
    key: norm(cleanTitle(String(fileTitle).replace(/\s*\(\d{4}\)\s*$/, ''))),
    series: norm(series),
    author: norm(firstAuthor(series)),
    title: fileTitle,
    authorName: series,
    mediaType: 'comic',
  };
}

let libraryCache = { at: 0, comic: [] };
async function libraryItems() {
  if (Date.now() - libraryCache.at < 30e3) return libraryCache;
  const files = await walkLibrary(LIBRARY_DIR, COMIC_EXT);
  libraryCache = { at: Date.now(), comic: files.map((p) => itemFromPath(LIBRARY_DIR, p)) };
  return libraryCache;
}

function inLibrary(items, book) {
  const key = norm(cleanTitle(book.title));
  const series = norm(book.series?.title || '');
  return items.some((i) => {
    const titleHit = i.key === key || i.key.includes(key) || key.includes(i.key);
    if (!titleHit) return false;
    if (series && i.series && series !== i.series && !i.series.includes(series) && !series.includes(i.series)) return false;
    return true;
  });
}

function requestStatus(bookId) {
  const req = state.requests.find((r) => sameMedia(r, bookId) && r.status !== 'declined');
  if (!req) return null;
  return { state: req.status, progress: req.progress || 0, requestId: req.id };
}

export async function statusResolver() {
  const items = await libraryItems();
  return (book) => {
    const comic = inLibrary(items.comic, book) ? { state: 'available' } : requestStatus(book.id);
    if (!comic) return null;
    return {
      state: comic.state,
      progress: comic.progress || 0,
      requestId: comic.requestId,
      comic,
    };
  };
}

export async function bookFor(id) {
  return getBook(id);
}

function touch(r, patch) {
  Object.assign(r, patch, { updatedAt: new Date().toISOString() });
}

let grabChain = Promise.resolve();
function enqueueGrab(req) {
  grabChain = grabChain.then(() => grab(req)).catch((e) => fail(req, e));
}

async function createRequestForBook(user, book, { quiet = false, queued = false } = {}) {
  const media = mediaOf();
  const full = { ...book, mediaType: media };
  const st = await statusResolver();
  const existing = st(full);
  const remote = backendEnabled() ? await managerAvailability(full) : null;
  if (existing?.comic?.state === 'available' || remote?.comic) throw new UserError('already_available');
  if (state.requests.some((r) => sameMedia(r, full.id) && !['declined', 'failed'].includes(r.status))) throw new UserError('already_requested');
  const req = {
    id: randomId(5), bookId: full.id, book: full, editionId: full.editionId || '', mediaType: media,
    status: can(user, 'autoApprove') ? 'searching' : 'pending',
    requestedBy: user.id, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
  };
  state.requests.push(req);
  await save.requests();
  if (!quiet && req.status === 'pending') await notify('pending', { title: full.title, body: `${user.username} requested ${full.title}`, cover: full.cover });
  if (req.status === 'searching') {
    if (queued) enqueueGrab(req);
    else queueMicrotask(() => grab(req).catch((e) => fail(req, e)));
  }
  return req;
}

export async function createRequest(user, bookId, editionId) {
  if (!can(user, 'request')) throw new UserError('forbidden', {}, 403);
  const book = applyEdition(await bookFor(bookId), editionId);
  return createRequestForBook(user, book);
}

export async function createBulkRequests(user, books) {
  if (!can(user, 'request')) throw new UserError('forbidden', {}, 403);
  const created = [];
  const skipped = [];
  for (const book of books || []) {
    try {
      created.push(await createRequestForBook(user, book, { quiet: true, queued: true }));
    } catch (e) {
      if (e.code === 'already_available' || e.code === 'already_requested') skipped.push({ bookId: book.id, mediaType: 'comic', reason: e.code });
      else throw e;
    }
  }
  if (created.length) {
    const pending = created.filter((r) => r.status === 'pending').length;
    await notify(pending ? 'pending' : 'approved', {
      title: created[0].book.title,
      body: `${user.username} requested ${created.length} issue${created.length === 1 ? '' : 's'}`,
      cover: created[0].book.cover,
    });
  }
  return { created: created.length, skipped: skipped.length, requests: created.map(publicRequest) };
}

export async function requestAuthorBooks(user, authorId) {
  const books = await authorBooks(authorId, { limit: 200 });
  if (!books.length) throw new UserError('invalid_author');
  return createBulkRequests(user, books);
}

export async function requestSeriesBooks(user, seriesId) {
  const books = await seriesBooks(seriesId, { limit: 80 });
  if (!books.length) throw new UserError('invalid_series');
  return createBulkRequests(user, books);
}

export function publicWatch(w) {
  const u = state.users.find((x) => x.id === w.requestedBy);
  return {
    id: w.id, authorId: w.authorId || '', seriesId: w.seriesId || '',
    authorName: w.authorName || w.seriesName || '', seriesName: w.seriesName || '',
    kind: w.kind || (w.seriesId ? 'series' : 'creator'),
    mediaTypes: ['comic'],
    createdAt: w.createdAt, lastCheck: w.lastCheck || null, knownCount: (w.knownBookIds || []).length,
    requestedBy: u ? { id: u.id, username: u.username } : null,
  };
}

async function knownIssues(watch) {
  if (watch.kind === 'series' || watch.seriesId) return seriesBooks(watch.seriesId, { limit: 80 });
  return authorBooks(watch.authorId, { limit: 200 });
}

export async function watchAuthor(user, author) {
  if (!can(user, 'request')) throw new UserError('forbidden', {}, 403);
  const existing = state.watches.find((w) => w.authorId === author.foreignId && w.requestedBy === user.id);
  const books = await authorBooks(author.foreignId, { limit: 200 });
  if (existing) {
    existing.authorName = author.name;
    existing.knownBookIds = [...new Set([...(existing.knownBookIds || []), ...books.map((b) => b.id)])];
    existing.updatedAt = new Date().toISOString();
    await save.watches();
    return publicWatch(existing);
  }
  const watch = {
    id: randomId(5), kind: 'creator', authorId: author.foreignId, authorName: author.name,
    requestedBy: user.id, createdAt: new Date().toISOString(), knownBookIds: books.map((b) => b.id), lastCheck: Date.now(),
  };
  state.watches.push(watch);
  await save.watches();
  return publicWatch(watch);
}

export async function watchSeries(user, series) {
  if (!can(user, 'request')) throw new UserError('forbidden', {}, 403);
  const existing = state.watches.find((w) => w.seriesId === series.id && w.requestedBy === user.id);
  const books = await seriesBooks(series.id, { limit: 80 });
  if (existing) {
    existing.seriesName = series.name;
    existing.knownBookIds = [...new Set([...(existing.knownBookIds || []), ...books.map((b) => b.id)])];
    existing.updatedAt = new Date().toISOString();
    await save.watches();
    return publicWatch(existing);
  }
  const watch = {
    id: randomId(5), kind: 'series', seriesId: series.id, seriesName: series.name, authorName: series.name,
    requestedBy: user.id, createdAt: new Date().toISOString(), knownBookIds: books.map((b) => b.id), lastCheck: Date.now(),
  };
  state.watches.push(watch);
  await save.watches();
  return publicWatch(watch);
}

export async function unwatchAuthor(user, id) {
  const watch = state.watches.find((w) => w.id === id || w.authorId === id || w.seriesId === id);
  if (!watch) throw new UserError('not_found', {}, 404);
  if (watch.requestedBy !== user.id && user.role !== 'admin') throw new UserError('forbidden', {}, 403);
  state.watches = state.watches.filter((w) => w.id !== watch.id);
  await save.watches();
  return { ok: true };
}

let watching = false;
export async function pollWatches() {
  if (watching) return;
  watching = true;
  try {
    for (const watch of state.watches) {
      const user = state.users.find((u) => u.id === watch.requestedBy && !u.disabled);
      if (!user || !can(user, 'request')) continue;
      const label = watch.seriesName || watch.authorName;
      try {
        const books = await knownIssues(watch);
        const known = new Set(watch.knownBookIds || []);
        const fresh = books.filter((b) => !known.has(b.id));
        if (fresh.length) {
          await createBulkRequests(user, fresh);
          log(`Watch ${label}: ${fresh.length} new issue${fresh.length === 1 ? '' : 's'}`);
        }
        watch.knownBookIds = [...new Set([...(watch.knownBookIds || []), ...books.map((b) => b.id)])];
        watch.lastCheck = Date.now();
        await save.watches();
      } catch (e) {
        logWarn(`Watch ${label}:`, e.code || e.message);
      }
    }
  } finally {
    watching = false;
  }
}

export async function createManualRequest(user, body) {
  if (!can(user, 'request')) throw new UserError('forbidden', {}, 403);
  const title = String(body.title || '').trim();
  const writer = String(body.author || body.writer || '').trim();
  const series = String(body.series || '').trim();
  const issue = String(body.issue || '').trim();
  if (!title && !(series && issue)) throw new UserError('invalid_request');
  const book = {
    id: `manual-${randomId(4)}`,
    title: title || `${series} #${issue}`,
    authors: writer ? [writer] : [],
    writers: writer ? [writer] : [],
    artists: body.artist ? [String(body.artist).trim()] : [],
    isbn: String(body.isbn || '').trim(),
    language: body.language || state.settings.general.contentLanguage,
    cover: '', description: '', editions: [], manual: true, mediaType: 'comic',
    series: series ? { title: series, seq: issue } : null,
    issue, publisher: String(body.publisher || '').trim(), volume: String(body.volume || '').trim(),
  };
  const req = {
    id: randomId(5), bookId: book.id, book, mediaType: 'comic', status: can(user, 'autoApprove') ? 'searching' : 'pending',
    requestedBy: user.id, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), manual: true,
  };
  state.requests.push(req);
  await save.requests();
  if (req.status === 'searching') queueMicrotask(() => grab(req).catch((e) => fail(req, e)));
  return req;
}

export async function searchManual(user, body) {
  if (!can(user, 'manageRequests') && !can(user, 'request')) throw new UserError('forbidden', {}, 403);
  const book = {
    title: body.title || `${body.series || ''} #${body.issue || ''}`.trim(),
    authors: body.author || body.writer ? [body.author || body.writer] : [],
    writers: body.writer || body.author ? [body.writer || body.author] : [],
    isbn: body.isbn || '', language: body.language, mediaType: 'comic',
    series: body.series ? { title: body.series, seq: body.issue || '' } : null,
    issue: body.issue || '', publisher: body.publisher || '',
  };
  const rel = await findReleases(book, body.q || '');
  return rel.map(({ link, ...r }) => r);
}

async function fail(req, e) {
  touch(req, { status: 'failed', message: { code: e.code || 'failed', params: e.params || { message: e.message } } });
  await save.requests();
  logWarn(`Request ${req.book.title} failed:`, e.code || e.message);
  await notify('failed', { title: req.book.title, body: e.message || e.code, cover: req.book.cover });
}

async function grabBackend(req) {
  const app = comicsBackend();
  touch(req, { status: 'searching', progress: 0, message: null });
  await save.requests();
  const result = await fulfillInManager(req.book, app);
  const tracked = { app: result.app, issueId: result.issueId, volumeId: result.volumeId };
  req.manager = tracked;
  if (result.app === 'mylar') req.mylar = { issueId: result.issueId, volumeId: result.volumeId };
  const name = result.app === 'issuarr' ? 'Issuarr' : 'Mylar';
  if (result.available) {
    touch(req, { status: 'available', progress: 100, message: null });
    await save.requests();
    await notify('available', { title: req.book.title, body: `${req.book.title} is ready to read`, cover: req.book.cover });
    log(`${name} already has ${req.book.title}`);
    return req;
  }
  touch(req, { status: 'searching', lastSearch: Date.now(), message: null });
  await save.requests();
  log(`Sent ${req.book.title} to ${name} as issue ${result.issueId}`);
  return req;
}

function trackedManager(req) {
  if (req.manager?.issueId) return req.manager;
  if (req.mylar?.issueId) return { app: 'mylar', issueId: req.mylar.issueId, volumeId: req.mylar.volumeId };
  return null;
}

async function grab(req, guid) {
  if (backendEnabled() && !guid) return grabBackend(req);
  touch(req, { status: 'searching', progress: 0, message: null });
  await save.requests();
  const book = { ...req.book, mediaType: 'comic' };
  const releases = await findReleases(book, req.searchTerm || '');
  const pick = guid ? releases.find((r) => r.guid === guid) : releases.find((r) => r.ok);
  if (!pick) {
    touch(req, { status: 'not_found', message: { code: 'not_found' }, lastSearch: Date.now() });
    await save.requests();
    return req;
  }
  const download = await startClientDownload(req, pick);
  touch(req, {
    status: 'downloading', progress: 0, download, lastProgressAt: Date.now(), stalled: false,
    release: { title: pick.title, size: pick.size, indexer: pick.indexer, protocol: pick.protocol, format: pick.format, guid: pick.guid },
  });
  await save.requests();
  log(`Downloading ${req.book.title} from ${pick.indexer}: ${pick.title}`);
  return req;
}

export async function approveRequest(user, id, guid) {
  const req = state.requests.find((r) => r.id === id);
  if (!req) throw new UserError('not_found', {}, 404);
  if (req.status !== 'pending' && req.status !== 'not_found' && req.status !== 'failed') throw new UserError('invalid_request');
  req.decidedBy = user.id;
  await notify('approved', { title: req.book.title, body: `${user.username} approved ${req.book.title}`, cover: req.book.cover });
  await grab(req, guid);
  return req;
}

export async function declineRequest(user, id) {
  const req = state.requests.find((r) => r.id === id);
  if (!req) throw new UserError('not_found', {}, 404);
  touch(req, { status: 'declined', decidedBy: user.id });
  await save.requests();
  await notify('declined', { title: req.book.title, body: `${req.book.title} was declined`, cover: req.book.cover });
  return req;
}

export async function requestWithRelease(user, bookId, guid, q) {
  let req = state.requests.find((r) => sameMedia(r, bookId) && r.status !== 'declined');
  if (!req) {
    const book = { ...(await bookFor(bookId)), mediaType: 'comic' };
    req = {
      id: randomId(5), bookId: book.id, book, mediaType: 'comic', status: 'searching', searchTerm: q || '',
      requestedBy: user.id, decidedBy: user.id, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    };
    state.requests.push(req);
  } else {
    req.searchTerm = q || req.searchTerm || '';
    req.decidedBy = user.id;
  }
  await grab(req, guid);
  return req;
}

async function collectFiles(root, exts) {
  const st = await fs.stat(root).catch(() => null);
  if (!st) return [];
  if (st.isFile()) return exts.has(path.extname(root).toLowerCase()) ? [root] : [];
  const out = [];
  const walk = async (dir) => {
    for (const e of await fs.readdir(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) await walk(p);
      else if (exts.has(path.extname(e.name).toLowerCase())) out.push(p);
    }
  };
  await walk(root);
  return out;
}

async function placeFile(src, dest, keep) {
  await fs.mkdir(path.dirname(dest), { recursive: true });
  if (keep) {
    try { await fs.link(src, dest); return; } catch { /* copy below */ }
    await fs.copyFile(src, dest);
    return;
  }
  try { await fs.rename(src, dest); } catch {
    await fs.copyFile(src, dest);
    await fs.unlink(src).catch(() => {});
  }
}

async function writeSidecar(dir, book, user) {
  const meta = {
    title: book.title, series: book.series?.title || '', issue: book.issue || book.series?.seq || '',
    volume: book.volume || '', publisher: book.publisher || '',
    writers: book.writers || book.authors || [], artists: book.artists || [],
    authors: book.authors || [], isbn: book.isbn || '', language: book.language || '',
    year: book.year || '', description: book.description || '', subjects: book.subjects || [],
    catalogId: book.manual ? '' : book.id,
    openLibraryId: String(book.id || '').startsWith('OL') ? book.id : '',
    comicvineId: String(book.id || '').startsWith('CVI') ? book.id : '',
    mediaType: 'comic',
    requestedBy: user?.username || '',
  };
  await fs.writeFile(path.join(dir, 'metadata.json'), JSON.stringify(meta, null, 2));
  if (book.cover) {
    try {
      const r = await fetch(book.cover, { signal: AbortSignal.timeout(15000) });
      if (r.ok) await fs.writeFile(path.join(dir, 'cover.jpg'), Buffer.from(await r.arrayBuffer()));
    } catch { /* cover is optional */ }
  }
}

async function importComic(req, src, keep) {
  const files = await collectFiles(src, COMIC_EXT);
  if (!files.length) throw new UserError('no_comic_files');
  files.sort((a, b) => (COMIC_RANK[path.extname(b).toLowerCase()] || 0) - (COMIC_RANK[path.extname(a).toLowerCase()] || 0));
  const best = files[0];
  const destDir = libraryPath(LIBRARY_DIR, folderParts(currentTemplate(state.settings), req.book));
  const ext = path.extname(best).toLowerCase();
  const dest = path.join(destDir, `${safeName(cleanTitle(req.book.title) || req.book.title)}${ext}`);
  if (fss.existsSync(dest)) {
    logWarn(`${dest} already exists, keeping the library copy`);
  } else {
    await placeFile(best, dest, keep);
  }
  return dest;
}

async function importDownload(req, src, keep) {
  touch(req, { status: 'processing', progress: 100 });
  await save.requests();
  const dest = await importComic(req, src, keep);
  const destDir = libraryPath(LIBRARY_DIR, folderParts(currentTemplate(state.settings), req.book));
  const user = state.users.find((u) => u.id === req.requestedBy);
  await writeSidecar(destDir, req.book, user);
  libraryCache.at = 0;
  touch(req, { status: 'available', path: dest, message: null });
  await save.requests();
  await notify('available', { title: req.book.title, body: `${req.book.title} is ready to read`, cover: req.book.cover });
  log(`Imported comic ${req.book.title} → ${dest}`);
}

export async function poll() {
  const stallMs = (Number(state.settings.general.stallHours) || 6) * 3600e3;
  for (const req of state.requests.filter((r) => trackedManager(r) && ['searching', 'downloading', 'processing'].includes(r.status))) {
    const tracked = trackedManager(req);
    const name = tracked.app === 'issuarr' ? 'Issuarr' : 'Mylar';
    try {
      const st = await managerIssueState(tracked.issueId, tracked.app);
      if (st.state === 'available') {
        libraryCache.at = 0;
        touch(req, { status: 'available', progress: 100, message: null, release: st.release || req.release || null });
        await save.requests();
        await notify('available', { title: req.book.title, body: `${req.book.title} is ready to read`, cover: req.book.cover });
      } else if (st.state === 'failed') {
        await fail(req, { code: 'failed', message: st.message || `${name} download failed` });
      } else if (st.state !== req.status || (st.progress || 0) !== (req.progress || 0)) {
        touch(req, { status: st.state, progress: st.progress || 0, eta: st.eta || '', release: st.release || req.release || null });
        await save.requests();
      }
    } catch (e) {
      logWarn(`${name} poll ${req.book.title}:`, e.params?.message || e.code || e.message);
    }
  }
  for (const req of state.requests.filter((r) => r.status === 'downloading' && r.download)) {
    try {
      const st = await clientStatus(req.download);
      if (st.state === 'downloading') {
        const progressed = (st.progress || 0) > (req.progress || 0);
        touch(req, { progress: st.progress || 0, eta: st.eta || '', lastProgressAt: progressed ? Date.now() : req.lastProgressAt });
        if (!req.stalled && Date.now() - (req.lastProgressAt || Date.now()) > stallMs) {
          req.stalled = true;
          await notify('stalled', { title: req.book.title, body: `${req.book.title} has stalled`, cover: req.book.cover });
        }
        await save.requests();
      } else if (st.state === 'done') {
        await importDownload(req, st.path, !!st.keep);
      } else if (st.state === 'failed' || st.state === 'missing') {
        await fail(req, { code: st.state, message: st.message || st.state });
      }
    } catch (e) {
      logWarn(`Poll ${req.book.title}:`, e.message);
    }
  }
  if (state.watches.some((w) => Date.now() - (w.lastCheck || 0) > 30 * 60e3)) {
    pollWatches().catch((e) => logWarn('Watches:', e.message));
  }
  const retryH = Number(state.settings.general.retryHours) || 0;
  if (retryH > 0) {
    for (const req of state.requests.filter((r) => r.status === 'not_found' || (backendEnabled() && trackedManager(r) && r.status === 'searching'))) {
      if (Date.now() - (req.lastSearch || 0) < retryH * 3600e3) continue;
      grab(req).catch((e) => fail(req, e));
    }
  }
}
