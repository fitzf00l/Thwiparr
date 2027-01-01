// Catalog facade: Comic Vine when configured, otherwise Open Library comics
import crypto from 'node:crypto';
import { state } from './store.mjs';
import { cached, fetchJson, isBackground, langName, priorityQueue, stripHtml } from './util.mjs';
import * as comicvine from './comicvine.mjs';

export const validBookId = (id) => /^(OL\d+W|CVI\d+)$/.test(String(id || ''));
export const validAuthorId = (id) => /^(OL\d+A|CVP\d+)$/.test(String(id || ''));
export const validSeriesId = (id) => /^CVV\d+$/.test(String(id || ''));
export const catalogName = () => (comicvine.comicvineEnabled() ? 'Comic Vine' : 'Open Library');
export const GENRES = comicvine.GENRES;
export const catalogId = () => (comicvine.comicvineEnabled()
  ? `cv-${crypto.createHash('sha256').update(String(state.settings.comicvine.apiKey).trim()).digest('hex').slice(0, 10)}`
  : 'ol');

const DATE_BOUND = /^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?$/;
const readFilter = (input, key) => (input && typeof input.get === 'function' ? input.get(key) : input?.[key]);

function normalizeBound(value, edge) {
  const match = String(value || '').trim().match(DATE_BOUND);
  if (!match) return '';
  const year = match[1];
  if (!match[2]) return edge === 'start' ? `${year}-01-01` : `${year}-12-31`;
  const month = match[2];
  if (!match[3]) {
    if (edge === 'start') return `${year}-${month}-01`;
    const last = new Date(Date.UTC(Number(year), Number(month), 0)).getUTCDate();
    return `${year}-${month}-${String(last).padStart(2, '0')}`;
  }
  return `${year}-${month}-${match[3]}`;
}

export function parseDiscoverFilters(input = {}) {
  let from = normalizeBound(readFilter(input, 'from') || readFilter(input, 'yearFrom'), 'start');
  let to = normalizeBound(readFilter(input, 'to') || readFilter(input, 'yearTo'), 'end');
  if (from && to && from > to) [from, to] = [to, from];
  return {
    from,
    to,
    publisher: String(readFilter(input, 'publisher') || '').trim().slice(0, 80),
    genre: String(readFilter(input, 'genre') || '').trim().toLowerCase().replace(/\s+/g, '_').slice(0, 60),
  };
}

export function discoverFiltersActive(filters = {}) {
  return !!(filters.from || filters.to || filters.publisher || filters.genre);
}

export function discoverFilterKey(filters = {}) {
  if (!discoverFiltersActive(filters)) return '';
  return [filters.from || '', filters.to || '', String(filters.publisher || '').toLowerCase(), filters.genre || ''].join('|');
}

function itemDateBounds(item) {
  const cover = String(item?.coverDate || '').slice(0, 10);
  if (/^\d{4}-\d{2}-\d{2}$/.test(cover)) return { start: cover, end: cover };
  const year = String(item?.year || '').match(/\d{4}/)?.[0];
  return year ? { start: `${year}-01-01`, end: `${year}-12-31` } : null;
}

function itemPublishers(item) {
  return [item?.publisher, ...(item?.publishers || [])].map((name) => String(name || '').trim()).filter(Boolean);
}

function itemMatchesGenre(item, genre, rowId) {
  if (!genre) return true;
  if (rowId && rowId === genre) return true;
  const want = genre.replace(/_/g, ' ');
  const labels = [...(item?.subjects || []), item?.genre].map((label) => String(label || '').toLowerCase()).filter(Boolean);
  if (!labels.length) return rowId === 'recent' || rowId === 'comics' || rowId === 'trending';
  return labels.some((label) => label === want || label === genre || label.includes(want));
}

export function filterCatalogItems(items, filters = {}, { rowId } = {}) {
  if (!discoverFiltersActive(filters)) return items || [];
  const publisher = String(filters.publisher || '').toLowerCase();
  return (items || []).filter((item) => {
    const bounds = itemDateBounds(item);
    if ((filters.from || filters.to) && !bounds) return false;
    if (filters.from && bounds.end < filters.from) return false;
    if (filters.to && bounds.start > filters.to) return false;
    if (publisher && !itemPublishers(item).some((name) => name.toLowerCase().includes(publisher))) return false;
    return itemMatchesGenre(item, filters.genre, rowId);
  });
}

export function coverDateFilter(filters = {}) {
  if (!filters.from && !filters.to) return '';
  return `cover_date:${filters.from || '1900-01-01'}|${filters.to || '2100-12-31'}`;
}

const OL = 'https://openlibrary.org';
const UA = { 'User-Agent': 'Thwiparr/0.1 (comic request manager; +https://openlibrary.org)' };
const SEARCH_FIELDS = 'key,title,author_name,author_key,cover_i,first_publish_year,isbn,language,series_name,series_position,number_of_pages_median,subject,publisher';

const ROW_FIELDS = 'key,title,author_name,author_key,cover_i,first_publish_year,series_name,series_position,publisher,subject';

const workId = (key) => String(key || '').replace(/^\/works\//, '').replace(/\/$/, '');
const coverUrl = (id, size = 'M') => (id ? `https://covers.openlibrary.org/b/id/${id}-${size}.jpg` : '');
const comicish = (subjects, title) => /comic|graphic novel|manga|superhero/i.test(`${(subjects || []).join(' ')} ${title || ''}`);

function fromSearchDoc(d) {
  const id = workId(d.key);
  const seriesTitle = d.series_name?.[0] || '';
  const seq = d.series_position?.[0] || '';
  return {
    id,
    title: d.title || 'Untitled',
    authors: d.author_name || [],
    authorKeys: d.author_key || [],
    authorIds: (d.author_key || []).map((k) => String(k).replace(/^\/authors\//, '')),
    writers: d.author_name || [],
    artists: [],
    cover: coverUrl(d.cover_i),
    year: d.first_publish_year || null,
    isbn: (d.isbn || [])[0] || '',
    languages: (d.language || []).map(langName),
    series: seriesTitle ? { title: seriesTitle, seq } : null,
    issue: seq || '',
    volume: '',
    publisher: (d.publisher || [])[0] || '',
    pages: d.number_of_pages_median || null,
    subjects: (d.subject || []).slice(0, 8),
  };
}

function fromSubjectWork(w) {
  return {
    id: workId(w.key),
    title: w.title || 'Untitled',
    authors: (w.authors || []).map((a) => a.name).filter(Boolean),
    authorIds: (w.authors || []).map((a) => String(a.key || '').replace(/^\/authors\//, '')),
    writers: (w.authors || []).map((a) => a.name).filter(Boolean),
    artists: [],
    cover: coverUrl(w.cover_id),
    year: w.first_publish_year || null,
    isbn: '',
    languages: [],
    series: null,
    issue: '',
    volume: '',
    publisher: '',
    pages: null,
    subjects: [],
  };
}

const olBackground = priorityQueue({ gap: 300 });
function olFetch(url) {
  const run = () => fetchJson(url, { headers: UA }, 20000);
  return isBackground() ? olBackground(run) : run();
}

async function ol(path) {
  return olFetch(`${OL}${path}`);
}

export async function searchCatalog(q, { limit = 24 } = {}) {
  if (comicvine.comicvineEnabled()) return comicvine.searchCatalog(q, { limit });
  const query = String(q || '').trim();
  if (!query) return [];
  return cached(`search:${query.toLowerCase()}:${limit}`, 10 * 60e3, async () => {
    const isbn = query.replace(/[-\s]/g, '');
    const url = /^\d{9}[\dXx]$|^\d{13}$/.test(isbn)
      ? `${OL}/search.json?isbn=${encodeURIComponent(isbn)}&limit=${limit}&fields=${SEARCH_FIELDS}`
      : `${OL}/search.json?q=${encodeURIComponent(`${query} subject:comics`)}&limit=${Math.min(40, limit * 2)}&fields=${SEARCH_FIELDS}`;
    const d = await olFetch(url);
    const docs = (d.docs || []).map(fromSearchDoc).filter((b) => /^OL\d+W$/.test(b.id));
    const comics = docs.filter((b) => comicish(b.subjects, b.title));
    return (comics.length ? comics : docs).slice(0, limit);
  });
}

function openLibraryQuery(subject, filters = {}) {
  const id = String(subject || '').trim().toLowerCase().replace(/\s+/g, '_');
  let q = `subject:comics ${id.replace(/_/g, ' ')}`;
  if (filters.from || filters.to) {
    q += ` first_publish_year:[${(filters.from || '0').slice(0, 4)} TO ${(filters.to || '9999').slice(0, 4)}]`;
  }
  if (filters.publisher) q += ` publisher:${filters.publisher}`;
  return q;
}

export async function subjectBooks(subject, { limit = 18, filters } = {}) {
  if (comicvine.comicvineEnabled()) return comicvine.subjectBooks(subject, { limit, filters });
  const id = String(subject || '').trim().toLowerCase().replace(/\s+/g, '_');
  if (!id) return [];
  const parsed = parseDiscoverFilters(filters || {});
  const filterKey = discoverFilterKey(parsed);
  return cached(`subject:${id}:${limit}:${filterKey}`, 30 * 60e3, async () => {
    const q = openLibraryQuery(id, parsed);
    const d = await olFetch(`${OL}/search.json?q=${encodeURIComponent(q)}&limit=${limit}&fields=${ROW_FIELDS}`);
    const items = (d.docs || []).map(fromSearchDoc).filter((b) => /^OL\d+W$/.test(b.id));
    if (items.length) return items;
    if (discoverFiltersActive(parsed)) return [];
    const fallback = await ol(`/subjects/comics.json?limit=${limit}`);
    return (fallback.works || []).map(fromSubjectWork).filter((b) => b.id);
  });
}

export async function trendingBooks({ limit = 18, filters } = {}) {
  if (comicvine.comicvineEnabled()) return comicvine.trendingBooks({ limit, filters });
  return subjectBooks('comics', { limit, filters });
}

export function discoverPlan(genres, filters = {}) {
  const first = comicvine.comicvineEnabled() ? { id: 'recent', title: 'Recent issues' } : { id: 'comics', title: 'Comics' };
  const rows = [first];
  const wanted = filters.genre ? [filters.genre] : (genres || []);
  for (const g of wanted) {
    if (rows.some((r) => r.id === g)) continue;
    const meta = GENRES.find((x) => x.id === g);
    rows.push({ id: g, title: meta?.name || String(g).replace(/_/g, ' ') });
  }
  return rows;
}

export async function discoverRow(id, limit = 18, filters = {}) {
  const parsed = parseDiscoverFilters(filters);
  const items = id === 'recent' || id === 'comics'
    ? await trendingBooks({ limit, filters: parsed })
    : await subjectBooks(id, { limit, filters: parsed });
  return filterCatalogItems(items, parsed, { rowId: id }).slice(0, limit);
}

export async function discoverRows(genres, limit = 18, filters = {}) {
  const rows = [];
  for (const row of discoverPlan(genres, filters)) {
    try {
      const items = await discoverRow(row.id, limit, filters);
      if (items.length || row.id === 'comics') rows.push({ ...row, items });
    } catch (e) {
      if (row.id === 'comics') throw e;
    }
  }
  return rows;
}

const descText = (d) => (typeof d === 'string' ? d : d?.value || '');

async function authorName(key) {
  const id = String(key || '').replace(/^\/authors\//, '');
  if (!id) return '';
  return cached(`author:${id}`, 24 * 60 * 60e3, async () => {
    const a = await ol(`/authors/${id}.json`).catch(() => null);
    return a?.name || '';
  });
}

function editionLang(ed) {
  const key = ed.languages?.[0]?.key || '';
  return langName(key.replace(/^\/languages\//, ''));
}

export async function getBook(id) {
  if (/^CVI\d+$/i.test(String(id || ''))) return comicvine.getBook(id);
  const workKey = workId(id);
  if (!/^OL\d+W$/.test(workKey)) throw Object.assign(new Error('invalid_book'), { code: 'invalid_book' });
  return cached(`book:${workKey}`, 30 * 60e3, async () => {
    const work = await ol(`/works/${workKey}.json`);
    const authors = [];
    const authorIds = [];
    for (const a of work.authors || []) {
      const key = String(a.author?.key || '').replace(/^\/authors\//, '');
      const name = await authorName(a.author?.key);
      if (name) authors.push(name);
      if (/^OL\d+A$/.test(key)) authorIds.push(key);
    }
    const editionsRaw = await ol(`/works/${workKey}/editions.json?limit=40`).catch(() => ({ entries: [] }));
    const editions = (editionsRaw.entries || []).map((ed) => ({
      id: String(ed.key || '').replace(/^\/books\//, ''),
      title: ed.title || work.title,
      language: editionLang(ed),
      format: ed.physical_format || '',
      comic: /comic|graphic|manga/i.test(`${ed.physical_format || ''} ${ed.title || ''}`) || true,
      isbn: (ed.isbn_13 || ed.isbn_10 || [])[0] || '',
      publisher: (ed.publishers || [])[0] || '',
      year: String(ed.publish_date || '').match(/\d{4}/)?.[0] || '',
      pages: ed.number_of_pages || null,
      cover: coverUrl(ed.covers?.[0], 'L'),
    }));
    const want = langName(state.settings?.general?.contentLanguage || 'english');
    const langScore = (e) => (e.language === want ? 4 : e.language === 'english' ? 2 : 0) + (e.isbn ? 1 : 0);
    editions.sort((a, b) => langScore(b) - langScore(a));
    const pick = editions[0] || null;
    return {
      id: workKey,
      title: work.title || 'Untitled',
      authors,
      authorIds,
      writers: authors,
      artists: [],
      description: stripHtml(descText(work.description)),
      subjects: (work.subjects || []).filter((s) => !/^nyt:|^award:|^series:/i.test(s)).slice(0, 12),
      cover: coverUrl(work.covers?.find((c) => c > 0), 'L') || pick?.cover || '',
      year: pick?.year || null,
      isbn: pick?.isbn || '',
      language: pick?.language || 'english',
      pages: pick?.pages || null,
      series: null,
      issue: '',
      volume: '',
      publisher: pick?.publisher || '',
      editions: editions.slice(0, 16),
    };
  });
}

export async function searchAuthors(q, { limit = 12 } = {}) {
  if (comicvine.comicvineEnabled()) return comicvine.searchAuthors(q, { limit });
  const query = String(q || '').trim();
  if (!query) return [];
  return cached(`ol:authors:${query.toLowerCase()}:${limit}`, 10 * 60e3, async () => {
    const d = await olFetch(`${OL}/search/authors.json?q=${encodeURIComponent(query)}&limit=${limit}`);
    return (d.docs || []).map((a) => ({
      foreignId: String(a.key || '').replace(/^\/authors\//, ''),
      name: a.name || 'Unknown',
      image: '',
      booksCount: a.work_count || 0,
      overview: '',
    })).filter((a) => /^OL\d+A$/.test(a.foreignId) && a.name.length < 60 && !/https?:|www\.|streaming|download|\bvf\b/i.test(a.name));
  });
}

export async function getAuthor(id) {
  if (/^CVP\d+$/i.test(String(id || ''))) return comicvine.getAuthor(id);
  const key = String(id || '').replace(/^\/authors\//, '');
  if (!/^OL\d+A$/.test(key)) throw Object.assign(new Error('invalid_author'), { code: 'invalid_author' });
  return cached(`ol:author:${key}`, 30 * 60e3, async () => {
    const a = await ol(`/authors/${key}.json`);
    return {
      foreignId: key,
      name: a.name || 'Unknown',
      image: a.photos?.[0] > 0 ? `https://covers.openlibrary.org/a/id/${a.photos[0]}-M.jpg` : '',
      booksCount: 0,
      overview: stripHtml(descText(a.bio)),
      series: [],
    };
  });
}

export async function authorBooks(id, { limit = 200 } = {}) {
  if (/^CVP\d+$/i.test(String(id || ''))) return comicvine.authorBooks(id, { limit });
  const key = String(id || '').replace(/^\/authors\//, '');
  if (!/^OL\d+A$/.test(key)) throw Object.assign(new Error('invalid_author'), { code: 'invalid_author' });
  return cached(`ol:authorbooks:${key}:${limit}`, 30 * 60e3, async () => {
    const d = await ol(`/authors/${key}/works.json?limit=${Math.min(200, limit)}`);
    const author = await getAuthor(key);
    return (d.entries || []).map((w) => ({
      id: workId(w.key),
      title: w.title || 'Untitled',
      authors: [author.name],
      authorIds: [key],
      writers: [author.name],
      artists: [],
      cover: coverUrl(w.covers?.find((c) => c > 0)),
      year: null,
      isbn: '',
      series: null,
      issue: '',
      publisher: '',
    })).filter((b) => /^OL\d+W$/.test(b.id));
  });
}

export async function authorBookIds(id, { limit = 200 } = {}) {
  if (/^CVP\d+$/i.test(String(id || ''))) return comicvine.authorIssueIds(id);
  return (await authorBooks(id, { limit })).map((b) => b.id);
}

export async function matchAuthors(q) {
  if (comicvine.comicvineEnabled()) return comicvine.matchAuthors(q);
  return searchAuthors(q, { limit: 8 });
}

export async function matchSeries(q) {
  if (comicvine.comicvineEnabled()) return comicvine.matchSeries(q);
  return [];
}

export const canMatchSeries = () => comicvine.comicvineEnabled();

export async function searchSeries(q, { limit = 12 } = {}) {
  if (comicvine.comicvineEnabled()) return comicvine.searchSeries(q, { limit });
  return [];
}

export async function getSeries(id) {
  if (/^CVV\d+$/i.test(String(id || ''))) return comicvine.getSeries(id);
  throw Object.assign(new Error('invalid_series'), { code: 'invalid_series' });
}

export async function seriesBooks(id, { limit = 80 } = {}) {
  if (/^CVV\d+$/i.test(String(id || ''))) return comicvine.seriesBooks(id, { limit });
  throw Object.assign(new Error('invalid_series'), { code: 'invalid_series' });
}

export function applyEdition(book, editionId) {
  if (!editionId) return book;
  const ed = (book.editions || []).find((e) => e.id === editionId);
  if (!ed) return book;
  return {
    ...book,
    title: ed.title || book.title,
    language: ed.language || book.language,
    isbn: ed.isbn || book.isbn,
    year: ed.year || book.year,
    pages: ed.pages || book.pages,
    cover: ed.cover || book.cover,
    editionId: ed.id,
    format: ed.format,
    publisher: ed.publisher || book.publisher,
  };
}
