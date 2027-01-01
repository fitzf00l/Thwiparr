// Comic Vine catalog: search, discover rows, issue, series, and creator details
import { diskCache } from './disk-cache.mjs';
import { state } from './store.mjs';
import { cached, cancelled, isBackground, laneOf, priorityQueue, stripHtml, UserError } from './util.mjs';

const API = 'https://comicvine.gamespot.com/api';
const UA = 'Thwiparr/0.1 (comic request manager)';

export const GENRES = [
  { id: 'superhero', name: 'Superhero', query: 'superhero' },
  { id: 'manga', name: 'Manga', query: 'manga' },
  { id: 'science_fiction', name: 'Science fiction', query: 'science fiction' },
  { id: 'horror', name: 'Horror', query: 'horror' },
  { id: 'fantasy', name: 'Fantasy', query: 'fantasy' },
  { id: 'crime', name: 'Crime', query: 'crime' },
  { id: 'humor', name: 'Humor', query: 'humor' },
  { id: 'adventure', name: 'Adventure', query: 'adventure' },
];

// Comic Vine allows about 200 requests per resource per hour and throttles bursts.
const HOUR = 60 * 60e3;
const HOURLY_LIMIT = 200;
const BACKGROUND_LIMIT = 100;
const usage = new Map();
let cooldownUntil = 0;
const enqueue = priorityQueue({ gap: Number(process.env.COMICVINE_BACKGROUND_GAP ?? 1000) });

const resourceOf = (path) => path.split('/').filter(Boolean)[0] || '';
function usedThisHour(resource) {
  const now = Date.now();
  const list = (usage.get(resource) || []).filter((at) => now - at < HOUR);
  usage.set(resource, list);
  return list;
}
export function comicvineBudget(resource) {
  const used = usedThisHour(resource).length;
  return { used, background: Math.max(0, BACKGROUND_LIMIT - used), total: Math.max(0, HOURLY_LIMIT - used) };
}
const budgetStore = diskCache('comicvine-usage', { max: 20 });
let budgetLoaded = null;
function loadBudget() {
  budgetLoaded ||= budgetStore.load().then(() => {
    for (const [resource, hit] of budgetStore.entries()) {
      if (Array.isArray(hit.value)) usage.set(resource, [...hit.value, ...(usage.get(resource) || [])]);
    }
  });
  return budgetLoaded;
}
export function resetComicvineBudget() {
  usage.clear();
  cooldownUntil = 0;
}

export const comicvineEnabled = (conf = state.settings?.comicvine) =>
  !!conf && conf.enabled !== false && !!String(conf.apiKey || '').trim();

const keyOf = (conf = state.settings?.comicvine) => String(conf?.apiKey || '').trim();

async function cv(path, params = {}, conf = state.settings?.comicvine) {
  const apiKey = keyOf(conf);
  if (!apiKey) throw new UserError('comicvine_not_configured');
  const ctx = laneOf();
  const resource = resourceOf(path);
  await loadBudget();
  return enqueue(async () => {
    const used = usedThisHour(resource);
    if (isBackground(ctx)) {
      if (ctx.signal?.aborted) throw cancelled();
      if (Date.now() < cooldownUntil || used.length >= BACKGROUND_LIMIT) throw new UserError('comicvine_rate_limited');
    } else if (used.length >= HOURLY_LIMIT) {
      throw new UserError('comicvine_rate_limited');
    }
    const u = new URL(`${API}${path}`);
    u.searchParams.set('api_key', apiKey);
    u.searchParams.set('format', 'json');
    for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== '') u.searchParams.set(k, String(v));
    for (let attempt = 0; attempt < 3; attempt++) {
      let r;
      used.push(Date.now());
      budgetStore.set(resource, used);
      try {
        r = await fetch(u, {
          headers: { 'user-agent': UA, accept: 'application/json' },
          signal: AbortSignal.timeout(20000),
        });
      } catch {
        throw new UserError('comicvine_unreachable');
      }
      if (r.status === 429 || r.status === 420) {
        cooldownUntil = Date.now() + 60e3;
        if (isBackground(ctx)) throw new UserError('comicvine_rate_limited');
        const wait = Math.min(8, Number(r.headers.get('retry-after')) || 1 + attempt);
        await new Promise((ok) => setTimeout(ok, wait * 1000));
        continue;
      }
      if (r.status === 401 || r.status === 403) throw new UserError('comicvine_bad_key');
      const d = await r.json().catch(() => null);
      if (!r.ok || !d) throw new UserError('comicvine_error', { status: r.status });
      if (Number(d.status_code) === 107) {
        cooldownUntil = Date.now() + 5 * 60e3;
        throw new UserError('comicvine_rate_limited');
      }
      if (Number(d.status_code) === 100) throw new UserError('comicvine_bad_key');
      if (Number(d.status_code) === 101) throw Object.assign(new Error('not_found'), { code: 'not_found' });
      if (Number(d.status_code) && Number(d.status_code) !== 1) {
        throw new UserError('comicvine_error', { message: d.error || String(d.status_code) });
      }
      return d;
    }
    throw new UserError('comicvine_rate_limited');
  });
}

const ISSUE_FIELDS = 'id,name,issue_number,image,volume,cover_date';
const coverOf = (img) => img?.super_url || img?.medium_url || img?.original_url || img?.small_url || '';
const yearOf = (value) => String(value || '').match(/\d{4}/)?.[0] || '';
const issueId = (id) => `CVI${id}`;
const volumeId = (id) => `CVV${id}`;
const personId = (id) => `CVP${id}`;
const numId = (id) => Number(String(id || '').replace(/^(CVI|CVV|CVP)/i, '')) || 0;

export function rolesOf(credits) {
  const writers = [];
  const artists = [];
  const writerIds = [];
  const artistIds = [];
  for (const c of credits || []) {
    const name = c.name || '';
    const role = String(c.role || '').toLowerCase();
    const id = c.id ? personId(c.id) : '';
    if (!name) continue;
    if (/writer|script|story/.test(role)) {
      if (!writers.includes(name)) writers.push(name);
      if (id && !writerIds.includes(id)) writerIds.push(id);
    }
    if (/artist|pencil|inker|color|cover|paint/.test(role)) {
      if (!artists.includes(name)) artists.push(name);
      if (id && !artistIds.includes(id)) artistIds.push(id);
    }
  }
  return { writers, artists, writerIds, artistIds };
}

function seriesOf(volume, issueNumber) {
  if (!volume?.id && !volume?.name) return null;
  return {
    id: volume.id ? volumeId(volume.id) : '',
    title: volume.name || '',
    seq: issueNumber != null && issueNumber !== '' ? String(issueNumber) : '',
  };
}

export function issueTitle(seriesName, issueNumber, name) {
  const series = String(seriesName || '').trim();
  const num = issueNumber != null && String(issueNumber).trim() !== '' ? String(issueNumber).trim() : '';
  const label = series && num ? `${series} #${num}` : series || name || 'Untitled';
  return name && series && name.toLowerCase() !== series.toLowerCase() ? `${label}: ${name}` : label;
}

export function fromIssue(issue, extra = {}) {
  const volume = issue.volume || extra.volume || {};
  const roles = rolesOf(issue.person_credits || extra.person_credits);
  const series = seriesOf(volume, issue.issue_number);
  const writers = roles.writers.length ? roles.writers : extra.writers || [];
  const artists = roles.artists.length ? roles.artists : extra.artists || [];
  return {
    id: issueId(issue.id),
    title: issueTitle(volume.name, issue.issue_number, issue.name),
    issueTitle: issue.name || '',
    authors: writers.length ? writers : artists,
    authorIds: (roles.writerIds.length ? roles.writerIds : roles.artistIds),
    writers,
    artists,
    writerIds: roles.writerIds,
    artistIds: roles.artistIds,
    cover: coverOf(issue.image) || coverOf(volume.image),
    year: yearOf(issue.cover_date || issue.store_date) || extra.year || null,
    coverDate: issue.cover_date || issue.store_date || '',
    isbn: extra.isbn || '',
    languages: [],
    series,
    issue: issue.issue_number != null ? String(issue.issue_number) : '',
    volume: extra.volumeLabel || (volume.start_year ? String(volume.start_year) : (volume.name || '')),
    publisher: extra.publisher || volume.publisher?.name || '',
    pages: extra.pages || null,
    subjects: extra.subjects || [],
    comicvine: true,
  };
}

export function fromVolumeHit(volume) {
  return {
    id: volumeId(volume.id),
    name: volume.name || 'Series',
    booksCount: volume.count_of_issues || 0,
    author: volume.publisher?.name || '',
    authorId: '',
    publisher: volume.publisher?.name || '',
    year: volume.start_year || '',
    cover: coverOf(volume.image),
  };
}

export async function testComicvine(conf = state.settings?.comicvine) {
  const search = await cv('/search/', { query: 'spider-man', resources: 'issue', limit: 1 }, conf);
  if (!Array.isArray(search.results) && !search.results) throw new UserError('comicvine_bad_key');
  return { ok: true, name: 'Comic Vine' };
}

export async function searchCatalog(q, { limit = 24 } = {}) {
  const query = String(q || '').trim();
  if (!query) return [];
  return cached(`cv:search:${query.toLowerCase()}:${limit}`, 10 * 60e3, async () => {
    const want = Math.min(40, limit);
    const items = [];
    for (let offset = 0; items.length < want && offset < 40; offset += 10) {
      const data = await cv('/search/', {
        query, resources: 'issue', limit: 10, offset,
        field_list: 'id,name,issue_number,image,volume,cover_date,deck',
      });
      const rows = data.results || [];
      for (const row of rows) if (row?.id) items.push(fromIssue(row));
      if (rows.length < 10) break;
    }
    return items.slice(0, want);
  });
}

const dateFilterOf = (filters = {}) => {
  if (!filters.from && !filters.to) return '';
  return `cover_date:${filters.from || '1900-01-01'}|${filters.to || '2100-12-31'}`;
};
const publisherMatch = (name, want) => String(name || '').toLowerCase().includes(String(want || '').toLowerCase());

async function withVolumePublishers(items) {
  const ids = [...new Set(items.map((item) => Number(String(item.series?.id || '').replace(/^CVV/i, ''))).filter(Boolean))];
  if (!ids.length) return items;
  const data = await cv('/volumes/', {
    filter: `id:${ids.join('|')}`,
    limit: Math.min(100, ids.length),
    field_list: 'id,publisher',
  });
  const publishers = new Map((data.results || []).map((volume) => [Number(volume.id), volume.publisher?.name || '']));
  return items.map((item) => {
    const id = Number(String(item.series?.id || '').replace(/^CVV/i, ''));
    return { ...item, publisher: item.publisher || publishers.get(id) || '' };
  });
}

export async function trendingBooks({ limit = 18, filters } = {}) {
  const parsed = filters || {};
  const dateFilter = dateFilterOf(parsed);
  const wide = !!parsed.publisher;
  const fetchLimit = Math.min(100, wide ? Math.max(limit, 50) : limit);
  return cached(`cv:recent:${limit}:${dateFilter}:${parsed.publisher || ''}`, 30 * 60e3, async () => {
    const params = {
      sort: 'cover_date:desc',
      limit: fetchLimit,
      field_list: 'id,name,issue_number,image,volume,cover_date',
    };
    if (dateFilter) params.filter = dateFilter;
    const data = await cv('/issues/', params);
    let items = (data.results || []).filter((row) => row?.id).map((row) => fromIssue(row));
    if (parsed.publisher) {
      items = await withVolumePublishers(items);
      items = items.filter((item) => publisherMatch(item.publisher, parsed.publisher));
    }
    return items.slice(0, limit);
  });
}

export async function subjectBooks(subject, { limit = 18, filters } = {}) {
  const meta = GENRES.find((g) => g.id === subject) || { id: subject, query: String(subject || '').replace(/_/g, ' ') };
  const query = meta.query || meta.id;
  if (!query) return [];
  const parsed = filters || {};
  const dateFilter = dateFilterOf(parsed);
  const publisher = parsed.publisher || '';
  return cached(`cv:subject:${query}:${limit}:${dateFilter}:${publisher}`, 30 * 60e3, async () => {
    const searchLimit = publisher ? 20 : Math.min(6, Math.ceil(limit / 4) + 1);
    const data = await cv('/search/', {
      query, resources: 'volume', limit: searchLimit,
      field_list: 'id,name,image,start_year,publisher,count_of_issues',
    });
    let volumes = (data.results || []).filter((v) => v?.id && v.count_of_issues !== 0);
    if (publisher) volumes = volumes.filter((volume) => publisherMatch(volume.publisher?.name, publisher));
    const items = [];
    for (const volume of volumes.slice(0, 6)) {
      const want = Math.min(4, limit - items.length);
      const filter = [`volume:${volume.id}`, dateFilter].filter(Boolean).join(',');
      const issues = await cv('/issues/', {
        filter,
        sort: dateFilter ? 'cover_date:desc' : 'issue_number:asc',
        limit: want,
        field_list: ISSUE_FIELDS,
      }).catch((e) => {
        if (e.code === 'cancelled' || e.code === 'comicvine_rate_limited') throw e;
        return null;
      });
      for (const row of (issues?.results || []).slice(0, want)) {
        if (!row?.id) continue;
        items.push(fromIssue({ ...row, volume: { ...row.volume, ...volume } }, {
          publisher: volume.publisher?.name || '', year: volume.start_year || '',
        }));
      }
      if (items.length >= limit) break;
    }
    return items.slice(0, limit);
  });
}

export async function getBook(id) {
  const num = numId(id);
  if (!num || !/^CVI\d+$/i.test(String(id || ''))) throw Object.assign(new Error('invalid_book'), { code: 'invalid_book' });
  return cached(`cv:issue:${num}`, 30 * 60e3, async () => {
    const data = await cv(`/issue/4000-${num}/`, {
      field_list: 'id,name,issue_number,image,volume,cover_date,store_date,description,deck,person_credits',
    });
    const issue = data.results;
    if (!issue?.id) throw Object.assign(new Error('invalid_book'), { code: 'invalid_book' });
    let volume = issue.volume || {};
    if (volume.id) {
      const vol = await cv(`/volume/4050-${volume.id}/`, {
        field_list: 'id,name,start_year,publisher,image,count_of_issues,description',
      }).catch(() => null);
      if (vol?.results) volume = { ...volume, ...vol.results };
    }
    const base = fromIssue({ ...issue, volume }, {
      publisher: volume.publisher?.name || '',
      volumeLabel: volume.start_year ? String(volume.start_year) : '',
    });
    return {
      ...base,
      description: stripHtml(issue.description || issue.deck || volume.description || ''),
      publisher: volume.publisher?.name || base.publisher,
      volume: volume.start_year ? String(volume.start_year) : base.volume,
      editions: [{
        id: String(issue.id),
        title: base.title,
        language: 'english',
        format: 'Digital comic',
        comic: true,
        isbn: '',
        publisher: volume.publisher?.name || '',
        year: base.year || '',
        pages: null,
        cover: base.cover,
      }],
    };
  });
}

export async function searchAuthors(q, { limit = 12 } = {}) {
  const query = String(q || '').trim();
  if (!query) return [];
  return cached(`cv:people:${query.toLowerCase()}:${limit}`, 10 * 60e3, async () => {
    const data = await cv('/search/', {
      query, resources: 'person', limit: Math.min(10, limit),
      field_list: 'id,name,image,deck,count_of_issue_appearances',
    });
    return (data.results || []).filter((p) => p?.id).map((p) => ({
      foreignId: personId(p.id),
      name: p.name || 'Unknown',
      image: coverOf(p.image),
      booksCount: p.count_of_issue_appearances || 0,
      overview: stripHtml(p.deck || ''),
    }));
  });
}

export async function getAuthor(id) {
  const num = numId(id);
  if (!num || !/^CVP\d+$/i.test(String(id || ''))) throw Object.assign(new Error('invalid_author'), { code: 'invalid_author' });
  return cached(`cv:person:${num}`, 30 * 60e3, async () => {
    const data = await cv(`/person/4040-${num}/`, {
      field_list: 'id,name,image,deck,description,count_of_issue_appearances,issue_credits',
    });
    const person = data.results;
    if (!person?.id) throw Object.assign(new Error('invalid_author'), { code: 'invalid_author' });
    return {
      foreignId: personId(person.id),
      name: person.name || 'Unknown',
      image: coverOf(person.image),
      booksCount: person.count_of_issue_appearances || (person.issue_credits || []).length || 0,
      overview: stripHtml(person.description || person.deck || ''),
      series: [],
      issueCredits: (person.issue_credits || []).slice(0, 200),
    };
  });
}

export async function authorBooks(id, { limit = 200 } = {}) {
  const author = await getAuthor(id);
  const credits = author.issueCredits || [];
  const items = [];
  for (const credit of credits.slice(0, Math.min(limit, 40))) {
    if (!credit?.id) continue;
    try { items.push(await getBook(issueId(credit.id))); } catch { /* skip a missing issue */ }
    if (items.length >= limit) break;
  }
  return items.map((book) => ({
    ...book,
    authors: book.authors?.length ? book.authors : [author.name],
    authorIds: book.authorIds?.length ? book.authorIds : [author.foreignId],
  }));
}

export async function searchSeries(q, { limit = 12 } = {}) {
  const query = String(q || '').trim();
  if (!query) return [];
  return cached(`cv:volumes:${query.toLowerCase()}:${limit}`, 10 * 60e3, async () => {
    const data = await cv('/search/', {
      query, resources: 'volume', limit: Math.min(10, limit),
      field_list: 'id,name,image,start_year,publisher,count_of_issues',
    });
    return (data.results || []).filter((v) => v?.id).map(fromVolumeHit);
  });
}

export async function getSeries(id) {
  const num = numId(id);
  if (!num || !/^CVV\d+$/i.test(String(id || ''))) throw Object.assign(new Error('invalid_series'), { code: 'invalid_series' });
  return cached(`cv:volume:${num}`, 30 * 60e3, async () => {
    const data = await cv(`/volume/4050-${num}/`, {
      field_list: 'id,name,start_year,publisher,image,count_of_issues,description,deck,person_credits',
    });
    const volume = data.results;
    if (!volume?.id) throw Object.assign(new Error('invalid_series'), { code: 'invalid_series' });
    const roles = rolesOf(volume.person_credits);
    return {
      id: volumeId(volume.id),
      name: volume.name || 'Series',
      booksCount: volume.count_of_issues || 0,
      overview: stripHtml(volume.description || volume.deck || ''),
      author: roles.writers[0] || volume.publisher?.name || '',
      authorId: roles.writerIds[0] || '',
      publisher: volume.publisher?.name || '',
      year: volume.start_year || '',
      cover: coverOf(volume.image),
      writers: roles.writers,
      artists: roles.artists,
    };
  });
}

export async function seriesBooks(id, { limit = 80 } = {}) {
  const num = numId(id);
  if (!num || !/^CVV\d+$/i.test(String(id || ''))) throw Object.assign(new Error('invalid_series'), { code: 'invalid_series' });
  return cached(`cv:volumeissues:${num}:${limit}`, 30 * 60e3, async () => {
    const series = await getSeries(id);
    const items = [];
    for (let offset = 0; items.length < limit; offset += 100) {
      const size = Math.min(100, limit - items.length);
      const data = await cv('/issues/', {
        filter: `volume:${num}`,
        sort: 'issue_number:asc',
        limit: size,
        offset,
        field_list: 'id,name,issue_number,image,volume,cover_date',
      });
      const rows = data.results || [];
      for (const row of rows) {
        if (!row?.id) continue;
        items.push(fromIssue({
          ...row,
          volume: { id: num, name: series.name, start_year: series.year, publisher: { name: series.publisher } },
        }, { publisher: series.publisher, writers: series.writers, artists: series.artists, year: series.year }));
      }
      if (rows.length < size) break;
    }
    return items.slice(0, limit);
  });
}

// Wizard matching makes one search per item and asks only for the fields it keeps.
export async function matchAuthors(q) {
  const query = String(q || '').trim();
  if (!query) return [];
  const data = await cv('/search/', {
    query, resources: 'person', limit: 8, field_list: 'id,name,image,count_of_issue_appearances',
  });
  return (data.results || []).filter((p) => p?.id).map((p) => ({
    foreignId: personId(p.id),
    name: p.name || 'Unknown',
    image: coverOf(p.image),
    booksCount: p.count_of_issue_appearances || 0,
  }));
}

export async function matchSeries(q) {
  const query = String(q || '').trim();
  if (!query) return [];
  const data = await cv('/search/', {
    query, resources: 'volume', limit: 8, field_list: 'id,name,start_year,publisher,count_of_issues',
  });
  return (data.results || []).filter((v) => v?.id).map(fromVolumeHit);
}

export async function authorIssueIds(id) {
  const author = await getAuthor(id);
  return (author.issueCredits || []).filter((c) => c?.id).slice(0, 40).map((c) => issueId(c.id));
}
