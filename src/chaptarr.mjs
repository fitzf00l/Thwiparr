// Chaptarr library client: lookup, add, monitor, and search ebooks and audiobooks
import { mediaOf, state } from './store.mjs';
import { cached, cleanTitle, firstAuthor, logWarn, norm, trimUrl, uncache, UserError } from './util.mjs';

const headers = (conf) => ({ 'X-Api-Key': conf.apiKey, Accept: 'application/json', 'Content-Type': 'application/json' });

export const chaptarrEnabled = (conf = state.settings?.chaptarr) =>
  !!conf && conf.enabled === true && !!(conf.url && conf.apiKey);

export function hardcoverForeignId(bookId) {
  const m = String(bookId || '').match(/^HC(\d+)$/i);
  return m ? `hc:${m[1]}` : '';
}

export function bookHasFile(book) {
  return !!(book?.hasFiles || Number(book?.statistics?.bookFileCount) > 0 || Number(book?.statistics?.availableBookCount) > 0);
}

const titleKey = (title) => norm(cleanTitle(title));
const authorKey = (name) => norm(firstAuthor(name));

export function lookupTerm(book) {
  return hardcoverForeignId(book?.id) || [book?.title, firstAuthor((book?.authors || [])[0] || book?.author || '')].filter(Boolean).join(' ');
}

export function pickLookup(hits, book) {
  const list = Array.isArray(hits) ? hits : [];
  if (!list.length) return null;
  const wantHc = hardcoverForeignId(book?.id);
  const wantTitle = titleKey(book?.title);
  const wantAuthor = authorKey((book?.authors || [])[0] || '');
  const scored = list.map((hit, i) => {
    const title = titleKey(hit.title);
    const author = authorKey(hit.author?.authorName || hit.authorTitle || '');
    let score = 0;
    if (wantHc && (hit.foreignBookId === wantHc || hit.hardcoverBookId === wantHc)) score += 50;
    if (title === wantTitle) score += 20;
    else if (wantTitle && (title.includes(wantTitle) || wantTitle.includes(title))) score += 8;
    if (wantAuthor && author === wantAuthor) score += 12;
    else if (wantAuthor && author && (author.includes(wantAuthor) || wantAuthor.includes(author))) score += 4;
    if (/summary|study guide|workbook|analysis/i.test(hit.title || '')) score -= 20;
    return { hit, score, i };
  }).sort((a, b) => b.score - a.score || a.i - b.i);
  return scored[0].score > 0 ? scored[0].hit : list[0];
}

export function matchLibraryBook(books, book, mediaType) {
  const media = mediaOf(mediaType);
  const wantHc = hardcoverForeignId(book?.id);
  const wantTitle = titleKey(book?.title);
  const wantAuthor = authorKey((book?.authors || [])[0] || '');
  const rows = (books || []).filter((row) => mediaOf(row.mediaType) === media);
  const ranked = rows.map((row) => {
    let score = 0;
    if (wantHc && (row.hardcoverBookId === wantHc || row.foreignBookId === wantHc)) score += 40;
    const title = titleKey(row.title);
    if (title === wantTitle) score += 16;
    else if (wantTitle && title && (title.includes(wantTitle) || wantTitle.includes(title))) score += 6;
    const author = authorKey(row.author?.authorName || row.authorName || '');
    if (wantAuthor && author && author === wantAuthor) score += 8;
    if (bookHasFile(row)) score += 5;
    return { row, score };
  }).filter((x) => x.score >= 16).sort((a, b) => b.score - a.score);
  return ranked[0]?.row || null;
}

async function chaptarrFetch(conf, path, { method = 'GET', body, timeout = 20000 } = {}) {
  const base = trimUrl(conf.url);
  let r;
  try {
    r = await fetch(`${base}${path}`, {
      method,
      headers: headers(conf),
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeout),
    });
  } catch {
    throw new UserError('chaptarr_unreachable', { url: base });
  }
  if (r.status === 401 || r.status === 403) throw new UserError('chaptarr_bad_key');
  const text = await r.text();
  let data = null;
  if (text) {
    try { data = JSON.parse(text); } catch { data = text; }
  }
  if (!r.ok) {
    const message = Array.isArray(data) ? data.map((x) => x.errorMessage || x.message).filter(Boolean).join('; ')
      : data?.message || data?.error || `${base} responded ${r.status}`;
    throw new UserError('chaptarr_error', { message, status: r.status }, r.status >= 500 ? 502 : 400);
  }
  return data;
}

function confOf(conf = state.settings?.chaptarr) {
  if (!conf?.url || !conf?.apiKey) throw new UserError('chaptarr_incomplete');
  return conf;
}

export async function testChaptarr(conf) {
  const c = confOf({ ...state.settings?.chaptarr, ...conf, apiKey: conf?.apiKey || state.settings?.chaptarr?.apiKey });
  const status = await chaptarrFetch(c, '/api/v1/system/status', { timeout: 10000 });
  const [roots, quality, metadata] = await Promise.all([
    chaptarrFetch(c, '/api/v1/rootfolder', { timeout: 10000 }),
    chaptarrFetch(c, '/api/v1/qualityprofile', { timeout: 10000 }),
    chaptarrFetch(c, '/api/v1/metadataprofile', { timeout: 10000 }),
  ]);
  const folders = Array.isArray(roots) ? roots : [];
  const profiles = Array.isArray(quality) ? quality : [];
  const metas = Array.isArray(metadata) ? metadata : [];
  const ebookRoot = folders.find((f) => f.isEffectiveDefaultEbook || f.ebook || /ebook/i.test(f.name || f.path || '')) || folders[0];
  const audioRoot = folders.find((f) => f.isEffectiveDefaultAudiobook || f.audiobook || /audio/i.test(f.name || f.path || '')) || folders[1] || folders[0];
  const ebookQuality = profiles.find((p) => p.profileType === 'ebook') || profiles[0];
  const audioQuality = profiles.find((p) => p.profileType === 'audiobook') || profiles[1] || profiles[0];
  const ebookMeta = metas.find((p) => Number(p.profileType) === 2) || metas.find((p) => /ebook/i.test(p.name || ''));
  const audioMeta = metas.find((p) => Number(p.profileType) === 1) || metas.find((p) => /audio/i.test(p.name || ''));
  return {
    version: status?.version || '',
    appName: status?.appName || 'Chaptarr',
    roots: folders.map((f) => ({ id: f.id, name: f.name, path: f.path, ebook: !!f.ebook, audiobook: !!f.audiobook })),
    qualityProfiles: profiles.map((p) => ({ id: p.id, name: p.name, profileType: p.profileType })),
    metadataProfiles: metas.map((p) => ({ id: p.id, name: p.name, profileType: p.profileType })),
    defaults: {
      ebookRoot: ebookRoot?.path || '',
      audiobookRoot: audioRoot?.path || '',
      ebookQualityProfileId: ebookQuality?.id || 0,
      audiobookQualityProfileId: audioQuality?.id || 0,
      ebookMetadataProfileId: ebookMeta?.id || 0,
      audiobookMetadataProfileId: audioMeta?.id || 0,
    },
  };
}

function chosen(conf, detected) {
  return {
    ebookRoot: conf.ebookRoot || detected.ebookRoot,
    audiobookRoot: conf.audiobookRoot || detected.audiobookRoot,
    ebookQualityProfileId: Number(conf.ebookQualityProfileId) || detected.ebookQualityProfileId,
    audiobookQualityProfileId: Number(conf.audiobookQualityProfileId) || detected.audiobookQualityProfileId,
    ebookMetadataProfileId: Number(conf.ebookMetadataProfileId) || detected.ebookMetadataProfileId,
    audiobookMetadataProfileId: Number(conf.audiobookMetadataProfileId) || detected.audiobookMetadataProfileId,
  };
}

async function libraryConfig(conf) {
  const detected = (await testChaptarr(conf)).defaults;
  const cfg = chosen(conf, detected);
  if (!cfg.ebookRoot || !cfg.audiobookRoot || !cfg.ebookQualityProfileId || !cfg.audiobookQualityProfileId || !cfg.ebookMetadataProfileId || !cfg.audiobookMetadataProfileId) {
    throw new UserError('chaptarr_incomplete');
  }
  return cfg;
}

export async function chaptarrAvailability(book, conf = state.settings?.chaptarr) {
  if (!chaptarrEnabled(conf) || !book?.title) return { ebook: false, audiobook: false };
  const term = lookupTerm(book);
  if (!term) return { ebook: false, audiobook: false };
  try {
    return await cached(`chaptarr:avail:${trimUrl(conf.url)}:${term.toLowerCase()}`, 60e3, async () => {
      const hits = await chaptarrFetch(conf, `/api/v1/book/lookup?term=${encodeURIComponent(term)}`, { timeout: 30000 });
      const hit = pickLookup(hits, book);
      return {
        ebook: (hit?.localEbookBooks || []).some((row) => row?.hasFiles),
        audiobook: (hit?.localAudiobookBooks || []).some((row) => row?.hasFiles),
      };
    });
  } catch (e) {
    logWarn('Chaptarr availability:', e.params?.message || e.code || e.message);
    return { ebook: false, audiobook: false };
  }
}

async function findAuthor(conf, hit) {
  const authors = await chaptarrFetch(conf, '/api/v1/author', { timeout: 30000 });
  const list = Array.isArray(authors) ? authors : [];
  const id = Number(hit?.author?.id || hit?.authorId) || 0;
  if (id) {
    const byId = list.find((a) => a.id === id);
    if (byId) return byId;
  }
  const fid = hit?.author?.foreignAuthorId || '';
  if (fid) {
    const byFid = list.find((a) => a.foreignAuthorId === fid);
    if (byFid) return byFid;
  }
  const want = authorKey(hit?.author?.authorName || '');
  const named = list.filter((a) => authorKey(a.authorName) === want);
  return named.length === 1 ? named[0] : null;
}

async function booksForAuthor(conf, authorId) {
  if (!authorId) return [];
  const books = await chaptarrFetch(conf, `/api/v1/book?authorId=${authorId}`, { timeout: 30000 });
  return Array.isArray(books) ? books : [];
}

function editionForAdd(ed) {
  return {
    ...ed,
    monitored: true,
    links: Array.isArray(ed?.links) ? ed.links : [],
    images: Array.isArray(ed?.images) ? ed.images : [],
  };
}

async function ensureAuthorFormat(conf, author, mediaType, cfg) {
  if (!author?.id) return author;
  const media = mediaOf(mediaType);
  const needsAudio = media === 'audiobook' && (!author.audiobookRootFolderPath || !author.audiobookQualityProfileId || !author.audiobookMetadataProfileId || author.audiobookMonitorFuture === false);
  const needsEbook = media === 'ebook' && (!author.ebookRootFolderPath || !author.ebookQualityProfileId || !author.ebookMetadataProfileId || author.ebookMonitorFuture === false);
  if (!needsAudio && !needsEbook) return author;
  const full = await chaptarrFetch(conf, `/api/v1/author/${author.id}`);
  const patch = {
    ...full,
    monitored: true,
    ebookRootFolderPath: full.ebookRootFolderPath || cfg.ebookRoot,
    audiobookRootFolderPath: full.audiobookRootFolderPath || cfg.audiobookRoot,
    ebookQualityProfileId: full.ebookQualityProfileId || cfg.ebookQualityProfileId,
    audiobookQualityProfileId: full.audiobookQualityProfileId || cfg.audiobookQualityProfileId,
    ebookMetadataProfileId: full.ebookMetadataProfileId || cfg.ebookMetadataProfileId,
    audiobookMetadataProfileId: full.audiobookMetadataProfileId || cfg.audiobookMetadataProfileId,
    ebookMonitorFuture: media === 'ebook' ? true : full.ebookMonitorFuture,
    audiobookMonitorFuture: media === 'audiobook' ? true : full.audiobookMonitorFuture,
  };
  return chaptarrFetch(conf, `/api/v1/author/${author.id}`, { method: 'PUT', body: patch });
}

async function monitorAndSearch(conf, bookId) {
  await chaptarrFetch(conf, '/api/v1/book/monitor', { method: 'PUT', body: { bookIds: [bookId], monitored: true } });
  const fresh = await chaptarrFetch(conf, `/api/v1/book/${bookId}`);
  await chaptarrFetch(conf, '/api/v1/command', { method: 'POST', body: { name: 'BookSearch', bookIds: [bookId] } });
  uncache('chaptarr:library:');
  return fresh;
}

async function addBook(conf, hit, book, mediaType, cfg, author) {
  const media = mediaOf(mediaType);
  const quality = media === 'audiobook' ? cfg.audiobookQualityProfileId : cfg.ebookQualityProfileId;
  const metadata = media === 'audiobook' ? cfg.audiobookMetadataProfileId : cfg.ebookMetadataProfileId;
  const root = media === 'audiobook' ? cfg.audiobookRoot : cfg.ebookRoot;
  const authorName = hit.author?.authorName || (book.authors || [])[0] || '';
  const body = {
    foreignBookId: hit.foreignBookId,
    title: hit.title || book.title,
    titleSlug: hit.titleSlug || '',
    monitored: true,
    anyEditionOk: true,
    mediaType: media,
    ebookMonitored: media === 'ebook',
    audiobookMonitored: media === 'audiobook',
    rootFolderPath: root,
    ebookQualityProfileId: cfg.ebookQualityProfileId,
    audiobookQualityProfileId: cfg.audiobookQualityProfileId,
    ebookMetadataProfileId: cfg.ebookMetadataProfileId,
    audiobookMetadataProfileId: cfg.audiobookMetadataProfileId,
    ebookRootFolderPath: cfg.ebookRoot,
    audiobookRootFolderPath: cfg.audiobookRoot,
    authorId: author?.id || undefined,
    author: {
      id: author?.id || 0,
      authorName,
      foreignAuthorId: hit.author?.foreignAuthorId || author?.foreignAuthorId || '',
      qualityProfileId: quality,
      metadataProfileId: metadata,
      rootFolderPath: root,
      ebookQualityProfileId: cfg.ebookQualityProfileId,
      audiobookQualityProfileId: cfg.audiobookQualityProfileId,
      ebookMetadataProfileId: cfg.ebookMetadataProfileId,
      audiobookMetadataProfileId: cfg.audiobookMetadataProfileId,
      ebookRootFolderPath: cfg.ebookRoot,
      audiobookRootFolderPath: cfg.audiobookRoot,
      ebookMonitorFuture: media === 'ebook' || !!author?.ebookMonitorFuture,
      audiobookMonitorFuture: media === 'audiobook' || !!author?.audiobookMonitorFuture,
      monitored: true,
      addOptions: { monitor: 'specificBook' },
    },
    addOptions: { searchForNewBook: true },
    editions: (hit.editions || []).map(editionForAdd),
  };
  return chaptarrFetch(conf, '/api/v1/book', { method: 'POST', body, timeout: 60000 });
}

async function waitForBook(conf, authorId, book, mediaType) {
  for (let i = 0; i < 8; i++) {
    const rows = await booksForAuthor(conf, authorId);
    const match = matchLibraryBook(rows, book, mediaType);
    if (match) return match;
    await new Promise((r) => setTimeout(r, 1500));
  }
  return null;
}

export async function fulfillInChaptarr(book, mediaType, conf = state.settings?.chaptarr) {
  const c = confOf(conf);
  const media = mediaOf(mediaType);
  const cfg = await libraryConfig(c);
  const term = lookupTerm(book);
  if (!term) throw new UserError('chaptarr_not_found');
  const hits = await chaptarrFetch(c, `/api/v1/book/lookup?term=${encodeURIComponent(term)}`, { timeout: 30000 });
  const hit = pickLookup(hits, book);
  if (!hit?.foreignBookId) throw new UserError('chaptarr_not_found');
  let author = await findAuthor(c, hit);
  if (author) author = await ensureAuthorFormat(c, author, media, cfg);
  const localRows = media === 'audiobook' ? (hit.localAudiobookBooks || []) : (hit.localEbookBooks || []);
  const existingRows = author ? await booksForAuthor(c, author.id) : [];
  let row = matchLibraryBook(existingRows, { ...book, id: book.id || '' }, media)
    || matchLibraryBook(existingRows, { title: hit.title, authors: [hit.author?.authorName], id: hit.hardcoverBookId ? `HC${String(hit.hardcoverBookId).replace(/^hc:/, '')}` : book.id }, media)
    || localRows.find((item) => item?.id) || null;
  if (row?.id && row.hasFiles === undefined) row = existingRows.find((item) => item.id === row.id) || await chaptarrFetch(c, `/api/v1/book/${row.id}`).catch(() => row);
  if (row && bookHasFile(row)) return { bookId: row.id, authorId: row.authorId || author?.id, available: true, title: row.title };
  if (!row) {
    const added = await addBook(c, hit, book, media, cfg, author);
    if (added?.id) row = added;
    else {
      author = author || await findAuthor(c, hit);
      row = await waitForBook(c, author?.id, book, media);
    }
  }
  if (!row?.id) throw new UserError('chaptarr_error', { message: 'Chaptarr did not return the requested book' });
  if (bookHasFile(row)) return { bookId: row.id, authorId: row.authorId || author?.id, available: true, title: row.title };
  const monitored = await monitorAndSearch(c, row.id);
  return { bookId: row.id, authorId: row.authorId || author?.id || monitored?.authorId, available: bookHasFile(monitored), title: row.title };
}

export async function chaptarrBookState(bookId, conf = state.settings?.chaptarr) {
  const c = confOf(conf);
  const book = await chaptarrFetch(c, `/api/v1/book/${bookId}`, { timeout: 15000 });
  if (bookHasFile(book)) return { state: 'available', progress: 100, book };
  const queue = await chaptarrFetch(c, '/api/v1/queue?page=1&pageSize=200', { timeout: 15000 }).catch(() => ({ records: [] }));
  const item = (queue?.records || []).find((q) => Number(q.bookId) === Number(bookId));
  if (!item) return { state: 'searching', progress: 0, book };
  const failed = /fail|error/i.test(`${item.status || ''} ${item.trackedDownloadStatus || ''} ${item.trackedDownloadState || ''}`);
  if (failed) return { state: 'failed', progress: 0, message: item.errorMessage || item.status, book };
  const size = Number(item.size) || 0;
  const left = Number(item.sizeleft) || 0;
  const progress = size > 0 ? Math.max(0, Math.min(99, Math.round(((size - left) / size) * 100))) : 0;
  const importing = /import|completed/i.test(`${item.trackedDownloadState || ''} ${item.status || ''}`);
  return {
    state: importing ? 'processing' : 'downloading',
    progress,
    eta: item.timeleft || '',
    release: { title: item.title, size, indexer: item.indexer || 'Chaptarr', protocol: item.protocol || '', format: item.quality?.quality?.name || '' },
    book,
  };
}
