// Mylar3 / Issuarr library client: add a series, queue an issue, and follow download status
import { state } from './store.mjs';
import { cached, logWarn, trimUrl, uncache, UserError } from './util.mjs';

const APPS = {
  mylar: { name: 'Mylar', conf: () => state.settings?.mylar, putKeyInQuery: true },
  issuarr: { name: 'Issuarr', conf: () => state.settings?.issuarr, putKeyInQuery: false },
};

const appOf = (app) => APPS[app] || APPS.mylar;
const code = (app, suffix) => `${appOf(app) === APPS.issuarr ? 'issuarr' : 'mylar'}_${suffix}`;

export const managerEnabled = (conf) =>
  !!conf && conf.enabled === true && !!(conf.url && conf.apiKey);

export const mylarEnabled = (conf = state.settings?.mylar) => managerEnabled(conf);
export const issuarrEnabled = (conf = state.settings?.issuarr) => managerEnabled(conf);

export function comicsBackend(settings = state.settings) {
  const choice = settings?.general?.comicsBackend;
  if (choice === 'indexers') return null;
  if (choice === 'issuarr') return issuarrEnabled(settings?.issuarr) ? 'issuarr' : null;
  if (choice === 'mylar') return mylarEnabled(settings?.mylar) ? 'mylar' : null;
  if (mylarEnabled(settings?.mylar)) return 'mylar';
  if (issuarrEnabled(settings?.issuarr)) return 'issuarr';
  return null;
}

export const backendEnabled = (settings = state.settings) => !!comicsBackend(settings);

export function comicvineIssueId(bookId) {
  const m = String(bookId || '').match(/^CVI(\d+)$/i);
  return m ? m[1] : '';
}

export function comicvineVolumeId(seriesId) {
  const m = String(seriesId || '').match(/^CVV(\d+)$/i);
  return m ? m[1] : '';
}

function unwrap(data, app) {
  if (data == null) return data;
  if (typeof data === 'string') {
    const text = data.trim();
    if (text === 'OK') return { ok: true };
    try { return unwrap(JSON.parse(text), app); } catch { return { message: text }; }
  }
  if (data.success === false) {
    throw new UserError(code(app, 'error'), { message: data.error?.message || data.error || `${appOf(app).name} returned an error` });
  }
  if (data.success === true && data.data !== undefined) return data.data;
  return data;
}

async function managerFetch(app, conf, cmd, params = {}, timeout = 20000) {
  const spec = appOf(app);
  const base = trimUrl(conf.url);
  const u = new URL(`${base}/api`);
  u.searchParams.set('cmd', cmd);
  if (spec.putKeyInQuery) u.searchParams.set('apikey', conf.apiKey);
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== '') u.searchParams.set(k, String(v));
  let r;
  try {
    r = await fetch(u, {
      headers: { 'X-Api-Key': conf.apiKey, Accept: 'application/json' },
      signal: AbortSignal.timeout(timeout),
    });
  } catch {
    throw new UserError(code(app, 'unreachable'), { url: base });
  }
  if (r.status === 401 || r.status === 403) throw new UserError(code(app, 'bad_key'));
  const text = await r.text();
  if (!r.ok) throw new UserError(code(app, 'error'), { message: text.slice(0, 200) || `${base} responded ${r.status}` }, r.status >= 500 ? 502 : 400);
  try {
    return unwrap(text, app);
  } catch (e) {
    if (e instanceof UserError) throw e;
    throw new UserError(code(app, 'error'), { message: `${spec.name} returned an unreadable response` });
  }
}

function confOf(app, conf = appOf(app).conf()) {
  if (!conf?.url || !conf?.apiKey) throw new UserError(code(app, 'incomplete'));
  return conf;
}

export async function testManager(app, conf) {
  const stored = appOf(app).conf() || {};
  const c = confOf(app, { ...stored, ...conf, apiKey: conf?.apiKey || stored.apiKey });
  let parsed;
  try { parsed = new URL(trimUrl(c.url)); } catch { throw new UserError(code(app, 'unreachable'), { url: trimUrl(c.url) }); }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new UserError(code(app, 'unreachable'), { url: trimUrl(c.url) });
  const version = await managerFetch(app, c, 'getVersion', {}, 10000);
  const current = version?.current_version || version?.latest_version || version?.install_type || '';
  return { version: String(current || ''), appName: appOf(app).name };
}

export async function testMylar(conf) {
  return testManager('mylar', conf);
}

export async function testIssuarr(conf) {
  return testManager('issuarr', conf);
}

function issueRows(payload) {
  if (Array.isArray(payload)) return payload;
  if (Array.isArray(payload?.issues)) return payload.issues;
  if (Array.isArray(payload?.data)) return payload.data;
  if (payload && typeof payload === 'object' && (payload.IssueID || payload.Issue_Number || payload.Status)) return [payload];
  return [];
}

function downloaded(row) {
  const status = String(row?.Status || row?.status || '');
  return /downloaded|archived/i.test(status) || !!(row?.Location || row?.location);
}

export async function managerAvailability(book, app = comicsBackend(), conf = app ? appOf(app).conf() : null) {
  if (!app || !managerEnabled(conf) || !book) return { comic: false };
  const issueId = comicvineIssueId(book.id);
  if (!issueId) return { comic: false };
  try {
    return await cached(`${app}:avail:${trimUrl(conf.url)}:${issueId}`, 60e3, async () => {
      const info = await managerFetch(app, conf, 'getIssueInfo', { id: issueId }, 15000).catch(() => null);
      const row = issueRows(info)[0];
      return { comic: downloaded(row) };
    });
  } catch (e) {
    logWarn(`${appOf(app).name} availability:`, e.params?.message || e.code || e.message);
    return { comic: false };
  }
}

export async function mylarAvailability(book, conf = state.settings?.mylar) {
  if (!mylarEnabled(conf) || !book) return { comic: false };
  return managerAvailability(book, 'mylar', conf);
}

async function waitForSeries(app, conf, volumeId) {
  for (let i = 0; i < 10; i++) {
    const comic = await managerFetch(app, conf, 'getComic', { id: volumeId }, 20000).catch(() => null);
    if (comic && (comic.comic || comic.issues || comic.ComicName)) return comic;
    await new Promise((r) => setTimeout(r, 1500));
  }
  return null;
}

export async function fulfillInManager(book, app = comicsBackend(), conf = app ? appOf(app).conf() : null) {
  if (!app) throw new UserError('mylar_incomplete');
  conf = confOf(app, conf);
  const issueId = comicvineIssueId(book?.id);
  const volumeId = comicvineVolumeId(book?.series?.id);
  if (!issueId || !volumeId) throw new UserError(code(app, 'not_found'));
  const existing = await managerFetch(app, conf, 'getIssueInfo', { id: issueId }, 15000).catch(() => null);
  const row = issueRows(existing)[0];
  if (downloaded(row)) return { app, issueId, volumeId, available: true, title: book.title };
  await managerFetch(app, conf, 'addComic', { id: volumeId }, 30000).catch((e) => {
    if (!/already|exists/i.test(e.params?.message || e.message || '')) throw e;
  });
  await waitForSeries(app, conf, volumeId);
  await managerFetch(app, conf, 'queueIssue', { id: issueId }, 20000);
  uncache(`${app}:`);
  const after = issueRows(await managerFetch(app, conf, 'getIssueInfo', { id: issueId }, 15000).catch(() => null))[0];
  return { app, issueId, volumeId, available: downloaded(after), title: book.title };
}

export async function fulfillInMylar(book, conf = state.settings?.mylar) {
  return fulfillInManager(book, 'mylar', conf);
}

export async function managerIssueState(issueId, app, conf = appOf(app).conf()) {
  conf = confOf(app, conf);
  const info = await managerFetch(app, conf, 'getIssueInfo', { id: issueId }, 15000);
  const row = issueRows(info)[0] || {};
  if (downloaded(row)) return { state: 'available', progress: 100, issue: row };
  const status = String(row.Status || row.status || '');
  if (/fail|error/i.test(status)) return { state: 'failed', progress: 0, message: status, issue: row };
  if (/snatch|download/i.test(status)) return { state: 'downloading', progress: 0, issue: row };
  return { state: 'searching', progress: 0, issue: row };
}

export async function mylarIssueState(issueId, conf = state.settings?.mylar) {
  return managerIssueState(issueId, 'mylar', conf);
}
