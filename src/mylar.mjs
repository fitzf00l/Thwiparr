// Mylar3 library client: add a series, queue an issue, and follow download status
import { state } from './store.mjs';
import { cached, logWarn, trimUrl, uncache, UserError } from './util.mjs';

export const mylarEnabled = (conf = state.settings?.mylar) =>
  !!conf && conf.enabled === true && !!(conf.url && conf.apiKey);

export function comicvineIssueId(bookId) {
  const m = String(bookId || '').match(/^CVI(\d+)$/i);
  return m ? m[1] : '';
}

export function comicvineVolumeId(seriesId) {
  const m = String(seriesId || '').match(/^CVV(\d+)$/i);
  return m ? m[1] : '';
}

function unwrap(data) {
  if (data == null) return data;
  if (typeof data === 'string') {
    const text = data.trim();
    if (text === 'OK') return { ok: true };
    try { return unwrap(JSON.parse(text)); } catch { return { message: text }; }
  }
  if (data.success === false) {
    throw new UserError('mylar_error', { message: data.error?.message || data.error || 'Mylar returned an error' });
  }
  if (data.success === true && data.data !== undefined) return data.data;
  return data;
}

async function mylarFetch(conf, cmd, params = {}, timeout = 20000) {
  const base = trimUrl(conf.url);
  const u = new URL(`${base}/api`);
  u.searchParams.set('cmd', cmd);
  u.searchParams.set('apikey', conf.apiKey);
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== '') u.searchParams.set(k, String(v));
  let r;
  try {
    r = await fetch(u, {
      headers: { 'X-Api-Key': conf.apiKey, Accept: 'application/json' },
      signal: AbortSignal.timeout(timeout),
    });
  } catch {
    throw new UserError('mylar_unreachable', { url: base });
  }
  if (r.status === 401 || r.status === 403) throw new UserError('mylar_bad_key');
  const text = await r.text();
  if (!r.ok) throw new UserError('mylar_error', { message: text.slice(0, 200) || `${base} responded ${r.status}` }, r.status >= 500 ? 502 : 400);
  return unwrap(text);
}

function confOf(conf = state.settings?.mylar) {
  if (!conf?.url || !conf?.apiKey) throw new UserError('mylar_incomplete');
  return conf;
}

export async function testMylar(conf) {
  const c = confOf({ ...state.settings?.mylar, ...conf, apiKey: conf?.apiKey || state.settings?.mylar?.apiKey });
  const version = await mylarFetch(c, 'getVersion', {}, 10000);
  const current = version?.current_version || version?.latest_version || version?.install_type || '';
  return { version: String(current || ''), appName: 'Mylar' };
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

export async function mylarAvailability(book, conf = state.settings?.mylar) {
  if (!mylarEnabled(conf) || !book) return { comic: false };
  const issueId = comicvineIssueId(book.id);
  if (!issueId) return { comic: false };
  try {
    return await cached(`mylar:avail:${trimUrl(conf.url)}:${issueId}`, 60e3, async () => {
      const info = await mylarFetch(conf, 'getIssueInfo', { id: issueId }, 15000).catch(() => null);
      const row = issueRows(info)[0];
      return { comic: downloaded(row) };
    });
  } catch (e) {
    logWarn('Mylar availability:', e.params?.message || e.code || e.message);
    return { comic: false };
  }
}

async function waitForSeries(conf, volumeId) {
  for (let i = 0; i < 10; i++) {
    const comic = await mylarFetch(conf, 'getComic', { id: volumeId }, 20000).catch(() => null);
    if (comic && (comic.comic || comic.issues || comic.ComicName)) return comic;
    await new Promise((r) => setTimeout(r, 1500));
  }
  return null;
}

export async function fulfillInMylar(book, conf = state.settings?.mylar) {
  const c = confOf(conf);
  const issueId = comicvineIssueId(book?.id);
  const volumeId = comicvineVolumeId(book?.series?.id);
  if (!issueId || !volumeId) throw new UserError('mylar_not_found');
  const existing = await mylarFetch(c, 'getIssueInfo', { id: issueId }, 15000).catch(() => null);
  const row = issueRows(existing)[0];
  if (downloaded(row)) return { issueId, volumeId, available: true, title: book.title };
  await mylarFetch(c, 'addComic', { id: volumeId }, 30000).catch((e) => {
    if (!/already|exists/i.test(e.params?.message || e.message || '')) throw e;
  });
  await waitForSeries(c, volumeId);
  await mylarFetch(c, 'queueIssue', { id: issueId }, 20000);
  uncache('mylar:');
  const after = issueRows(await mylarFetch(c, 'getIssueInfo', { id: issueId }, 15000).catch(() => null))[0];
  return { issueId, volumeId, available: downloaded(after), title: book.title };
}

export async function mylarIssueState(issueId, conf = state.settings?.mylar) {
  const c = confOf(conf);
  const info = await mylarFetch(c, 'getIssueInfo', { id: issueId }, 15000);
  const row = issueRows(info)[0] || {};
  if (downloaded(row)) return { state: 'available', progress: 100, issue: row };
  const status = String(row.Status || row.status || '');
  if (/fail|error/i.test(status)) return { state: 'failed', progress: 0, message: status, issue: row };
  if (/snatch|download/i.test(status)) return { state: 'downloading', progress: 0, issue: row };
  return { state: 'searching', progress: 0, issue: row };
}
