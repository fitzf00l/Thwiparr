// Hardcover GraphQL catalog: search, discover rows, shelves, book and edition details
import { state } from './store.mjs';
import { cached, langName, stripHtml, UserError } from './util.mjs';

const API = 'https://api.hardcover.app/v1/graphql';
const UA = 'Leafarr/0.4 (book request manager)';

export const GENRE_SLUGS = {
  fantasy: 'fantasy',
  science_fiction: 'science-fiction',
  mystery_and_detective_stories: 'mystery',
  romance: 'romance',
  thriller: 'thriller',
  horror: 'horror',
  history: 'history',
  biography: 'biography',
  young_adult_fiction: 'young-adult',
  children: 'childrens',
  poetry: 'poetry',
  philosophy: 'philosophy',
  cooking: 'cooking',
  travel: 'travel',
};

const GENRE_NAMES = {
  fantasy: 'Fantasy',
  science_fiction: 'Science Fiction',
  mystery_and_detective_stories: 'Mystery',
  romance: 'Romance',
  thriller: 'Thriller',
  horror: 'Horror',
  history: 'History',
  biography: 'Biography',
  young_adult_fiction: 'Young Adult',
  children: 'Children',
  poetry: 'Poetry',
  philosophy: 'Philosophy',
  cooking: 'Cooking',
  travel: 'Travel',
};

const BOOK_FIELDS = `
  id title slug subtitle description release_year pages rating ratings_count users_count
  cached_image cached_contributors cached_featured_series cached_tags
`;

let chain = Promise.resolve();
const enqueue = (fn) => {
  const run = chain.then(fn, fn);
  chain = run.catch(() => {});
  return run;
};

export const hardcoverEnabled = (conf = state.settings?.hardcover) =>
  !!conf && conf.enabled !== false && !!String(conf.apiToken || '').trim();

const tokenOf = (conf = state.settings?.hardcover) => {
  const raw = String(conf?.apiToken || '').trim();
  return raw.replace(/^Bearer\s+/i, '');
};

async function gql(query, variables = {}, conf = state.settings?.hardcover) {
  const token = tokenOf(conf);
  if (!token) throw new UserError('hardcover_not_configured');
  return enqueue(async () => {
    for (let attempt = 0; attempt < 3; attempt++) {
      let r;
      try {
        r = await fetch(API, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${token}`,
            'user-agent': UA,
          },
          body: JSON.stringify({ query, variables }),
          signal: AbortSignal.timeout(20000),
        });
      } catch {
        throw new UserError('hardcover_unreachable');
      }
      if (r.status === 429) {
        const wait = Math.min(8, Number(r.headers.get('retry-after')) || 1 + attempt);
        await new Promise((ok) => setTimeout(ok, wait * 1000));
        continue;
      }
      if (r.status === 401 || r.status === 403) throw new UserError('hardcover_bad_key');
      const d = await r.json().catch(() => null);
      if (!r.ok || !d) throw new UserError('hardcover_error', { status: r.status });
      if (d.error === 'invalid_token' || d.error === 'insufficient_scope') throw new UserError('hardcover_bad_key');
      if (d.errors?.length) throw new UserError('hardcover_error', { message: d.errors[0].message });
      return d.data;
    }
    throw new UserError('hardcover_rate_limited');
  });
}

const coverOf = (img) => img?.url || img?.image?.url || '';
const authorsOf = (book) => {
  const rows = book.cached_contributors || book.contributions || [];
  const names = rows.map((c) => c.author?.name).filter(Boolean);
  if (names.length) return [...new Set(names)];
  return book.author_names || [];
};
const authorIdsOf = (book) => {
  const rows = book.contributions || book.cached_contributors || [];
  const ids = rows.map((c) => c.author?.id).filter(Boolean).map((id) => `HC${id}`);
  if (ids.length) return [...new Set(ids)];
  return (book.author_ids || []).map((id) => `HC${id}`);
};
const seriesOf = (book) => {
  const s = book.cached_featured_series || book.featured_series;
  const featured = (book.book_series || []).find((row) => row.featured) || (book.book_series || [])[0];
  const id = s?.series?.id || featured?.series?.id || null;
  const title = s?.series?.name || featured?.series?.name || book.series_names?.[0] || '';
  if (!title && !id) return null;
  return {
    id: id ? `HC${id}` : '',
    title,
    seq: s?.position != null ? String(s.position) : (featured?.position != null ? String(featured.position) : (book.featured_series_position != null ? String(book.featured_series_position) : '')),
  };
};
const skipTitle = (title) => /summary|study guide|workbook|sparknotes|cliffsnotes|collection|box\s*set|\bomnibus\b|\btrilogy\b|graphic novel|anthology|collected stories|unpublished|magazine|part \d+ of \d+|\(\d+ of \d+\)|books? \d+\s*[-–]\s*\d+|\d+\s*to\s*\d+|two pack|complete novels|interview|commentary/i.test(String(title || ''));
const titleKey = (title) => String(title || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const tagsOf = (book) => {
  const cached = book.cached_tags || {};
  const fromCache = [...(cached.Genre || []), ...(cached.Tag || []), ...(cached.Mood || [])].map((t) => t.tag || t).filter(Boolean);
  return [...new Set([...(book.genres || []), ...(book.moods || []), ...fromCache])].slice(0, 12);
};
const isbnOf = (book) => (book.isbns || []).find((x) => /^\d{13}$/.test(x)) || (book.isbns || [])[0] || '';

export function fromSearchDoc(d) {
  return {
    id: `HC${d.id}`,
    title: d.title || 'Untitled',
    authors: d.author_names || authorsOf(d),
    authorIds: authorIdsOf(d),
    cover: coverOf(d.image),
    year: d.release_year || null,
    isbn: isbnOf(d),
    languages: [],
    series: seriesOf(d),
    pages: d.pages || null,
    subjects: (d.genres || d.tags || []).slice(0, 8),
    rating: d.rating || null,
    ratingsCount: d.ratings_count || 0,
    slug: d.slug || '',
    hardcover: true,
  };
}

export function fromBook(book) {
  return {
    id: `HC${book.id}`,
    title: book.title || 'Untitled',
    authors: authorsOf(book),
    authorIds: authorIdsOf(book),
    cover: coverOf(book.cached_image) || coverOf(book.image),
    year: book.release_year || null,
    isbn: isbnOf(book),
    languages: [],
    series: seriesOf(book),
    pages: book.pages || null,
    subjects: tagsOf(book),
    rating: book.rating || null,
    ratingsCount: book.ratings_count || 0,
    slug: book.slug || '',
    hardcover: true,
  };
}

function editionLang(ed) {
  return langName(ed.language?.language || ed.language?.code2 || '');
}

function isEbook(ed) {
  return ed.reading_format_id === 4 || /ebook|e-book|kindle|electronic|digital/i.test(String(ed.edition_format || ''));
}

function isAudiobook(ed) {
  return ed.reading_format_id === 2 || /audio|audible|mp3|m4b/i.test(String(ed.edition_format || ''));
}

export async function testHardcover(conf = state.settings?.hardcover) {
  const data = await gql('query { me { id username } }', {}, conf);
  const me = Array.isArray(data.me) ? data.me[0] : data.me;
  if (!me?.id) throw new UserError('hardcover_bad_key');
  return { ok: true, username: me.username || '', userId: me.id };
}

export async function searchCatalog(q, { limit = 24 } = {}) {
  const query = String(q || '').trim();
  if (!query) return [];
  return cached(`hc:search:${query.toLowerCase()}:${limit}`, 10 * 60e3, async () => {
    const data = await gql(
      `query($q: String!, $n: Int!) { search(query: $q, query_type: "Book", per_page: $n, page: 1) { results } }`,
      { q: query, n: Math.min(40, limit) },
    );
    const hits = data.search?.results?.hits || [];
    return hits.map((h) => fromSearchDoc(h.document || h)).filter((b) => /^HC\d+$/.test(b.id));
  });
}

async function booksByIds(ids) {
  const list = [...new Set((ids || []).map(Number).filter(Boolean))];
  if (!list.length) return [];
  const data = await gql(
    `query($ids: [Int!]!) { books(where: {id: {_in: $ids}}, limit: 100) { ${BOOK_FIELDS} } }`,
    { ids: list },
  );
  const byId = new Map((data.books || []).map((b) => [b.id, fromBook(b)]));
  return list.map((id) => byId.get(id)).filter(Boolean);
}

export async function trendingBooks({ limit = 18 } = {}) {
  return cached(`hc:trending:${limit}`, 30 * 60e3, async () => {
    const data = await gql('query { books_trending(duration: week) { ids } }');
    return (await booksByIds((data.books_trending?.ids || []).slice(0, limit)));
  });
}

export async function subjectBooks(subject, { limit = 18 } = {}) {
  const slug = GENRE_SLUGS[subject] || String(subject || '').trim().toLowerCase().replace(/_/g, '-');
  const want = (GENRE_NAMES[subject] || slug.replace(/-/g, ' ')).toLowerCase();
  if (!slug) return [];
  return cached(`hc:subject:${slug}:${limit}`, 30 * 60e3, async () => {
    const data = await gql(
      `query($slug: String!, $n: Int!) {
        books(
          where: { book_status_id: {_eq: 1}, taggings: { tag: { slug: {_eq: $slug} } } }
          order_by: { users_count: desc }
          limit: $n
        ) { ${BOOK_FIELDS} }
      }`,
      { slug, n: Math.min(80, limit * 4) },
    );
    const books = (data.books || []).map(fromBook);
    const tagged = books.filter((b) => (b.subjects || []).some((s) => String(s).toLowerCase() === want || String(s).toLowerCase().includes(want)));
    return (tagged.length >= 6 ? tagged : books).slice(0, limit);
  });
}

async function shelfBooks(statusId, limit) {
  const data = await gql(
    `query($status: Int!, $n: Int!) {
      me {
        user_books(where: { status_id: { _eq: $status } }, order_by: { updated_at: desc }, limit: $n) {
          book { ${BOOK_FIELDS} }
        }
      }
    }`,
    { status: statusId, n: limit },
  );
  const me = Array.isArray(data.me) ? data.me[0] : data.me;
  return (me?.user_books || []).map((row) => fromBook(row.book)).filter((b) => b.id);
}

export async function discoverRows(genres, limit = 18) {
  const rows = [];
  try {
    const want = await cached(`hc:shelf:1:${limit}`, 10 * 60e3, () => shelfBooks(1, limit));
    if (want.length) rows.push({ id: 'want-to-read', title: 'Want to read', items: want });
  } catch { /* token may lack library scope */ }
  try {
    const reading = await cached(`hc:shelf:2:${limit}`, 10 * 60e3, () => shelfBooks(2, limit));
    if (reading.length) rows.push({ id: 'currently-reading', title: 'Currently reading', items: reading });
  } catch { /* optional shelf */ }
  try {
    rows.push({ id: 'trending', title: 'Trending this week', items: await trendingBooks({ limit }) });
  } catch { /* skip trending if Hardcover is busy */ }
  for (const g of genres || []) {
    try {
      const items = await subjectBooks(g, { limit });
      if (items.length) rows.push({ id: g, title: g.replace(/_/g, ' '), items });
    } catch { /* skip a genre Hardcover does not know */ }
  }
  return rows;
}

export async function getBook(id) {
  const num = Number(String(id || '').replace(/^HC/i, ''));
  if (!num) throw Object.assign(new Error('invalid_book'), { code: 'invalid_book' });
  return cached(`hc:book:${num}:series`, 30 * 60e3, async () => {
    const editionFields = `id title isbn_13 isbn_10 pages release_date release_year edition_format reading_format_id audio_seconds
            language { language }
            publisher { name }
            image { url }`;
    const data = await gql(
      `query($id: Int!) {
        books_by_pk(id: $id) {
          ${BOOK_FIELDS}
          contributions { contribution author { id name } }
          book_series { position featured compilation series { id name slug } }
          editions(limit: 30, order_by: { users_count: desc }) { ${editionFields} }
          audioEditions: editions(where: { reading_format_id: { _eq: 2 } }, limit: 12, order_by: { users_count: desc }) { ${editionFields} }
        }
      }`,
      { id: num },
    );
    const book = data.books_by_pk;
    if (!book) throw Object.assign(new Error('invalid_book'), { code: 'invalid_book' });
    const seen = new Set();
    const editions = [...(book.editions || []), ...(book.audioEditions || [])].filter((ed) => {
      if (!ed?.id || seen.has(ed.id)) return false;
      seen.add(ed.id);
      return true;
    }).map((ed) => ({
      id: String(ed.id),
      title: ed.title || book.title,
      language: editionLang(ed),
      format: ed.edition_format || (ed.reading_format_id === 4 ? 'Ebook' : ed.reading_format_id === 2 ? 'Audiobook' : ''),
      ebook: isEbook(ed),
      audiobook: isAudiobook(ed),
      isbn: ed.isbn_13 || ed.isbn_10 || '',
      publisher: ed.publisher?.name || '',
      year: String(ed.release_year || ed.release_date || '').match(/\d{4}/)?.[0] || '',
      pages: ed.pages || null,
      audioSeconds: ed.audio_seconds || null,
      cover: coverOf(ed.image),
    }));
    const want = langName(state.settings?.general?.contentLanguage || 'english');
    const langScore = (e) => (e.language === want ? 4 : e.language === 'english' ? 2 : 0) + (e.ebook ? 3 : 0) + (e.isbn ? 1 : 0);
    editions.sort((a, b) => langScore(b) - langScore(a));
    const pick = editions.find((e) => e.ebook) || editions[0] || null;
    const base = fromBook(book);
    return {
      ...base,
      description: stripHtml(book.description || ''),
      year: pick?.year || base.year,
      isbn: pick?.isbn || base.isbn,
      language: pick?.language || 'english',
      pages: pick?.pages || base.pages,
      cover: base.cover || pick?.cover || '',
      editions: [
        ...editions.filter((e) => e.ebook).slice(0, 12),
        ...editions.filter((e) => e.audiobook).slice(0, 8),
        ...editions.filter((e) => !e.ebook && !e.audiobook).slice(0, 8),
      ],
    };
  });
}

const authorImage = (a) => a?.image?.url || a?.cached_image?.url || '';

export function fromAuthorDoc(d) {
  return {
    foreignId: `HC${d.id}`,
    hardcoverId: Number(d.id),
    name: d.name || d.name_personal || 'Unknown',
    image: authorImage(d),
    booksCount: d.books_count || (d.books || []).length || 0,
    overview: '',
    sampleBooks: d.books || [],
  };
}

export async function searchAuthors(q, { limit = 12 } = {}) {
  const query = String(q || '').trim();
  if (!query) return [];
  return cached(`hc:authors:${query.toLowerCase()}:${limit}`, 10 * 60e3, async () => {
    const data = await gql(
      `query($q: String!, $n: Int!) { search(query: $q, query_type: "Author", per_page: $n, page: 1) { results } }`,
      { q: query, n: Math.min(20, limit) },
    );
    const hits = data.search?.results?.hits || [];
    return hits.map((h) => fromAuthorDoc(h.document || h)).filter((a) => a.hardcoverId);
  });
}

export async function getAuthor(id) {
  const num = Number(String(id || '').replace(/^HC/i, ''));
  if (!num) throw Object.assign(new Error('invalid_author'), { code: 'invalid_author' });
  return cached(`hc:author:${num}`, 30 * 60e3, async () => {
    const data = await gql(
      `query($id: Int!) { authors_by_pk(id: $id) { id name bio books_count image { url } } }`,
      { id: num },
    );
    const author = data.authors_by_pk;
    if (!author) throw Object.assign(new Error('invalid_author'), { code: 'invalid_author' });
    return {
      foreignId: `HC${author.id}`,
      hardcoverId: author.id,
      name: author.name || 'Unknown',
      image: authorImage(author),
      booksCount: author.books_count || 0,
      overview: stripHtml(author.bio || ''),
      series: [],
    };
  });
}

export async function searchSeries(q, { limit = 12 } = {}) {
  const query = String(q || '').trim();
  if (!query) return [];
  return cached(`hc:series:${query.toLowerCase()}:${limit}`, 10 * 60e3, async () => {
    const data = await gql(
      `query($q: String!, $n: Int!) { search(query: $q, query_type: "Series", per_page: $n, page: 1) { results } }`,
      { q: query, n: Math.min(20, limit) },
    );
    const hits = data.search?.results?.hits || [];
    return hits.map((h) => {
      const d = h.document || h;
      return {
        id: `HC${d.id}`,
        name: d.name || 'Series',
        booksCount: d.primary_books_count || d.books_count || 0,
        author: d.author_name || d.author?.name || '',
        authorId: d.author_id ? `HC${d.author_id}` : (d.author?.id ? `HC${d.author.id}` : ''),
      };
    }).filter((s) => /^HC\d+$/.test(s.id));
  });
}

export async function getSeries(id) {
  const num = Number(String(id || '').replace(/^HC/i, ''));
  if (!num) throw Object.assign(new Error('invalid_series'), { code: 'invalid_series' });
  return cached(`hc:seriesid:${num}`, 30 * 60e3, async () => {
    const data = await gql(
      `query($id: Int!) { series_by_pk(id: $id) { id name slug books_count primary_books_count description author { id name } } }`,
      { id: num },
    );
    const series = data.series_by_pk;
    if (!series) throw Object.assign(new Error('invalid_series'), { code: 'invalid_series' });
    return {
      id: `HC${series.id}`,
      name: series.name || 'Series',
      booksCount: series.primary_books_count || series.books_count || 0,
      overview: stripHtml(series.description || ''),
      author: series.author?.name || '',
      authorId: series.author?.id ? `HC${series.author.id}` : '',
    };
  });
}

export async function seriesBooks(id, { limit = 80 } = {}) {
  const num = Number(String(id || '').replace(/^HC/i, ''));
  if (!num) throw Object.assign(new Error('invalid_series'), { code: 'invalid_series' });
  return cached(`hc:seriesbooks:${num}:${limit}`, 30 * 60e3, async () => {
    const data = await gql(
      `query($id: Int!, $n: Int!) {
        series_by_pk(id: $id) {
          primary_books_count
          book_series(
            where: { compilation: { _eq: false }, book: { canonical_id: { _is_null: true } } }
            order_by: { position: asc }
            limit: $n
          ) { position compilation book { ${BOOK_FIELDS} users_count } }
        }
      }`,
      { id: num, n: Math.min(200, Math.max(limit * 3, 40)) },
    );
    const primary = Number(data.series_by_pk?.primary_books_count) || 0;
    const best = new Map();
    for (const row of data.series_by_pk?.book_series || []) {
      const pos = Number(row.position);
      if (!Number.isInteger(pos) || pos < 1 || !row.book?.id || skipTitle(row.book.title)) continue;
      if (primary && pos > primary) continue;
      const prev = best.get(pos);
      if (!prev || (row.book.users_count || 0) > (prev.users_count || 0)) best.set(pos, row.book);
    }
    return [...best.entries()].sort((a, b) => a[0] - b[0]).slice(0, limit).map(([, book]) => fromBook(book));
  });
}

export async function authorBooks(id, { limit = 200 } = {}) {
  const num = Number(String(id || '').replace(/^HC/i, ''));
  if (!num) throw Object.assign(new Error('invalid_author'), { code: 'invalid_author' });
  return cached(`hc:authorbooks:${num}:${limit}`, 30 * 60e3, async () => {
    const out = [];
    const page = 50;
    for (let offset = 0; offset < limit; offset += page) {
      const data = await gql(
        `query($id: Int!, $n: Int!, $o: Int!) {
          books(
            where: { book_status_id: {_eq: 1}, contributions: { author_id: {_eq: $id} } }
            order_by: { users_count: desc }
            limit: $n
            offset: $o
          ) { ${BOOK_FIELDS} contributions { contribution author { id } } }
        }`,
        { id: num, n: page, o: offset },
      );
      const rows = data.books || [];
      for (const book of rows) {
        const authored = (book.contributions || []).some((c) => Number(c.author?.id) === num && (!c.contribution || /author/i.test(c.contribution)));
        if (!authored && (book.contributions || []).length) continue;
        if (skipTitle(book.title)) continue;
        out.push(fromBook(book));
      }
      if (rows.length < page) break;
    }
    const best = new Map();
    for (const book of out) {
      const key = titleKey(book.title);
      const prev = best.get(key);
      if (!prev || (book.ratingsCount || 0) > (prev.ratingsCount || 0)) best.set(key, book);
    }
    return [...best.values()];
  });
}
