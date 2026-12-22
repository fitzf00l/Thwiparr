// Newznab / Prowlarr search and ebook / audiobook release scoring
import { clientFor } from './downloads.mjs';
import { mediaOf, state } from './store.mjs';
import { cleanTitle, decodeXml, fetchJson, langName, log, norm, trimUrl, UserError, volumeOf, WORD_SEP } from './util.mjs';

function parseNewznab(xml) {
  const items = [];
  for (const m of xml.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
    const it = m[1];
    const tag = (t) => decodeXml((it.match(new RegExp(`<${t}[^>]*>([\\s\\S]*?)</${t}>`)) || [])[1]);
    const attrs = {};
    for (const a of it.matchAll(/<(?:newznab:|torznab:)?attr\s+name="([^"]+)"\s+value="([^"]*)"/g)) {
      attrs[a[1]] = attrs[a[1]] ? attrs[a[1]] + ',' + a[2] : a[2];
    }
    const enc = it.match(/<enclosure[^>]*url="([^"]+)"[^>]*(?:length="(\d+)")?/);
    items.push({
      title: tag('title'),
      guid: tag('guid') || tag('link'),
      link: decodeXml(enc?.[1] || tag('link')),
      size: Number(attrs.size || enc?.[2] || 0),
      cats: String(attrs.category || '').split(',').map(Number).filter(Boolean),
      pubDate: tag('pubDate'),
      seeders: attrs.seeders != null ? Number(attrs.seeders) || 0 : null,
    });
  }
  return items;
}

function apiUrl(ix, params) {
  const u = new URL(trimUrl(ix.url));
  if (!u.pathname.endsWith('/api')) u.pathname = u.pathname.replace(/\/?$/, '/api');
  for (const [k, v] of Object.entries({ ...params, apikey: ix.apiKey })) u.searchParams.set(k, v);
  return u;
}

async function query(ix, params) {
  let r;
  try { r = await fetch(apiUrl(ix, params), { signal: AbortSignal.timeout(30000) }); } catch { throw new UserError('indexer_unreachable', { name: ix.name }); }
  if (!r.ok) throw new UserError('indexer_error', { name: ix.name, status: r.status });
  const xml = await r.text();
  const err = xml.match(/<error[^>]*code="(\d+)"[^>]*description="([^"]+)"/);
  if (err) throw new UserError(err[1] === '100' ? 'indexer_bad_key' : 'indexer_error', { name: ix.name, status: err[2] });
  return xml;
}

export async function testIndexer(ix) {
  if (!ix.url || !ix.apiKey) throw new UserError('indexer_incomplete');
  const xml = await query(ix, { t: 'caps' });
  const cats = [...xml.matchAll(/<(?:sub)?cat(?:egory)?\s+id="(\d+)"\s+name="([^"]+)"/g)]
    .map((m) => ({ id: Number(m[1]), name: decodeXml(m[2]) }))
    .filter((c) => (c.id >= 7000 && c.id < 8000) || (c.id >= 3000 && c.id < 4000));
  await query(ix, { t: 'search', q: 'test', cat: ix.categories || '7020', limit: '1' });
  return { categories: cats };
}

function catsFor(conf, mediaType) {
  if (mediaOf(mediaType) === 'audiobook') return conf.audioCategories || '3030,3000';
  return conf.categories || '7020';
}

async function searchIndexer(ix, q, mediaType) {
  const xml = await query(ix, { t: 'search', q, cat: catsFor(ix, mediaType), limit: '100' });
  return parseNewznab(xml).map((r) => ({ ...r, indexer: ix.name, indexerId: ix.id, protocol: r.seeders != null ? 'torrent' : 'usenet' }));
}

export const prowlarrEnabled = (conf = state.settings.prowlarr) => !!conf && conf.enabled === true && !!(conf.url && conf.apiKey);
const prowlarrHeaders = (conf) => ({ 'X-Api-Key': conf.apiKey, Accept: 'application/json' });

export async function testProwlarr(conf) {
  if (!conf.url || !conf.apiKey) throw new UserError('prowlarr_incomplete');
  const base = trimUrl(conf.url);
  const status = await fetchJson(`${base}/api/v1/system/status`, { headers: prowlarrHeaders(conf) }, 10000)
    .catch((e) => { throw new UserError(e.status === 401 ? 'prowlarr_bad_key' : 'prowlarr_unreachable', { url: base }); });
  const ix = await fetchJson(`${base}/api/v1/indexer`, { headers: prowlarrHeaders(conf) }, 10000).catch(() => []);
  return { version: status.version, indexers: (ix || []).filter((i) => i.enable).map((i) => ({ name: i.name, protocol: i.protocol })) };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function prowlarrGuid(r) {
  if (r.guid && !UUID.test(r.guid)) return r.guid;
  return `prowlarr:${r.indexerId}:${r.infoHash || ''}:${r.title || ''}:${Number(r.size) || 0}`;
}

async function searchProwlarr(q, mediaType) {
  const conf = state.settings.prowlarr;
  const u = new URL(`${trimUrl(conf.url)}/api/v1/search`);
  u.searchParams.set('query', q);
  u.searchParams.set('type', 'search');
  u.searchParams.set('limit', '100');
  for (const c of String(catsFor(conf, mediaType)).split(',').map((x) => x.trim()).filter(Boolean)) u.searchParams.append('categories', c);
  const list = await fetchJson(u, { headers: prowlarrHeaders(conf) }, 150000)
    .catch((e) => {
      if (e?.name === 'TimeoutError') throw new UserError('prowlarr_timeout', { url: conf.url });
      throw new UserError(e.status === 401 ? 'prowlarr_bad_key' : 'prowlarr_unreachable', { url: conf.url });
    });
  return (Array.isArray(list) ? list : []).map((r) => ({
    title: r.title || '',
    guid: prowlarrGuid(r),
    link: r.downloadUrl || r.magnetUrl || '',
    size: Number(r.size) || 0,
    cats: (r.categories || []).map((c) => c.id),
    pubDate: r.publishDate || '',
    indexer: r.indexer ? `${r.indexer} (Prowlarr)` : 'Prowlarr',
    indexerId: `prowlarr:${r.indexerId}`,
    protocol: r.protocol === 'torrent' ? 'torrent' : 'usenet',
    seeders: r.protocol === 'torrent' && r.seeders != null && r.seeders !== '' ? Number(r.seeders) || 0 : null,
  })).filter((r) => r.link);
}

const STOPWORDS = new Set(['the', 'a', 'an', 'and', 'of', 'to', 'in', 'on', 'der', 'die', 'das', 'und', 'ein', 'eine']);
const noApos = (t) => String(t || '').replace(/(\w)['’`ʼ](\w)/g, '$1$2');
const LANG_TOKENS = {
  german: ['german', 'deutsch', 'ger', 'deu'],
  english: ['english', 'eng'],
  french: ['french', 'francais', 'fre', 'fra'],
  italian: ['italian', 'ita'],
  spanish: ['spanish', 'espanol', 'spa'],
  japanese: ['japanese', 'jpn'],
  dutch: ['dutch', 'nederlands', 'nld'],
  polish: ['polish', 'pol'],
  russian: ['russian', 'rus'],
  portuguese: ['portuguese', 'brazilian'],
  swedish: ['swedish', 'swe'],
  turkish: ['turkish', 'tur'],
};
const EBOOK_FORMATS = [
  { id: 'epub', re: /\bepub\b/i, rank: 40 },
  { id: 'azw3', re: /\bazw3\b/i, rank: 32 },
  { id: 'azw', re: /\bazw\b/i, rank: 24 },
  { id: 'mobi', re: /\bmobi\b/i, rank: 22 },
  { id: 'fb2', re: /\bfb2\b/i, rank: 16 },
  { id: 'pdf', re: /\bpdf\b/i, rank: 10 },
];
const AUDIO_FORMATS = [
  { id: 'm4b', re: /\bm4b\b/i, rank: 40 },
  { id: 'm4a', re: /\bm4a\b/i, rank: 28 },
  { id: 'mp3', re: /\bmp3\b/i, rank: 24 },
  { id: 'flac', re: /\bflac\b/i, rank: 20 },
  { id: 'opus', re: /\bopus\b/i, rank: 16 },
  { id: 'ogg', re: /\bogg\b/i, rank: 14 },
  { id: 'aac', re: /\baac\b/i, rank: 12 },
];

function titleHit(title, words) {
  const titleWords = norm(noApos(title)).split(' ').filter((w) => w.length > 1);
  return titleWords.filter((w) => words.has(w)).length / Math.max(1, titleWords.length);
}

export function detectFormat(name, mediaType = 'ebook') {
  const list = mediaOf(mediaType) === 'audiobook' ? AUDIO_FORMATS : EBOOK_FORMATS;
  return list.find((f) => f.re.test(name))?.id || '';
}

export function scoreRelease(book, rel) {
  const mediaType = mediaOf(book.mediaType);
  const n = norm(noApos(rel.title));
  const words = new Set(n.split(' '));
  const hit = titleHit(cleanTitle(book.title), words);
  const minus = [];
  const plus = [];
  let s = Math.round(hit * 60);
  if (hit < 0.75) minus.push('title_mismatch');

  const wantVol = volumeOf(book.title);
  const relVol = wantVol == null ? null : volumeOf(rel.title);
  if (relVol != null && relVol !== wantVol) { s -= 50; minus.push('wrong_volume'); }

  const authWords = (book.authors || []).flatMap((x) => norm(x).split(' ')).filter((w) => w.length > 2);
  const authorHit = authWords.some((w) => words.has(w));
  if (authorHit) { s += 20; plus.push('author'); }
  const bookWords = norm(noApos(cleanTitle(book.title))).split(' ').filter((w) => w.length > 1 && !STOPWORDS.has(w));
  const shortTitle = bookWords.length <= 2;
  const authorMissing = authWords.length > 0 && !authorHit && (shortTitle || state.settings.general.requireAuthor === true);
  if (authorMissing) { s -= 20; minus.push('author_missing'); }

  const noise = new Set([
    ...STOPWORDS, ...authWords, ...Object.values(LANG_TOKENS).flat(),
    'epub', 'azw3', 'azw', 'mobi', 'pdf', 'fb2', 'retail', 'ebook', 'kindle', 'digital',
    'm4b', 'm4a', 'mp3', 'flac', 'ogg', 'opus', 'aac', 'audiobook', 'audible', 'audio',
    'deluxe', 'edition', 'illustrated', 'unabridged', 'abridged', 'anniversary', 'reissue', 'reprint',
    'narrated', 'narrator', 'read', 'by',
  ]);
  const extra = n.split(' ').filter((w) => w.length > 2 && !noise.has(w) && !bookWords.includes(w) && !/^\d+$/.test(w));
  if (shortTitle && extra.length) { s -= 35; minus.push('extra_title'); }

  const isbn = String(book.isbn || '').replace(/[^\dXx]/g, '');
  if (isbn && String(rel.title).replace(/[^\dXx]/g, '').includes(isbn)) { s += 25; plus.push('isbn'); }

  const ebookFmt = EBOOK_FORMATS.find((f) => f.re.test(rel.title))?.id || '';
  const audioFmt = AUDIO_FORMATS.find((f) => f.re.test(rel.title))?.id || '';
  const fmt = mediaType === 'audiobook' ? audioFmt : ebookFmt;
  if (mediaType === 'audiobook' && ebookFmt && !audioFmt) { s -= 40; minus.push('wrong_media'); }
  if (mediaType === 'ebook' && audioFmt && !ebookFmt) { s -= 40; minus.push('wrong_media'); }

  const preferred = mediaType === 'audiobook'
    ? (state.settings.general.preferredAudioFormats || ['m4b', 'm4a', 'mp3', 'flac'])
    : (state.settings.general.preferredFormats || ['epub', 'azw3', 'mobi', 'pdf']);
  if (fmt) {
    const idx = preferred.indexOf(fmt);
    if (idx === 0) { s += 18; plus.push('format'); }
    else if (idx > 0) { s += Math.max(4, 14 - idx * 3); plus.push('format'); }
    else { s -= 8; minus.push('format'); }
  }

  if (mediaType === 'audiobook') {
    if (/\b(audiobook|audible)\b/i.test(rel.title)) { s += 8; plus.push('audiobook'); }
    if (/\bunabridged\b/i.test(rel.title)) { s += 10; plus.push('unabridged'); }
    else if (/\babridged\b/i.test(rel.title)) { s -= 20; minus.push('abridged'); }
  } else {
    if (/\bretail\b/i.test(rel.title)) { s += 8; plus.push('retail'); }
    if (/\b(scan|ocr|scanned)\b/i.test(rel.title) && fmt === 'pdf') { s -= 12; minus.push('scan'); }
  }

  const bookLang = langName(book.language || state.settings.general.contentLanguage || 'english');
  const named = Object.keys(LANG_TOKENS).filter((l) => LANG_TOKENS[l].some((t) => words.has(t)));
  if (named.includes(bookLang)) { s += 10; plus.push('language'); }
  else if (named.some((l) => l !== bookLang)) { s -= 50; minus.push('wrong_language'); }

  if (rel.size) {
    const mb = rel.size / 1048576;
    if (mediaType === 'audiobook') {
      if (mb < 5) { s -= 30; minus.push('too_small'); }
      else if (mb > 8000) { s -= 8; minus.push('too_large'); }
    } else if (mb < 0.04) { s -= 30; minus.push('too_small'); }
    else if (fmt !== 'pdf' && mb > 80) { s -= 8; minus.push('too_large'); }
  }
  if (rel.protocol === 'torrent' && rel.seeders === 0) { s -= 40; minus.push('no_seeders'); }
  if (!clientFor(rel.protocol || 'usenet')) minus.push('no_client');

  const ok = hit >= 0.75 && s >= 50 && !minus.includes('wrong_language') && !minus.includes('wrong_volume')
    && !minus.includes('no_seeders') && !minus.includes('no_client') && !authorMissing && !minus.includes('extra_title')
    && !minus.includes('wrong_media');
  return { score: s, ok, minus, plus, format: fmt };
}

const ownIndexers = () => (state.settings.indexers || []).filter((i) => i.enabled && i.url && i.apiKey);

export async function findReleases(book, term = '') {
  const mediaType = mediaOf(book.mediaType);
  const scored = { ...book, mediaType };
  const indexers = ownIndexers();
  const useProwlarr = prowlarrEnabled();
  if (!indexers.length && !useProwlarr) throw new UserError('indexer_not_configured');
  const queries = [];
  if (term) queries.push(term);
  else {
    if (book.isbn) queries.push(String(book.isbn).replace(/[^\dXx]/g, ''));
    const author = (book.authors || [])[0] || '';
    queries.push(`${author} ${cleanTitle(book.title)}`.trim());
    queries.push(cleanTitle(book.title));
    if (mediaType === 'audiobook') queries.push(`${author} ${cleanTitle(book.title)} audiobook`.trim());
  }
  const seen = new Set();
  const found = [];
  const errors = [];
  for (const q of [...new Set(queries.filter(Boolean))]) {
    const jobs = [
      ...indexers.map((ix) => searchIndexer(ix, q, mediaType).catch((e) => { errors.push(e.message); return []; })),
      ...(useProwlarr ? [searchProwlarr(q, mediaType).catch((e) => { errors.push(e.message); return []; })] : []),
    ];
    for (const list of await Promise.all(jobs)) {
      for (const r of list) {
        const key = r.guid || r.link;
        if (seen.has(key)) continue;
        seen.add(key);
        found.push({ ...r, ...scoreRelease(scored, r) });
      }
    }
    if (found.some((r) => r.ok) && !term) break;
  }
  found.sort((a, b) => b.ok - a.ok || b.score - a.score || (b.seeders ?? 0) - (a.seeders ?? 0));
  log(`Search "${book.title}" (${mediaType}): ${found.length} releases, ${found.filter((r) => r.ok).length} automatic`);
  if (!found.length && errors.length) throw new UserError('indexer_error', { name: errors[0] });
  return found.slice(0, 50);
}
