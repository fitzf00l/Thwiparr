const view = document.getElementById('view');
const authBox = document.getElementById('auth');
const appBox = document.getElementById('app');
const bootBox = document.getElementById('boot-loading');
const ERRORS = {
  login_failed: 'Wrong username or password.',
  login_rate_limited: 'Too many sign-in attempts. Wait a few minutes.',
  login_disabled: 'This account is disabled.',
  password_short: 'Enter a password.',
  invalid_username: 'Pick a longer username.',
  username_taken: 'That username is already taken.',
  password_mismatch: 'The passwords do not match.',
  setup_required: 'Create the owner account first.',
  already_requested: 'This issue is already requested.',
  already_available: 'This issue is already in the library.',
  no_comic_files: 'The download did not contain a comic file (CBZ, CBR, CB7, or PDF).',
  indexer_not_configured: 'Add Prowlarr or an indexer in Settings first.',
  not_found: 'No matching release was found.',
  no_client: 'No download client is configured for this release type.',
  unauthorized: 'Please sign in.',
  forbidden: 'You do not have permission to do that.',
  comicvine_not_configured: 'Add a Comic Vine API key in Settings first.',
  comicvine_bad_key: 'Comic Vine rejected the API key.',
  comicvine_unreachable: 'Comic Vine is not reachable.',
  comicvine_rate_limited: 'Comic Vine rate-limited this request. Try again in a moment.',
  comicvine_error: 'Comic Vine returned an error.',
  mylar_incomplete: 'Add the Mylar address and API key in Settings first.',
  mylar_bad_key: 'Mylar rejected the API key.',
  mylar_unreachable: 'Mylar is not reachable.',
  mylar_not_found: 'Mylar could not match this issue.',
  mylar_error: 'Mylar returned an error.',
  issuarr_incomplete: 'Add the Issuarr address and API key in Settings first.',
  issuarr_bad_key: 'Issuarr rejected the API key.',
  issuarr_unreachable: 'Issuarr is not reachable.',
  issuarr_not_found: 'Issuarr could not match this issue.',
  issuarr_error: 'Issuarr returned an error.',
  prowlarr_incomplete: 'Add the Prowlarr address and API key first.',
  prowlarr_bad_key: 'Prowlarr rejected the API key.',
  prowlarr_unreachable: 'Prowlarr is not reachable.',
  prowlarr_timeout: 'Prowlarr timed out.',
  indexer_incomplete: 'Add the indexer address and API key first.',
  indexer_unreachable: 'The indexer is not reachable.',
  indexer_bad_key: 'The indexer rejected the API key.',
  indexer_error: 'The indexer returned an error.',
  invalid_author: 'That creator could not be found.',
  invalid_series: 'That series could not be found.',
  invalid_book: 'That issue could not be found.',
  library_scan_failed: 'The library folder could not be scanned.',
  upstream: 'A connected service failed.',
};

let status = { user: null, setupRequired: false };
let config = {};
let requestFilter = 'all';
let settingsTab = 'general';
let wizardStep = 0;
let wizardScan = null;
let wizardPicks = { creators: {}, series: {} };

const api = async (path, opts = {}) => {
  const method = String(opts.method || 'GET').toUpperCase();
  const mutating = method !== 'GET' && method !== 'HEAD';
  const r = await fetch(path, {
    credentials: 'same-origin',
    ...opts,
    method,
    headers: mutating ? { 'Content-Type': 'application/json' } : {},
    body: mutating ? JSON.stringify(opts.body || {}) : undefined,
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) {
    const err = new Error(ERRORS[data.error] || data.params?.message || data.error || r.statusText);
    err.code = data.error;
    throw err;
  }
  return data;
};

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const cover = (src) => src || '/cover-placeholder.svg';
const can = (perm) => status.user?.role === 'admin' || !!status.user?.permissions?.[perm];
const ago = (iso) => {
  const ms = Date.now() - new Date(iso || 0).getTime();
  if (!iso || Number.isNaN(ms)) return '';
  const m = Math.max(1, Math.round(ms / 60000));
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h} h ago`;
  return `${Math.round(h / 24)} days ago`;
};
const statusLabel = (st) => ({
  pending: 'Pending approval', searching: 'Searching', downloading: 'Downloading', processing: 'Importing',
  available: 'Available', not_found: 'Not found', failed: 'Failed', declined: 'Declined',
}[st] || st);
const badge = (st, progress) => {
  const state = st?.state || st;
  if (!state) return '';
  const extra = (progress || st?.progress) && ['downloading', 'processing'].includes(state) ? ` ${progress || st.progress}%` : '';
  return `<span class="badge ${esc(state)}">${esc(statusLabel(state))}${extra}</span>`;
};
const credits = (book) => {
  const writers = book.writers || [];
  const artists = book.artists || [];
  if (writers.length || artists.length) return [...writers, ...artists.filter((n) => !writers.includes(n))].join(', ');
  return (book.authors || []).join(', ');
};

function setChrome(on) {
  bootBox.hidden = true;
  authBox.hidden = on;
  appBox.hidden = !on;
  document.getElementById('nav-users').hidden = status.user?.role !== 'admin';
  document.getElementById('nav-settings').hidden = status.user?.role !== 'admin';
  document.getElementById('admin-label').hidden = status.user?.role !== 'admin';
  document.getElementById('who').textContent = status.user ? status.user.username : '';
  document.getElementById('catalog-credit').textContent = `Catalog data from ${config.catalog || 'Comic Vine'}`;
}

function markNav() {
  const hash = location.hash.replace(/^#/, '') || '/';
  const key = hash.startsWith('/book') || hash.startsWith('/search') || hash.startsWith('/series') ? 'discover'
    : hash.startsWith('/requests') || hash.startsWith('/manual') ? 'requests'
      : hash.startsWith('/lists') ? 'lists'
        : hash === '/authors' || hash.startsWith('/authors?') || hash.startsWith('/author/') ? 'authors'
          : hash.startsWith('/users') ? 'users'
            : hash.startsWith('/settings') ? 'settings'
              : hash.startsWith('/setup') ? 'authors'
                : hash.startsWith('/more') ? 'more' : 'discover';
  document.querySelectorAll('[data-nav]').forEach((a) => a.classList.toggle('active', a.dataset.nav === key));
}

function formatBadges(book) {
  const lib = book.library || {};
  return `<div class="formats">${lib.comic?.state === 'available' ? '<span class="badge available">in library</span>' : ''}</div>`;
}

function card(book) {
  return `<a class="card" href="#/book/${esc(book.id)}">
    <img src="${esc(cover(book.cover))}" alt="" loading="lazy" onerror="this.src='/cover-placeholder.svg'">
    <div class="meta"><div class="title">${esc(book.title)}</div><div class="sub">${esc(credits(book) || book.publisher || '')}</div>${badge(book.status)}${formatBadges(book)}</div>
  </a>`;
}

async function refreshStatus() {
  status = await api('/api/status');
  if (status.user) {
    if (appBox.hidden) {
      setChrome(true);
      markNav();
      view.innerHTML = '<p class="muted">Loading…</p>';
    }
    config = await api('/api/config').catch(() => ({}));
  }
}

function authShell(title, subtitle, formHtml) {
  return `<div class="auth"><div class="auth-card">
    <div class="auth-brand"><img src="/logo.svg?v=thwip7" alt="" width="52" height="52"><span>Thwiparr</span></div>
    <h1>${title}</h1>
    <p class="muted">${subtitle}</p>
    ${formHtml}
  </div></div>`;
}

function renderSetup() {
  setChrome(false);
  authBox.hidden = false;
  authBox.innerHTML = authShell('Create account', 'Create the owner account to start requesting comics.', `
    <form id="setup-form" class="auth-form">
      <label class="field"><span>Username</span><input name="username" autocomplete="username" required autofocus></label>
      <label class="field"><span>Password</span><input name="password" type="password" autocomplete="new-password" required></label>
      <div class="err" id="form-err" hidden></div>
      <button class="btn" type="submit">Create account</button>
    </form>`);
  document.getElementById('setup-form').onsubmit = async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const errEl = document.getElementById('form-err');
    try {
      await api('/api/setup', { method: 'POST', body: { username: fd.get('username'), password: fd.get('password') } });
      location.hash = '#/';
      await boot();
    } catch (err) { errEl.hidden = false; errEl.textContent = err.message; }
  };
}

function renderLogin() {
  setChrome(false);
  authBox.hidden = false;
  authBox.innerHTML = authShell('Sign in', 'Use your Thwiparr account.', `
    <form id="login-form" class="auth-form">
      <label class="field"><span>Username</span><input name="username" autocomplete="username" required autofocus></label>
      <label class="field"><span>Password</span><input name="password" type="password" autocomplete="current-password" required></label>
      <label class="check"><input type="checkbox" name="remember"> Keep me signed in</label>
      <div class="err" id="form-err" hidden></div>
      <button class="btn" type="submit">Sign in</button>
      <button class="btn secondary" type="button" id="to-register">Create account</button>
    </form>`);
  document.getElementById('login-form').onsubmit = async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const errEl = document.getElementById('form-err');
    try {
      await api('/api/auth/login', { method: 'POST', body: { username: fd.get('username'), password: fd.get('password'), remember: fd.get('remember') === 'on' } });
      await boot();
    } catch (err) { errEl.hidden = false; errEl.textContent = err.message; }
  };
  document.getElementById('to-register').onclick = () => renderRegister();
}

function renderRegister() {
  setChrome(false);
  authBox.hidden = false;
  authBox.innerHTML = authShell('Create account', 'Pick a username and password.', `
    <form id="register-form" class="auth-form">
      <label class="field"><span>Username</span><input name="username" autocomplete="username" required autofocus></label>
      <label class="field"><span>Password</span><input name="password" type="password" autocomplete="new-password" required></label>
      <label class="field"><span>Confirm password</span><input name="confirm" type="password" autocomplete="new-password" required></label>
      <div class="err" id="form-err" hidden></div>
      <button class="btn" type="submit">Create account</button>
      <button class="btn secondary" type="button" id="to-login">Back to sign in</button>
    </form>`);
  document.getElementById('register-form').onsubmit = async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const errEl = document.getElementById('form-err');
    if (fd.get('password') !== fd.get('confirm')) {
      errEl.hidden = false;
      errEl.textContent = ERRORS.password_mismatch;
      return;
    }
    try {
      await api('/api/auth/register', { method: 'POST', body: { username: fd.get('username'), password: fd.get('password') } });
      await boot();
    } catch (err) { errEl.hidden = false; errEl.textContent = err.message; }
  };
  document.getElementById('to-login').onclick = () => renderLogin();
}

function rowsHtml(rows) {
  return rows.map((r) => `<div class="row-head"><h2>${esc(r.title)}</h2><span class="count">${r.items.length}</span></div>
    <div class="row" data-row="${esc(r.id || '')}">${r.items.map(card).join('') || '<p class="muted">Nothing here yet.</p>'}</div>`).join('');
}

function setupBanner() {
  const lib = status.library;
  if (!lib?.offerWizard) return '';
  const empty = lib.empty ? ' The library folder is empty.' : '';
  const unfinished = lib.wizardCompleted ? '' : ' Library setup has not been finished.';
  return `<div class="setup-banner">
    <p>Add creators and series you already own.${empty}${unfinished}</p>
    <div class="actions" style="margin:0">
      <a class="btn" href="#/setup">Open library setup</a>
      ${lib.wizardCompleted ? '' : '<button type="button" class="btn secondary" id="skip-setup">Not now</button>'}
    </div>
  </div>`;
}

function bindSetupBanner() {
  const skip = document.getElementById('skip-setup');
  if (skip) skip.onclick = () => {
    sessionStorage.setItem('thwiparr.wizardSkip', '1');
    if (status.library) status.library.offerWizard = false;
    rememberDiscoverPlace();
    renderDiscover();
  };
}

const DISCOVER_FILTERS_KEY = 'thwiparr.discoverFilters';
let discoverFilters = loadDiscoverFilters();
let discoverGenres = [];

function loadDiscoverFilters() {
  try {
    const saved = JSON.parse(localStorage.getItem(DISCOVER_FILTERS_KEY) || '{}');
    return {
      from: String(saved.from || ''),
      to: String(saved.to || ''),
      publisher: String(saved.publisher || ''),
      genre: String(saved.genre || ''),
    };
  } catch {
    return { from: '', to: '', publisher: '', genre: '' };
  }
}

function saveDiscoverFilters() {
  localStorage.setItem(DISCOVER_FILTERS_KEY, JSON.stringify(discoverFilters));
}

function discoverFiltersActive() {
  return !!(discoverFilters.from || discoverFilters.to || discoverFilters.publisher || discoverFilters.genre);
}

function discoverQuery(extra = {}) {
  const params = new URLSearchParams();
  if (discoverFilters.from) params.set('from', discoverFilters.from);
  if (discoverFilters.to) params.set('to', discoverFilters.to);
  if (discoverFilters.publisher) params.set('publisher', discoverFilters.publisher);
  if (discoverFilters.genre) params.set('genre', discoverFilters.genre);
  for (const [key, value] of Object.entries(extra)) if (value) params.set(key, value);
  const query = params.toString();
  return query ? `?${query}` : '';
}

function discoverFiltersHtml() {
  const genres = discoverGenres.length ? discoverGenres : (config.genres || []).map((id) => ({ id, name: String(id).replace(/_/g, ' ') }));
  return `<form class="discover-filters" id="discover-filters">
    <label>From<input name="from" type="date" value="${esc(discoverFilters.from)}"></label>
    <label>To<input name="to" type="date" value="${esc(discoverFilters.to)}"></label>
    <label>Publisher<input name="publisher" type="text" value="${esc(discoverFilters.publisher)}" placeholder="Any publisher" autocomplete="off"></label>
    <label>Genre<select name="genre"><option value="">Any genre</option>${genres.map((g) => `<option value="${esc(g.id)}" ${discoverFilters.genre === g.id ? 'selected' : ''}>${esc(g.name)}</option>`).join('')}</select></label>
    <button type="button" class="btn secondary" id="discover-clear">Clear</button>
  </form>`;
}

function readDiscoverFilters(form) {
  const data = new FormData(form);
  discoverFilters = {
    from: String(data.get('from') || ''),
    to: String(data.get('to') || ''),
    publisher: String(data.get('publisher') || '').trim(),
    genre: String(data.get('genre') || ''),
  };
  saveDiscoverFilters();
}

function bindDiscoverFilters() {
  const form = document.getElementById('discover-filters');
  if (!form) return;
  const apply = () => { readDiscoverFilters(form); forgetDiscoverPlace(); renderDiscover(); };
  form.onchange = apply;
  form.onsubmit = (e) => { e.preventDefault(); apply(); };
  document.getElementById('discover-clear').onclick = () => {
    discoverFilters = { from: '', to: '', publisher: '', genre: '' };
    saveDiscoverFilters();
    forgetDiscoverPlace();
    renderDiscover();
  };
}

let discoverRun = 0;
let discoverMem = { query: '', rows: [] };
let discoverPlace = { query: '', y: 0, rows: {} };

function rememberDiscoverPlace() {
  const box = document.getElementById('discover-rows');
  if (!box) return;
  const rows = {};
  for (const el of box.querySelectorAll('.row[data-row]')) {
    if (el.dataset.row) rows[el.dataset.row] = el.scrollLeft;
  }
  discoverPlace = { query: discoverQuery(), y: window.scrollY, rows };
}

function restoreDiscoverRows(root = document) {
  if (discoverPlace.query !== discoverQuery()) return;
  const apply = () => {
    for (const el of root.querySelectorAll('.row[data-row]')) {
      const left = discoverPlace.rows[el.dataset.row];
      if (left) el.scrollLeft = left;
    }
  };
  apply();
  requestAnimationFrame(apply);
}

function restoreDiscoverPage() {
  if (discoverPlace.query !== discoverQuery()) return;
  const y = discoverPlace.y || 0;
  window.scrollTo(0, y);
  requestAnimationFrame(() => window.scrollTo(0, y));
}

function forgetDiscoverPlace() {
  discoverPlace = { query: '', y: 0, rows: {} };
}

function rememberDiscoverRows(rows) {
  discoverMem = {
    query: discoverQuery(),
    rows: rows.map((row) => ({ ...row, items: Array.isArray(row.items) ? row.items.slice() : row.items })),
  };
}

function paintDiscoverSlot(slot, row) {
  slot.innerHTML = row.items
    ? rowsHtml([row])
    : `<div data-loading><div class="row-head"><h2>${esc(row.title)}</h2></div><p class="row-placeholder">Loading…</p></div>`;
  if (slot.isConnected) restoreDiscoverRows(slot);
}

function paintDiscoverRows(box, rows) {
  box.innerHTML = '';
  const slots = rows.map((row) => {
    const slot = document.createElement('section');
    paintDiscoverSlot(slot, row);
    box.append(slot);
    return slot;
  });
  restoreDiscoverRows(box);
  return slots;
}

async function renderDiscover() {
  const run = ++discoverRun;
  const banner = sessionStorage.getItem('thwiparr.wizardSkip') === '1' ? '' : setupBanner();
  if (!discoverGenres.length) discoverGenres = await api('/api/genres').catch(() => []);
  if (run !== discoverRun) return;
  const cached = discoverMem.query === discoverQuery() ? discoverMem.rows : [];
  view.innerHTML = `${banner}${discoverFiltersHtml()}<div id="discover-rows">${cached.length ? '' : '<p class="muted">Loading catalog…</p>'}</div>`;
  bindSetupBanner();
  bindDiscoverFilters();
  const box = document.getElementById('discover-rows');
  const live = () => run === discoverRun && box.isConnected;
  let current = cached;
  let slots = cached.length ? paintDiscoverRows(box, cached) : [];
  if (cached.length) restoreDiscoverPage();
  const rows = await api(`/api/discover/rows${discoverQuery()}`);
  if (!live()) return;
  current = rows.map((row) => {
    const prev = current.find((r) => r.id === row.id);
    return row.items ? row : (prev?.items?.length ? { ...row, items: prev.items } : row);
  });
  slots = paintDiscoverRows(box, current);
  rememberDiscoverRows(current.filter((row) => row.items));
  restoreDiscoverPage();
  let failure = null;
  for (const [i, row] of current.entries()) {
    if (row.items) continue;
    try {
      const loaded = await api(`/api/discover/row${discoverQuery({ id: row.id })}`);
      if (!live()) return;
      if (loaded.items?.length) {
        current[i] = loaded;
        paintDiscoverSlot(slots[i], loaded);
        rememberDiscoverRows(current.filter((item) => item.items));
      } else slots[i].remove();
    } catch (err) {
      if (!live()) return;
      if (err.code === 'unauthorized') throw err;
      failure = err;
      slots[i].remove();
    }
  }
  if (live()) restoreDiscoverPage();
  if (live() && !box.children.length) {
    box.innerHTML = failure
      ? `<p class="err">${esc(failure.message)}</p>`
      : `<p class="muted">${discoverFiltersActive() ? 'No comics match these filters.' : 'Nothing to discover yet.'}</p>`;
  }
}

async function renderLists() {
  view.innerHTML = `<h1>Recent</h1><p class="lead">Recently dated issues from the catalog.</p><p class="muted">Loading…</p>`;
  const rows = await api('/api/lists');
  view.innerHTML = `<h1>Recent</h1><p class="lead">Recently dated issues from the catalog.</p>` +
    (rows.length ? rowsHtml(rows) : '<p class="muted">No recent issues yet. Add a Comic Vine key in Settings for the full catalog.</p>');
}

async function renderSearch(q = '', genre = '') {
  view.innerHTML = `<h1>Search</h1><p class="lead">${q ? `Results for “${esc(q)}”` : 'Series, issue, creator, or publisher.'}</p><div id="results"><p class="muted">${q || genre ? 'Searching…' : 'Type a title above.'}</p></div>`;
  if (!q && !genre) return;
  const [items, authors, series] = await Promise.all([
    api(`/api/search?q=${encodeURIComponent(q)}&genre=${encodeURIComponent(genre)}`),
    q ? api(`/api/authors?q=${encodeURIComponent(q)}`).catch(() => []) : [],
    q ? api(`/api/series?q=${encodeURIComponent(q)}`).catch(() => []) : [],
  ]);
  const authorHtml = authors.length ? `<h2>Creators</h2><div class="author-grid">${authors.map(authorCard).join('')}</div>` : '';
  const seriesHtml = series.length ? `<h2>Series</h2><div class="author-grid">${series.map(seriesCard).join('')}</div>` : '';
  document.getElementById('results').innerHTML = `${authorHtml}${seriesHtml}<h2>Issues</h2>` + (items.length ? `<div class="grid">${items.map(card).join('')}</div>` : '<p class="muted">No matches.</p>');
}

const authorIdOf = (author) => author.foreignId || author.id;
function authorCard(author) {
  return `<a class="author-card" href="#/author/${esc(authorIdOf(author))}">
    <img src="${esc(cover(author.image))}" alt="" onerror="this.src='/cover-placeholder.svg'">
    <div><strong>${esc(author.name)}</strong><div class="muted">${esc(author.booksCount || 0)} issues</div></div>
  </a>`;
}
function seriesCard(series) {
  return `<a class="author-card" href="#/series/${esc(series.id)}">
    <img src="${esc(cover(series.cover))}" alt="" onerror="this.src='/cover-placeholder.svg'">
    <div><strong>${esc(series.name)}</strong><div class="muted">${esc(series.publisher || series.author || '')}${series.booksCount ? ` · ${esc(series.booksCount)} issues` : ''}</div></div>
  </a>`;
}

function bulkButtons() {
  if (!can('request')) return '';
  return `<div class="actions"><button class="btn" data-bulk="comic">Request all issues</button></div>`;
}

async function renderAuthors(q = '') {
  const [watches, library] = await Promise.all([api('/api/watches'), api('/api/library?owned=1').catch(() => ({ owned: { creators: [], series: [] } }))]);
  const ownedCreators = library.owned?.creators || [];
  const ownedSeries = library.owned?.series || [];
  view.innerHTML = `<h1>Creators</h1>
    <p class="lead">Request issues by a writer or artist, or watch a series for new issues.</p>
    <div class="actions"><a class="btn secondary" href="#/setup">Library setup</a></div>
    <form class="search" id="author-search"><input id="author-q" type="search" placeholder="Search creators" value="${esc(q)}"></form>
    <h2>In your library</h2>
    ${ownedCreators.length ? `<div class="author-grid">${ownedCreators.map((a) => `<a class="author-card" href="${a.id ? `#/author/${esc(a.id)}` : '#/setup'}">
      <img src="/cover-placeholder.svg" alt="">
      <div><strong>${esc(a.name)}</strong><div class="muted">${esc(a.booksCount || 0)} issue${a.booksCount === 1 ? '' : 's'} already owned</div></div>
    </a>`).join('')}</div>` : '<p class="muted">No owned creators recorded yet.</p>'}
    ${ownedSeries.length ? `<h2>Owned series</h2><div class="author-grid">${ownedSeries.map((s) => `<a class="author-card" href="${s.id ? `#/series/${esc(s.id)}` : '#/setup'}">
      <img src="/cover-placeholder.svg" alt="">
      <div><strong>${esc(s.name)}</strong><div class="muted">${s.booksCount ? `${esc(s.booksCount)} issue${s.booksCount === 1 ? '' : 's'}` : ''}</div></div>
    </a>`).join('')}</div>` : ''}
    <h2>Watching</h2>
    <div id="watch-list">${watches.map((w) => `<div class="author-card">
      <img src="/cover-placeholder.svg" alt="">
      <div><a class="series-link" href="#/${w.kind === 'series' ? 'series' : 'author'}/${esc(w.seriesId || w.authorId)}"><strong>${esc(w.seriesName || w.authorName)}</strong></a>
      <div class="muted">${esc(w.kind || 'creator')} · ${esc(w.requestedBy?.username || '')}</div></div>
      <button class="btn secondary" data-unwatch="${esc(w.id)}">Stop</button>
    </div>`).join('') || '<p class="muted">No watches yet.</p>'}</div>
    <h2>Search</h2><div id="author-results"><p class="muted">${q ? 'Searching…' : 'Search for a creator.'}</p></div>`;
  document.getElementById('author-search').onsubmit = (e) => {
    e.preventDefault();
    location.hash = `#/authors?q=${encodeURIComponent(document.getElementById('author-q').value.trim())}`;
  };
  view.querySelectorAll('[data-unwatch]').forEach((b) => b.onclick = async () => {
    await api(`/api/watches/${b.dataset.unwatch}`, { method: 'DELETE' });
    renderAuthors(q);
  });
  if (!q) return;
  const authors = await api(`/api/authors?q=${encodeURIComponent(q)}`);
  document.getElementById('author-results').innerHTML = authors.length ? `<div class="author-grid">${authors.map(authorCard).join('')}</div>` : '<p class="muted">No creators found.</p>';
}

async function renderAuthor(id) {
  view.innerHTML = `<p class="muted">Loading creator…</p>`;
  const author = await api(`/api/author/${id}`);
  view.innerHTML = `<div class="author-hero">
      <img src="${esc(cover(author.image))}" alt="" onerror="this.src='/cover-placeholder.svg'">
      <div>
        <h1>${esc(author.name)}</h1>
        <p class="muted">${esc(author.booksCount || author.books?.length || 0)} issues</p>
        <p>${esc(author.overview || 'No biography.')}</p>
        ${bulkButtons()}
        ${can('request') ? `<div class="actions">
          ${author.watch ? `<button class="btn secondary" id="unwatch-btn">Stop watching</button>` : `<button class="btn secondary" id="watch-btn">Watch new issues</button>`}
        </div>` : ''}
      </div>
    </div>
    <h2>Issues</h2>
    <div class="grid">${(author.books || []).map(card).join('') || '<p class="muted">No issues listed.</p>'}</div>`;
  view.querySelectorAll('[data-bulk]').forEach((b) => b.onclick = async () => {
    if (!confirm(`Request missing issues by ${author.name}? This can create many requests.`)) return;
    b.disabled = true;
    try {
      const r = await api('/api/requests/author', { method: 'POST', body: { authorId: id } });
      alert(`Requested ${r.created}. Skipped ${r.skipped} already requested or available.`);
      await renderAuthor(id);
    } catch (err) { alert(err.message); b.disabled = false; }
  });
  const watchBtn = document.getElementById('watch-btn');
  if (watchBtn) watchBtn.onclick = async () => {
    await api('/api/watches', { method: 'POST', body: { authorId: id } });
    await renderAuthor(id);
  };
  const unwatchBtn = document.getElementById('unwatch-btn');
  if (unwatchBtn) unwatchBtn.onclick = async () => {
    await api(`/api/watches/${author.watch.id}`, { method: 'DELETE' });
    await renderAuthor(id);
  };
}

async function renderSeries(id) {
  view.innerHTML = `<p class="muted">Loading series…</p>`;
  const series = await api(`/api/series/${id}`);
  view.innerHTML = `<h1>${esc(series.name)}</h1>
    <p class="lead">${esc(series.publisher || series.author || '')}${series.year ? ` · ${esc(series.year)}` : ''}${series.books?.length ? ` · ${esc(series.books.length)} issues` : ''}</p>
    <p>${esc(series.overview || '')}</p>
    ${bulkButtons()}
    ${can('request') ? `<div class="actions">${series.watch ? `<button class="btn secondary" id="unwatch-btn">Stop watching</button>` : `<button class="btn secondary" id="watch-series">Watch new issues</button>`}</div>` : ''}
    <div class="grid">${(series.books || []).map(card).join('') || '<p class="muted">No issues listed.</p>'}</div>`;
  view.querySelectorAll('[data-bulk]').forEach((b) => b.onclick = async () => {
    if (!confirm(`Request missing issues in ${series.name}?`)) return;
    b.disabled = true;
    try {
      const r = await api('/api/requests/series', { method: 'POST', body: { seriesId: id } });
      alert(`Requested ${r.created}. Skipped ${r.skipped} already requested or available.`);
      await renderSeries(id);
    } catch (err) { alert(err.message); b.disabled = false; }
  });
  const watchBtn = document.getElementById('watch-series');
  if (watchBtn) watchBtn.onclick = async () => {
    await api('/api/watches', { method: 'POST', body: { seriesId: id } });
    await renderSeries(id);
  };
  const unwatchBtn = document.getElementById('unwatch-btn');
  if (unwatchBtn) unwatchBtn.onclick = async () => {
    await api(`/api/watches/${series.watch.id}`, { method: 'DELETE' });
    await renderSeries(id);
  };
}

async function renderBook(id, editionFromHash = '') {
  view.innerHTML = `<p class="muted">Loading issue…</p>`;
  const qs = new URLSearchParams();
  if (editionFromHash) qs.set('edition', editionFromHash);
  const book = await api(`/api/book/${id}?${qs}`);
  let editionId = editionFromHash || book.editionId || book.request?.book?.editionId || '';
  const req = book.request;
  const lib = book.library?.comic;
  const draw = () => {
    view.innerHTML = `<div class="book">
      <div class="book-hero">
        <img class="cover" src="${esc(cover(book.cover))}" alt="" onerror="this.src='/cover-placeholder.svg'">
        <div>
          <div class="chips">${badge(lib || req?.status, req?.progress)}${book.language ? `<span class="badge">${esc(book.language)}</span>` : ''}${book.year ? `<span class="badge">${esc(book.year)}</span>` : ''}${book.library?.comic?.state === 'available' ? '<span class="badge available">in library</span>' : ''}</div>
          <h1>${esc(book.title)}</h1>
          ${book.series?.title ? `<p class="facts">${book.series.id ? `<a class="series-link" href="#/series/${esc(book.series.id)}">${esc(book.series.title)}</a>` : esc(book.series.title)}${book.series.seq ? `, Issue ${esc(book.series.seq)}` : ''}</p>` : ''}
          <p class="facts">${(book.writers || book.authors || []).map((name, i) => (book.writerIds || book.authorIds)?.[i] ? `<a class="series-link" href="#/author/${esc((book.writerIds || book.authorIds)[i])}">${esc(name)}</a>` : esc(name)).join(', ') || 'Unknown writer'}${(book.artists || []).length ? ` · art by ${esc(book.artists.join(', '))}` : ''}${book.publisher ? ` · ${esc(book.publisher)}` : ''}${book.year ? ` · ${esc(book.year)}` : ''}</p>
          ${req?.requestedBy ? `<p class="muted">Requested by ${esc(req.requestedBy.username)} · ${esc(ago(req.createdAt))}</p>` : ''}
          ${req?.message ? `<p class="err">${esc(ERRORS[req.message.code] || req.message.code || '')}</p>` : ''}
          <div class="actions">
            ${lib?.state !== 'available' && (!req || ['declined', 'failed', 'not_found'].includes(req.status)) && can('request') ? `<button class="btn" id="request-btn">Request issue</button>` : ''}
            ${can('manageRequests') && req?.status === 'pending' ? `<button class="btn ok" id="approve-btn">Approve</button><button class="btn secondary" id="decline-btn">Decline</button>` : ''}
            ${can('manageRequests') && !config.backend ? `<button class="btn secondary" id="releases-btn">View releases</button>` : ''}
            ${can('request') && book.series?.id ? `<button class="btn secondary" id="series-btn">Request series</button>` : ''}
            ${can('request') && (book.writerIds?.[0] || book.authorIds?.[0]) ? `<a class="btn secondary" href="#/author/${esc(book.writerIds?.[0] || book.authorIds[0])}">Creator issues</a>` : ''}
          </div>
        </div>
      </div>
      <div>
        <h2>Description</h2>
        <p>${esc(book.description || 'No description.')}</p>
        <h2>Credits</h2>
        <p class="muted">Writer: ${esc((book.writers || book.authors || []).join(', ') || '—')}</p>
        <p class="muted">Artist: ${esc((book.artists || []).join(', ') || '—')}</p>
        <div id="releases"></div>
      </div>
      <aside class="meta-card">
        <div><span>Series</span><strong>${book.series?.id ? `<a class="series-link" href="#/series/${esc(book.series.id)}">${esc(book.series.title)}</a>` : esc(book.series?.title || '—')}</strong></div>
        <div><span>Issue</span><strong>${esc(book.issue || book.series?.seq || '—')}</strong></div>
        <div><span>Volume</span><strong>${esc(book.volume || '—')}</strong></div>
        <div><span>Publisher</span><strong>${esc(book.publisher || '—')}</strong></div>
        <div><span>Writer</span><strong>${esc((book.writers || book.authors || []).join(', ') || '—')}</strong></div>
        <div><span>Artist</span><strong>${esc((book.artists || []).join(', ') || '—')}</strong></div>
        <div><span>Released</span><strong>${esc(book.year || '—')}</strong></div>
      </aside>
    </div>`;
    const reqBtn = document.getElementById('request-btn');
    if (reqBtn) reqBtn.onclick = async () => {
      reqBtn.disabled = true;
      try { await api('/api/requests', { method: 'POST', body: { bookId: id, editionId } }); await renderBook(id, editionId); }
      catch (err) { alert(err.message); reqBtn.disabled = false; }
    };
    const approveBtn = document.getElementById('approve-btn');
    if (approveBtn) approveBtn.onclick = async () => { await api(`/api/requests/${req.id}/approve`, { method: 'POST', body: {} }); await renderBook(id, editionId); };
    const declineBtn = document.getElementById('decline-btn');
    if (declineBtn) declineBtn.onclick = async () => { await api(`/api/requests/${req.id}/decline`, { method: 'POST', body: {} }); await renderBook(id, editionId); };
    const relBtn = document.getElementById('releases-btn');
    if (relBtn) relBtn.onclick = () => showReleases(id);
    const seriesBtn = document.getElementById('series-btn');
    if (seriesBtn) seriesBtn.onclick = async () => {
      if (!confirm(`Request every missing issue in ${book.series.title}?`)) return;
      seriesBtn.disabled = true;
      try {
        const r = await api('/api/requests/series', { method: 'POST', body: { seriesId: book.series.id } });
        alert(`Requested ${r.created}. Skipped ${r.skipped} already requested or available.`);
        await renderBook(id, editionId);
      } catch (err) { alert(err.message); seriesBtn.disabled = false; }
    };
  };
  draw();
}

async function showReleases(id) {
  const box = document.getElementById('releases');
  box.innerHTML = '<p class="muted">Searching indexers…</p>';
  try {
    const rel = await api(`/api/book/${id}/releases`);
    box.innerHTML = `<h2>Releases</h2>` + (rel.map((r) => `<div class="panel release">
      <strong>${esc(r.title)}</strong>
      <div class="muted">${esc(r.indexer)} · ${esc(r.protocol)} · score ${r.score} · ${r.format || 'unknown format'} ${r.ok ? '· automatic pick' : ''}</div>
      <div class="muted">${esc([...(r.plus || []), ...(r.minus || [])].join(', '))}</div>
      <button class="btn secondary" data-guid="${esc(r.guid)}">Download</button>
    </div>`).join('') || '<p class="muted">No releases found.</p>');
    box.querySelectorAll('[data-guid]').forEach((b) => b.onclick = async () => {
      await api(`/api/book/${id}/download`, { method: 'POST', body: { guid: b.dataset.guid } });
      location.hash = '#/requests';
    });
  } catch (err) { box.innerHTML = `<p class="err">${esc(err.message)}</p>`; }
}

function requestBucket(r) {
  if (r.status === 'pending') return 'pending';
  if (['searching', 'downloading', 'processing'].includes(r.status)) return 'progress';
  if (r.status === 'available') return 'available';
  if (['not_found', 'failed', 'declined'].includes(r.status)) return 'problems';
  return 'all';
}

async function renderRequests() {
  const list = await api('/api/requests');
  const pending = list.filter((r) => r.status === 'pending').length;
  const count = document.getElementById('pending-count');
  count.hidden = !pending;
  count.textContent = pending;
  const mine = list.filter((r) => r.requestedBy?.id === status.user.id);
  const counts = {
    all: list.length,
    pending: list.filter((r) => requestBucket(r) === 'pending').length,
    progress: list.filter((r) => requestBucket(r) === 'progress').length,
    available: list.filter((r) => requestBucket(r) === 'available').length,
    problems: list.filter((r) => requestBucket(r) === 'problems').length,
    mine: mine.length,
  };
  const shown = list.filter((r) => requestFilter === 'all' || (requestFilter === 'mine' ? r.requestedBy?.id === status.user.id : requestBucket(r) === requestFilter));
  view.innerHTML = `<h1>Requests</h1>
    <div class="filters">
      ${[['all', 'All'], ['pending', 'Pending'], ['progress', 'In progress'], ['available', 'Available'], ['problems', 'Problems'], ['mine', 'Mine']].map(([id, label]) =>
        `<button type="button" data-filter="${id}" class="${requestFilter === id ? 'active' : ''}">${label} ${counts[id]}</button>`).join('')}
    </div>
    <div class="actions"><a class="btn secondary" href="#/manual">Manual request</a></div>
    ${shown.map((r) => `<div class="req">
      <img src="${esc(cover(r.book?.cover))}" alt="" onerror="this.src='/cover-placeholder.svg'">
      <div>
        <strong>${esc(r.book?.title)}</strong>
        <div class="muted">${esc(credits(r.book || {}))} · ${esc(r.book?.publisher || 'Comic')}</div>
        <div class="muted">${esc(r.requestedBy?.username || '')} · ${esc(ago(r.createdAt))}${r.release ? ` · ${esc(r.release.title)}` : ''}</div>
      </div>
      <div class="side">
        ${badge(r.status, r.progress)}
        <div class="actions">
          ${can('manageRequests') && r.status === 'pending' ? `<button class="btn ok" data-approve="${r.id}">Approve</button><button class="btn secondary" data-decline="${r.id}">Decline</button>` : ''}
          ${can('manageRequests') && ['not_found', 'failed'].includes(r.status) ? `<button class="btn secondary" data-retry="${r.id}">Search again</button>` : ''}
          <button class="btn secondary" data-del="${r.id}">Delete</button>
        </div>
      </div>
    </div>`).join('') || '<p class="muted">No requests yet.</p>'}`;
  view.querySelectorAll('[data-filter]').forEach((b) => b.onclick = () => { requestFilter = b.dataset.filter; renderRequests(); });
  view.querySelectorAll('[data-approve]').forEach((b) => b.onclick = async () => { await api(`/api/requests/${b.dataset.approve}/approve`, { method: 'POST', body: {} }); renderRequests(); });
  view.querySelectorAll('[data-decline]').forEach((b) => b.onclick = async () => { await api(`/api/requests/${b.dataset.decline}/decline`, { method: 'POST', body: {} }); renderRequests(); });
  view.querySelectorAll('[data-retry]').forEach((b) => b.onclick = async () => { await api(`/api/requests/${b.dataset.retry}/retry`, { method: 'POST', body: {} }); renderRequests(); });
  view.querySelectorAll('[data-del]').forEach((b) => b.onclick = async () => { await api(`/api/requests/${b.dataset.del}`, { method: 'DELETE' }); renderRequests(); });
}

async function renderManual() {
  view.innerHTML = `<h1>Manual request</h1><p class="lead">For an issue the catalog does not list.</p>
    <form class="panel" id="manual-form">
      <div class="two"><div><label>Title</label><input name="title"></div><div><label>Series</label><input name="series"></div></div>
      <div class="two"><div><label>Issue</label><input name="issue"></div><div><label>Publisher</label><input name="publisher"></div></div>
      <div class="two"><div><label>Writer</label><input name="writer"></div><div><label>Artist</label><input name="artist"></div></div>
      <div class="two"><div><label>Volume</label><input name="volume"></div><div><label>Search term</label><input name="q" placeholder="Optional indexer query"></div></div>
      <div class="actions"><button class="btn" type="submit">Request</button>${can('manageRequests') && !config.backend ? '<button class="btn secondary" type="button" id="manual-search">Search releases</button>' : ''}</div>
    </form><div id="manual-rel"></div>`;
  document.getElementById('manual-form').onsubmit = async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    await api('/api/requests/manual', { method: 'POST', body: { title: fd.get('title'), series: fd.get('series'), issue: fd.get('issue'), publisher: fd.get('publisher'), writer: fd.get('writer'), artist: fd.get('artist'), volume: fd.get('volume') } });
    location.hash = '#/requests';
  };
  const searchBtn = document.getElementById('manual-search');
  if (searchBtn) searchBtn.onclick = async () => {
    const fd = new FormData(document.getElementById('manual-form'));
    const rel = await api('/api/requests/manual/search', { method: 'POST', body: { title: fd.get('title'), series: fd.get('series'), issue: fd.get('issue'), publisher: fd.get('publisher'), writer: fd.get('writer'), q: fd.get('q') } });
    document.getElementById('manual-rel').innerHTML = rel.map((r) => `<div class="panel release"><strong>${esc(r.title)}</strong><div class="muted">${esc(r.indexer)} · score ${r.score}</div></div>`).join('') || '<p class="muted">No releases.</p>';
  };
}

async function renderUsers() {
  const users = await api('/api/users');
  view.innerHTML = `<h1>Users</h1>
    <form class="panel" id="user-form"><h2>Add a user</h2>
      <div class="two"><div><label>Username</label><input name="username" required></div><div><label>Password</label><input name="password" type="password" required></div></div>
      <div class="actions"><button class="btn" type="submit">Add user</button></div>
    </form>
    ${users.map((u) => `<div class="user-card">
      <div class="avatar">${esc((u.username || '?').slice(0, 1).toUpperCase())}</div>
      <div>
        <strong>${esc(u.username)}</strong> ${u.owner ? '<span class="badge">Owner</span>' : `<span class="badge">${esc(u.role)}</span>`}
        <div class="muted">Local user · Last sign-in: ${esc(u.lastLogin ? ago(u.lastLogin) : 'never')}</div>
        <div>${u.permissions?.request ? '<span class="perm">Request comics</span>' : ''}${u.permissions?.autoApprove ? '<span class="perm">Auto-approve</span>' : ''}${u.permissions?.manageRequests ? '<span class="perm">Manage requests</span>' : ''}</div>
      </div>
      <div>
        <div class="muted">${u.requestCount || 0} Requests</div>
        ${u.owner ? '' : `<button class="btn secondary" data-admin="${u.id}">${u.role === 'admin' ? 'Make user' : 'Make admin'}</button>`}
      </div>
    </div>`).join('')}`;
  document.getElementById('user-form').onsubmit = async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    await api('/api/users', { method: 'POST', body: { username: fd.get('username'), password: fd.get('password') } });
    renderUsers();
  };
  view.querySelectorAll('[data-admin]').forEach((b) => b.onclick = async () => {
    const u = users.find((x) => x.id === b.dataset.admin);
    await api(`/api/users/${u.id}`, { method: 'PUT', body: { role: u.role === 'admin' ? 'user' : 'admin' } });
    renderUsers();
  });
}

function field(name, label, value, type = 'text') {
  return `<label>${label}</label><input name="${name}" type="${type}" value="${esc(value || '')}">`;
}

async function renderSettings() {
  const s = await api('/api/settings');
  const tabs = [['general', 'General'], ['comicvine', 'Comic Vine'], ['backend', 'Comics backend'], ['downloads', 'Download clients'], ['indexers', 'Indexers'], ['notifications', 'Notifications'], ['about', 'About']];
  if (settingsTab === 'mylar') settingsTab = 'backend';
  const my = s.mylar || {};
  const isu = s.issuarr || {};
  const backend = s.general?.comicsBackend || (isu.enabled ? 'issuarr' : my.enabled ? 'mylar' : 'indexers');
  view.innerHTML = `<h1>Settings</h1>
    <div class="tabs">${tabs.map(([id, label]) => `<button type="button" data-tab="${id}" class="${settingsTab === id ? 'active' : ''}">${label}</button>`).join('')}</div>
    <form id="settings-form">
      <div class="panel" data-pane="general" ${settingsTab === 'general' ? '' : 'hidden'}><h2>General</h2>
        ${field('appUrl', 'Thwiparr address', s.general.appUrl, 'url')}
        ${field('contentLanguage', 'Preferred language', s.general.contentLanguage)}
        ${field('retryHours', 'Search again every (hours)', s.general.retryHours, 'number')}
        ${field('stallHours', 'Stall after (hours)', s.general.stallHours, 'number')}
        <label>Discover rows</label><input name="discoverGenres" type="text" value="${esc((s.general.discoverGenres || []).join(', '))}">
        <label>Folder template</label><input name="folderTemplate" type="text" value="${esc(s.library.folderTemplate)}">
        <div class="actions"><a class="btn secondary" href="#/setup">Open library setup</a></div>
        <p class="muted">Tokens: {series} {title} {issue} {publisher} {volume} {author} {year} {isbn}</p>
        <p class="muted">Comic folder: ${esc(s.libraryDir)}</p>
      </div>
      <div class="panel" data-pane="comicvine" ${settingsTab === 'comicvine' ? '' : 'hidden'}><h2>Comic Vine</h2>
        <label class="check"><input type="checkbox" name="comicvineOn" ${s.comicvine?.enabled ? 'checked' : ''}> Use Comic Vine for search and Discover</label>
        ${field('comicvineKey', s.comicvine?.hasApiKey ? 'API key (leave blank to keep)' : 'API key', '')}
        <button class="btn secondary" type="button" id="test-comicvine">Test</button> <span id="comicvine-test"></span>
      </div>
      <div class="panel" data-pane="backend" ${settingsTab === 'backend' ? '' : 'hidden'}><h2>Comics backend</h2>
        <label>Send approved requests to</label>
        <select name="comicsBackend">
          <option value="indexers" ${backend === 'indexers' ? 'selected' : ''}>Download clients and indexers</option>
          <option value="mylar" ${backend === 'mylar' ? 'selected' : ''}>Mylar</option>
          <option value="issuarr" ${backend === 'issuarr' ? 'selected' : ''}>Issuarr</option>
        </select>
        <p class="muted">Mylar and Issuarr search, download, and import the requested issue. Download clients and indexers stay available when neither backend is selected.</p>
        <h2>Mylar</h2>
        ${field('mylarUrl', 'Address', my.url, 'url')}
        ${field('mylarKey', my.hasApiKey ? 'API key (leave blank to keep)' : 'API key', '')}
        <button class="btn secondary" type="button" id="test-mylar">Test</button> <span id="mylar-test"></span>
        <h2>Issuarr</h2>
        ${field('issuarrUrl', 'Address', isu.url, 'url')}
        ${field('issuarrKey', isu.hasApiKey ? 'API key (leave blank to keep)' : 'API key', '')}
        <p class="muted">Issuarr uses the same Comic Vine ids and API commands as Mylar. Turn on the Issuarr API and create a key in Issuarr first.</p>
        <button class="btn secondary" type="button" id="test-issuarr">Test</button> <span id="issuarr-test"></span>
      </div>
      <div data-pane="downloads" ${settingsTab === 'downloads' ? '' : 'hidden'}>
        <div class="panel"><h2>SABnzbd</h2>
          <label class="check"><input type="checkbox" name="sabOn" ${s.sab.enabled ? 'checked' : ''}> Enabled</label>
          ${field('sabUrl', 'Address', s.sab.url, 'url')}
          ${field('sabKey', s.sab.hasApiKey ? 'API key (leave blank to keep)' : 'API key', '')}
          ${field('sabCat', 'Category', s.sab.category)}
          ${field('sabFrom', 'Remote path', s.sab.pathFrom)}
          ${field('sabTo', 'Thwiparr path', s.sab.pathTo)}
        </div>
        <div class="panel"><h2>qBittorrent</h2>
          <label class="check"><input type="checkbox" name="qbitOn" ${s.qbit.enabled ? 'checked' : ''}> Enabled</label>
          ${field('qbitUrl', 'Address', s.qbit.url, 'url')}
          ${field('qbitUser', 'Username', s.qbit.username)}
          ${field('qbitPass', s.qbit.hasPassword ? 'Password (leave blank to keep)' : 'Password', '', 'password')}
          ${field('qbitCat', 'Category', s.qbit.category)}
          ${field('qbitFrom', 'Remote path', s.qbit.pathFrom)}
          ${field('qbitTo', 'Thwiparr path', s.qbit.pathTo)}
        </div>
        <div class="panel"><h2>NZBGet</h2>
          <label class="check"><input type="checkbox" name="nzbOn" ${s.nzbget.enabled ? 'checked' : ''}> Enabled</label>
          ${field('nzbUrl', 'Address', s.nzbget.url, 'url')}
          ${field('nzbUser', 'Username', s.nzbget.username)}
          ${field('nzbPass', s.nzbget.hasPassword ? 'Password (leave blank to keep)' : 'Password', '', 'password')}
        </div>
        <div class="panel"><h2>Transmission</h2>
          <label class="check"><input type="checkbox" name="trOn" ${s.transmission.enabled ? 'checked' : ''}> Enabled</label>
          ${field('trUrl', 'Address', s.transmission.url, 'url')}
          ${field('trUser', 'Username', s.transmission.username)}
          ${field('trPass', s.transmission.hasPassword ? 'Password (leave blank to keep)' : 'Password', '', 'password')}
        </div>
      </div>
      <div data-pane="indexers" ${settingsTab === 'indexers' ? '' : 'hidden'}>
        <div class="panel"><h2>Prowlarr</h2>
          <label class="check"><input type="checkbox" name="prowlarrOn" ${s.prowlarr.enabled ? 'checked' : ''}> Enabled</label>
          ${field('prowlarrUrl', 'Address', s.prowlarr.url, 'url')}
          ${field('prowlarrKey', s.prowlarr.hasApiKey ? 'API key (leave blank to keep)' : 'API key', '')}
          ${field('prowlarrCats', 'Comic categories', s.prowlarr.categories)}
          <p class="muted">Comma-separated. 7030 = comics, 7000 = books in the Newznab standard.</p>
          <button class="btn secondary" type="button" id="test-prowlarr">Test</button> <span id="prowlarr-test"></span>
        </div>
        <div class="panel"><h2>Newznab indexer</h2>
          ${field('ixName', 'Name', s.indexers[0]?.name || '')}
          ${field('ixUrl', 'Newznab URL', s.indexers[0]?.url || '', 'url')}
          ${field('ixKey', s.indexers[0]?.hasApiKey ? 'API key (leave blank to keep)' : 'API key', '')}
          ${field('ixCat', 'Comic categories', s.indexers[0]?.categories || '7030,7000')}
        </div>
      </div>
      <div class="panel" data-pane="notifications" ${settingsTab === 'notifications' ? '' : 'hidden'}><h2>Notifications</h2>
        <label class="check"><input type="checkbox" name="discordOn" ${s.notifications.discord.enabled ? 'checked' : ''}> Discord</label>
        ${field('discordHook', s.notifications.discord.hasWebhook ? 'Webhook (leave blank to keep)' : 'Webhook', '', 'url')}
        <label class="check"><input type="checkbox" name="ntfyOn" ${s.notifications.ntfy.enabled ? 'checked' : ''}> ntfy</label>
        ${field('ntfyTopic', 'Topic', s.notifications.ntfy.topic)}
      </div>
      <div class="panel" data-pane="about" ${settingsTab === 'about' ? '' : 'hidden'}><h2>About</h2>
        <p>Thwiparr ${esc(status.version)} requests comics. It is the comics counterpart of Leafarr.</p>
        <p class="muted">Comic folder: ${esc(s.libraryDir)}</p>
        <div class="actions"><a class="btn secondary" href="#/setup">Open library setup</a></div>
        <h2>Log</h2><pre id="log" class="muted" style="white-space:pre-wrap"></pre>
      </div>
      <div class="actions"><button class="btn" type="submit">Save changes</button></div>
      <div id="settings-msg"></div>
    </form>`;
  view.querySelectorAll('[data-tab]').forEach((b) => b.onclick = () => { settingsTab = b.dataset.tab; renderSettings(); });
  document.getElementById('settings-form').onsubmit = async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const body = {
      general: {
        appUrl: fd.get('appUrl'), contentLanguage: fd.get('contentLanguage'),
        retryHours: Number(fd.get('retryHours')), stallHours: Number(fd.get('stallHours')),
        comicsBackend: fd.get('comicsBackend') || 'indexers',
        discoverGenres: String(fd.get('discoverGenres') || '').split(/[;,]/).map((x) => x.trim()).filter(Boolean),
      },
      library: { folderTemplate: fd.get('folderTemplate') },
      comicvine: { enabled: !!fd.get('comicvineOn'), apiKey: fd.get('comicvineKey') },
      mylar: { enabled: fd.get('comicsBackend') === 'mylar', url: fd.get('mylarUrl'), apiKey: fd.get('mylarKey') },
      issuarr: { enabled: fd.get('comicsBackend') === 'issuarr', url: fd.get('issuarrUrl'), apiKey: fd.get('issuarrKey') },
      prowlarr: { enabled: !!fd.get('prowlarrOn'), url: fd.get('prowlarrUrl'), apiKey: fd.get('prowlarrKey'), categories: fd.get('prowlarrCats') },
      sab: { enabled: !!fd.get('sabOn'), url: fd.get('sabUrl'), apiKey: fd.get('sabKey'), category: fd.get('sabCat'), pathFrom: fd.get('sabFrom'), pathTo: fd.get('sabTo') },
      qbit: { enabled: !!fd.get('qbitOn'), url: fd.get('qbitUrl'), username: fd.get('qbitUser'), password: fd.get('qbitPass'), category: fd.get('qbitCat'), pathFrom: fd.get('qbitFrom'), pathTo: fd.get('qbitTo') },
      nzbget: { enabled: !!fd.get('nzbOn'), url: fd.get('nzbUrl'), username: fd.get('nzbUser'), password: fd.get('nzbPass') },
      transmission: { enabled: !!fd.get('trOn'), url: fd.get('trUrl'), username: fd.get('trUser'), password: fd.get('trPass') },
      indexers: fd.get('ixUrl') ? [{ id: s.indexers[0]?.id, name: fd.get('ixName') || 'Indexer', url: fd.get('ixUrl'), apiKey: fd.get('ixKey'), categories: fd.get('ixCat'), enabled: true }] : [],
      notifications: {
        discord: { enabled: !!fd.get('discordOn'), webhook: fd.get('discordHook') },
        ntfy: { enabled: !!fd.get('ntfyOn'), topic: fd.get('ntfyTopic') },
      },
    };
    try {
      await api('/api/settings', { method: 'PUT', body });
      document.getElementById('settings-msg').innerHTML = '<p class="ok">Saved.</p>';
    } catch (err) { document.getElementById('settings-msg').innerHTML = `<p class="err">${esc(err.message)}</p>`; }
  };
  const testCv = document.getElementById('test-comicvine');
  if (testCv) testCv.onclick = async () => {
    const fd = new FormData(document.getElementById('settings-form'));
    try {
      await api('/api/settings/test/comicvine', { method: 'POST', body: { apiKey: fd.get('comicvineKey') } });
      document.getElementById('comicvine-test').textContent = 'Connected';
    } catch (err) { document.getElementById('comicvine-test').textContent = err.message; }
  };
  const testMy = document.getElementById('test-mylar');
  if (testMy) testMy.onclick = async () => {
    const fd = new FormData(document.getElementById('settings-form'));
    try {
      const r = await api('/api/settings/test/mylar', { method: 'POST', body: { url: fd.get('mylarUrl'), apiKey: fd.get('mylarKey') } });
      document.getElementById('mylar-test').textContent = `${r.appName || 'Mylar'} ${r.version || ''}`.trim();
    } catch (err) { document.getElementById('mylar-test').textContent = err.message; }
  };
  const testPr = document.getElementById('test-prowlarr');
  if (testPr) testPr.onclick = async () => {
    const fd = new FormData(document.getElementById('settings-form'));
    try {
      const r = await api('/api/settings/test/prowlarr', { method: 'POST', body: { url: fd.get('prowlarrUrl'), apiKey: fd.get('prowlarrKey') } });
      const names = (r.indexers || []).map((i) => i.name).filter(Boolean);
      document.getElementById('prowlarr-test').textContent = names.length
        ? `Prowlarr ${r.version || ''} · ${names.length} indexer${names.length === 1 ? '' : 's'}`.trim()
        : `Prowlarr ${r.version || ''}`.trim();
    } catch (err) { document.getElementById('prowlarr-test').textContent = err.message; }
  };
  const testIs = document.getElementById('test-issuarr');
  if (testIs) testIs.onclick = async () => {
    const fd = new FormData(document.getElementById('settings-form'));
    try {
      const r = await api('/api/settings/test/issuarr', { method: 'POST', body: { url: fd.get('issuarrUrl'), apiKey: fd.get('issuarrKey') } });
      document.getElementById('issuarr-test').textContent = `${r.appName || 'Issuarr'} ${r.version || ''}`.trim();
    } catch (err) { document.getElementById('issuarr-test').textContent = err.message; }
  };
  const logEl = document.getElementById('log');
  if (logEl) {
    const logs = await api('/api/logs').catch(() => ({ entries: [] }));
    logEl.textContent = (logs.entries || []).map((e) => `${e.at} ${e.level} ${e.text}`).join('\n') || 'No log entries yet.';
  }
}

const WIZARD_STEPS = ['Scan library', 'Creators and series', 'Add or monitor', 'Finish'];

function wizardKey(kind, item, index) {
  return item.key ? `${kind}:${item.key}` : item.id || `${kind}:${item.name}:${index}`;
}

function wizardStepsHtml() {
  return `<div class="wizard-steps">${WIZARD_STEPS.map((label, i) =>
    `<span class="${i === wizardStep ? 'active' : i < wizardStep ? 'done' : ''}">${i + 1}. ${esc(label)}</span>`).join('')}</div>`;
}

function pickRow(kind, item, index) {
  const key = wizardKey(kind, item, index);
  const pick = wizardPicks[kind][key] || { add: !item.alreadyAdded, monitor: false };
  wizardPicks[kind][key] = pick;
  const sub = kind === 'creators'
    ? `${item.booksCount || 0} issue${item.booksCount === 1 ? '' : 's'}${item.matched ? ' · matched in catalog' : ' · from comic metadata'}${item.alreadyAdded ? ' · already added' : ''}`
    : `${item.booksCount ? `${esc(item.booksCount)} issue${item.booksCount === 1 ? '' : 's'}` : ''}${item.matched ? ' · matched in catalog' : ' · from folder name'}${item.alreadyAdded ? ' · already added' : ''}`;
  const img = kind === 'creators' ? cover(item.image) : '/cover-placeholder.svg';
  const canMonitor = can('request') && (kind === 'creators' ? /^(OL\d+A|CVP\d+)$/.test(item.id || '') : /^CVV\d+$/.test(item.id || ''));
  return `<tr data-row="${esc(key)}">
    <td><div class="pick-name">
      <img src="${esc(img)}" alt="" onerror="this.src='/cover-placeholder.svg'">
      <div><strong>${esc(item.name)}</strong><div class="muted">${sub}</div></div>
    </div></td>
    <td class="pick-col"><input type="checkbox" data-pick="${kind}" data-key="${esc(key)}" data-field="add" aria-label="Add ${esc(item.name)}" ${pick.add ? 'checked' : ''}></td>
    <td class="pick-col"><input type="checkbox" data-pick="${kind}" data-key="${esc(key)}" data-field="monitor" aria-label="Monitor ${esc(item.name)}" ${pick.monitor ? 'checked' : ''} ${canMonitor ? '' : 'disabled'}></td>
  </tr>`;
}

function pickTable(kind, items) {
  if (!items?.length) return '';
  const head = (field, label) => `<th scope="col" class="pick-col">
    <span>${label}</span>
    <button type="button" class="pick-all" data-pick-all="${field}" aria-label="Select all ${label} for ${kind}">Select all</button>
  </th>`;
  return `<div class="pick-wrap"><table class="pick-table" data-pick-table="${kind}">
    <thead><tr><th scope="col">Name</th>${head('add', 'Add')}${head('monitor', 'Monitor')}</tr></thead>
    <tbody>${items.map((item, i) => pickRow(kind, item, i)).join('')}</tbody>
  </table></div>`;
}

function setWizardPick(el, checked) {
  const pick = wizardPicks[el.dataset.pick][el.dataset.key] || { add: false, monitor: false };
  pick[el.dataset.field] = checked;
  if (el.dataset.field === 'monitor' && checked) pick.add = true;
  wizardPicks[el.dataset.pick][el.dataset.key] = pick;
}

function syncPickTable(table) {
  const kind = table.dataset.pickTable;
  table.querySelectorAll('[data-pick]').forEach((el) => {
    el.checked = !!wizardPicks[kind][el.dataset.key]?.[el.dataset.field];
  });
  table.querySelectorAll('[data-pick-all]').forEach((btn) => {
    const field = btn.dataset.pickAll;
    const available = [...table.querySelectorAll(`[data-pick][data-field="${field}"]:not(:disabled)`)];
    const all = available.length > 0 && available.every((el) => el.checked);
    btn.disabled = !available.length;
    btn.textContent = all ? 'Clear' : 'Select all';
    btn.setAttribute('aria-label', `${all ? 'Clear' : 'Select all'} ${field === 'add' ? 'Add' : 'Monitor'} for ${kind}`);
  });
}

function bindPick(table, el) {
  el.onchange = () => {
    setWizardPick(el, el.checked);
    syncPickTable(table);
  };
}

function libHint(lib) {
  return lib.empty ? 'No comic files are in the library folder yet. You can still finish, or add creators and series you own after a later scan.' : 'Review the folder, then scan to list creators and series already on disk.';
}

function bindWizardPicks() {
  view.querySelectorAll('[data-pick-table]').forEach((table) => {
    table.querySelectorAll('[data-pick]').forEach((el) => bindPick(table, el));
    table.querySelectorAll('[data-pick-all]').forEach((btn) => {
      btn.onclick = () => {
        const available = [...table.querySelectorAll(`[data-pick][data-field="${btn.dataset.pickAll}"]:not(:disabled)`)];
        const next = !available.every((el) => el.checked);
        available.forEach((el) => setWizardPick(el, next));
        syncPickTable(table);
      };
    });
    syncPickTable(table);
  });
}

function selectedWizardItems() {
  const take = (kind, list) => (list || []).map((item, index) => {
    const key = wizardKey(kind, item, index);
    const pick = wizardPicks[kind][key] || {};
    return { ...item, add: !!pick.add, monitor: !!pick.monitor };
  }).filter((item) => item.add || item.monitor);
  return {
    creators: take('creators', wizardScan?.creators),
    series: take('series', wizardScan?.series),
  };
}

let matchTimer = null;
const matchingNow = () => wizardScan?.matching?.state === 'running';

function matchLabel(m) {
  const catalog = config.catalog || status.catalog || 'the catalog';
  return m.total ? `Matching with ${catalog}… ${m.done} of ${m.total}` : 'Checking the library folder…';
}

function matchProgressHtml() {
  const m = wizardScan?.matching;
  if (!m || m.state === 'idle') return '';
  if (m.state === 'running') {
    return `<div class="match-progress">
      <div class="match-text"><div>${esc(matchLabel(m))}</div>
      <progress max="${esc(m.total || 1)}" value="${esc(m.done)}" aria-label="Matching progress"></progress></div>
      <button type="button" class="btn secondary" id="stop-matching">Stop matching</button>
    </div>`;
  }
  const resume = '<button type="button" class="btn secondary" id="resume-matching">Resume matching</button>';
  if (m.error) return `<div class="match-progress"><div class="match-text">Matching stopped after ${esc(m.done)} of ${esc(m.total)}. ${esc(ERRORS[m.error] || m.error)}</div>${resume}</div>`;
  if (m.state === 'cancelled') return `<div class="match-progress"><div class="match-text muted">Matching stopped after ${esc(m.done)} of ${esc(m.total)}.</div>${resume}</div>`;
  return '';
}

function drawMatchProgress() {
  const box = document.getElementById('match-progress');
  if (!box) return;
  const m = wizardScan?.matching;
  const bar = box.querySelector('progress');
  if (m?.state === 'running' && bar) {
    bar.previousElementSibling.textContent = matchLabel(m);
    bar.max = m.total || 1;
    bar.value = m.done;
    return;
  }
  box.innerHTML = matchProgressHtml();
  const stop = document.getElementById('stop-matching');
  if (stop) stop.onclick = () => stopMatching();
  const resume = document.getElementById('resume-matching');
  if (resume) resume.onclick = async () => {
    resume.disabled = true;
    const scan = wizardScan;
    try {
      const next = await api('/api/library/scan', { method: 'POST' });
      if (scan !== wizardScan || !location.hash.startsWith('#/setup')) {
        api('/api/library/scan', { method: 'DELETE' }).catch(() => {});
        return;
      }
      scan.matching = next.matching;
      mergeMatches(next);
      drawMatchProgress();
      pollMatching();
    } catch (err) {
      resume.disabled = false;
      alert(err.message);
    }
  };
}

function mergeMatches(next) {
  if (!next.creators) return;
  const reshaped = ['creators', 'series'].some((kind) => {
    const have = (wizardScan[kind] || []).filter((row) => row.key).map((row) => row.key).join('\n');
    return have !== (next[kind] || []).map((row) => row.key).join('\n');
  });
  Object.assign(wizardScan, { fileCount: next.fileCount, bookCount: next.bookCount, empty: next.empty });
  if (reshaped) {
    for (const kind of ['creators', 'series']) {
      const added = (wizardScan[kind] || []).filter((row) => !row.key);
      wizardScan[kind] = [...next[kind], ...added];
    }
    if (wizardStep === 1 && location.hash.startsWith('#/setup')) redrawWizardTables();
    return;
  }
  for (const kind of ['creators', 'series']) {
    const byKey = new Map((next[kind] || []).map((row) => [row.key, row]));
    const table = view.querySelector(`[data-pick-table="${kind}"]`);
    const trs = table ? new Map([...table.querySelectorAll('tr[data-row]')].map((tr) => [tr.dataset.row, tr])) : new Map();
    let changed = false;
    (wizardScan[kind] || []).forEach((item, index) => {
      const fresh = item.key && byKey.get(item.key);
      if (!fresh || (fresh.id === item.id && fresh.matched === item.matched && fresh.name === item.name)) return;
      Object.assign(item, fresh);
      const key = wizardKey(kind, item, index);
      const pick = wizardPicks[kind][key];
      if (pick && !item.matched) pick.monitor = false;
      const tr = trs.get(key);
      if (!tr) return;
      const tpl = document.createElement('tbody');
      tpl.innerHTML = pickRow(kind, item, index);
      const row = tpl.firstElementChild;
      row.querySelectorAll('[data-pick]').forEach((el) => bindPick(table, el));
      tr.replaceWith(row);
      changed = true;
    });
    if (changed) syncPickTable(table);
  }
}

function redrawWizardTables() {
  for (const kind of ['creators', 'series']) {
    const box = document.getElementById(`wizard-${kind}`);
    if (box) box.innerHTML = wizardTable(kind);
  }
  const stats = view.querySelectorAll('.stat strong');
  if (stats.length === 3) {
    stats[0].textContent = wizardScan.fileCount || 0;
    stats[1].textContent = (wizardScan.creators || []).length;
    stats[2].textContent = (wizardScan.series || []).length;
  }
  bindWizardPicks();
}

function wizardTable(kind) {
  return pickTable(kind, wizardScan[kind]) || (kind === 'creators'
    ? '<p class="muted">No creators found. Add files to the library folder and scan again, or finish setup.</p>'
    : '<p class="muted">No series found. Series appear when folder names or comic metadata list them.</p>');
}

function pollMatching() {
  clearTimeout(matchTimer);
  if (!matchingNow()) return;
  const scan = wizardScan;
  matchTimer = setTimeout(async () => {
    if (scan !== wizardScan || !matchingNow()) return;
    try {
      const next = await api('/api/library/scan/progress');
      if (scan !== wizardScan || !matchingNow()) return;
      const changed = next.matching.revision !== scan.matching.revision || next.matching.state !== scan.matching.state;
      scan.matching = next.matching;
      if (changed) {
        mergeMatches(next);
        drawMatchProgress();
      }
    } catch { /* try again on the next tick */ }
    pollMatching();
  }, 1500);
}

async function stopMatching({ keepalive = false } = {}) {
  clearTimeout(matchTimer);
  if (!matchingNow()) return;
  wizardScan.matching = { ...wizardScan.matching, state: 'cancelled' };
  drawMatchProgress();
  await api('/api/library/scan', { method: 'DELETE', keepalive }).catch(() => {});
}

async function renderLibrarySetup() {
  const lib = status.library || await api('/api/library');
  if (wizardStep === 0) {
    view.innerHTML = `<h1>Library setup</h1>
      <p class="lead">Walk through creators and series you already own. This records what is in your library, and does not request missing issues.</p>
      ${wizardStepsHtml()}
      <div class="stat-row">
        <div class="stat"><strong id="lib-files">${lib.indexing ? '…' : esc(lib.fileCount || 0)}</strong><span>Files found</span></div>
        <div class="stat"><strong id="lib-books">${lib.indexing ? '…' : esc(lib.bookCount || 0)}</strong><span>Issues</span></div>
        <div class="stat"><strong>${lib.wizardCompleted ? 'Finished' : 'Not finished'}</strong><span>Setup</span></div>
      </div>
      <div class="panel">
        <h2>Scan library</h2>
        <p class="muted">Comic folder: ${esc(lib.libraryDir || '')}</p>
        <p id="lib-hint">${libHint(lib)}</p>
        <div class="actions">
          <button class="btn" id="scan-library">Scan library</button>
          <a class="btn secondary" href="#/">Not now</a>
        </div>
        <div id="setup-msg"></div>
      </div>`;
    if (lib.indexing) {
      api('/api/library').then((counts) => {
        status.library = { ...status.library, ...counts };
        const files = document.getElementById('lib-files');
        if (!files) return;
        files.textContent = counts.fileCount || 0;
        document.getElementById('lib-books').textContent = counts.bookCount || 0;
        document.getElementById('lib-hint').textContent = libHint(counts);
      }).catch(() => {});
    }
    document.getElementById('scan-library').onclick = async () => {
      const btn = document.getElementById('scan-library');
      btn.disabled = true;
      document.getElementById('setup-msg').innerHTML = '<p class="muted">Scanning library folder…</p>';
      try {
        await stopMatching();
        const scan = await api('/api/library/scan', { method: 'POST' });
        wizardScan = scan;
        wizardPicks = { creators: {}, series: {} };
        wizardStep = 1;
        status.library = { ...status.library, fileCount: scan.fileCount, bookCount: scan.bookCount, empty: scan.empty, indexing: false };
        if (!location.hash.startsWith('#/setup')) { stopMatching(); return; }
        await renderLibrarySetup();
        pollMatching();
      } catch (err) {
        document.getElementById('setup-msg').innerHTML = `<p class="err">${esc(err.message)}</p>`;
        btn.disabled = false;
      }
    };
    return;
  }
  if (!wizardScan) {
    wizardStep = 0;
    return renderLibrarySetup();
  }
  if (wizardStep === 1) {
    view.innerHTML = `<h1>Library setup</h1>
      <p class="lead">Creators and series found in the library folder.</p>
      ${wizardStepsHtml()}
      <div class="stat-row">
        <div class="stat"><strong>${esc(wizardScan.fileCount || 0)}</strong><span>Files found</span></div>
        <div class="stat"><strong>${esc((wizardScan.creators || []).length)}</strong><span>Creators</span></div>
        <div class="stat"><strong>${esc((wizardScan.series || []).length)}</strong><span>Series</span></div>
      </div>
      <div id="match-progress" aria-live="polite"></div>
      <h2>Creators</h2>
      <div id="wizard-creators">${wizardTable('creators')}</div>
      <h2>Series</h2>
      <div id="wizard-series">${wizardTable('series')}</div>
      <div class="panel">
        <h2>Add another creator or series you already own</h2>
        <form class="search" id="setup-search"><input id="setup-q" type="search" placeholder="Search creators or series"></form>
        <div id="setup-results"></div>
      </div>
      <div class="actions">
        <button class="btn secondary" id="setup-back">Back</button>
        <button class="btn" id="setup-next">Continue</button>
      </div>`;
    bindWizardPicks();
    drawMatchProgress();
    document.getElementById('setup-back').onclick = () => { stopMatching(); wizardStep = 0; renderLibrarySetup(); };
    document.getElementById('setup-next').onclick = () => { wizardStep = 2; renderLibrarySetup(); };
    document.getElementById('setup-search').onsubmit = async (e) => {
      e.preventDefault();
      const q = document.getElementById('setup-q').value.trim();
      const box = document.getElementById('setup-results');
      if (!q) return;
      box.innerHTML = '<p class="muted">Searching…</p>';
      try {
        const [creators, series] = await Promise.all([
          api(`/api/authors?q=${encodeURIComponent(q)}`),
          api(`/api/series?q=${encodeURIComponent(q)}`).catch(() => []),
        ]);
        box.innerHTML = `${creators.map((a) => `<button type="button" class="btn secondary" data-add-creator="${esc(a.foreignId)}" data-name="${esc(a.name)}">Add ${esc(a.name)}</button>`).join(' ')}
          ${series.map((s) => `<button type="button" class="btn secondary" data-add-series="${esc(s.id)}" data-name="${esc(s.name)}">Add ${esc(s.name)}</button>`).join(' ')}`
          || '<p class="muted">No matches.</p>';
        box.querySelectorAll('[data-add-creator]').forEach((b) => b.onclick = () => {
          if (!(wizardScan.creators || []).some((a) => a.id === b.dataset.addCreator)) {
            wizardScan.creators.push({ id: b.dataset.addCreator, name: b.dataset.name, booksCount: 0, matched: true });
          }
          renderLibrarySetup();
        });
        box.querySelectorAll('[data-add-series]').forEach((b) => b.onclick = () => {
          if (!(wizardScan.series || []).some((s) => s.id === b.dataset.addSeries)) {
            wizardScan.series.push({ id: b.dataset.addSeries, name: b.dataset.name, booksCount: 0, matched: true });
          }
          renderLibrarySetup();
        });
      } catch (err) { box.innerHTML = `<p class="err">${esc(err.message)}</p>`; }
    };
    return;
  }
  if (wizardStep === 2) {
    const chosen = selectedWizardItems();
    view.innerHTML = `<h1>Library setup</h1>
      <p class="lead">Confirm which creators and series to add or monitor. Adding records titles you already have.</p>
      ${wizardStepsHtml()}
      <div id="match-progress" aria-live="polite"></div>
      <h2>Creators</h2>
      ${chosen.creators.map((a) => `<div class="list-row"><div class="list-main"><div class="title">${esc(a.name)}</div><div class="sub">${a.add ? 'Add' : ''}${a.add && a.monitor ? ' · ' : ''}${a.monitor ? 'Monitor new issues' : ''}</div></div></div>`).join('') || '<p class="muted">No creators selected.</p>'}
      <h2>Series</h2>
      ${chosen.series.map((s) => `<div class="list-row"><div class="list-main"><div class="title">${esc(s.name)}</div><div class="sub">${s.add ? 'Add' : ''}${s.add && s.monitor ? ' · ' : ''}${s.monitor ? 'Monitor new issues' : ''}</div></div></div>`).join('') || '<p class="muted">No series selected.</p>'}
      <div class="actions">
        <button class="btn secondary" id="setup-back">Back</button>
        <button class="btn" id="setup-save">Add selected</button>
      </div>
      <div id="setup-msg"></div>`;
    drawMatchProgress();
    document.getElementById('setup-back').onclick = () => { wizardStep = 1; renderLibrarySetup(); };
    document.getElementById('setup-save').onclick = async () => {
      const btn = document.getElementById('setup-save');
      btn.disabled = true;
      try {
        const latest = selectedWizardItems();
        await stopMatching();
        await api('/api/library/add', { method: 'POST', body: latest });
        wizardStep = 3;
        await renderLibrarySetup();
      } catch (err) {
        document.getElementById('setup-msg').innerHTML = `<p class="err">${esc(err.message)}</p>`;
        btn.disabled = false;
      }
    };
    return;
  }
  view.innerHTML = `<h1>Library setup</h1>
    <p class="lead">Finish setup when you are ready. You can open this wizard again later from Creators, More, or Settings.</p>
    ${wizardStepsHtml()}
    <div class="panel">
      <h2>Finish</h2>
      <p>Owned creators and series are saved in the library data file. Discover, Requests, and Settings are unchanged.</p>
      <div class="actions">
        <button class="btn" id="setup-finish">Finish</button>
        <a class="btn secondary" href="#/authors">View creators</a>
      </div>
      <div id="setup-msg"></div>
    </div>`;
  document.getElementById('setup-finish').onclick = async () => {
    try {
      await api('/api/library/wizard', { method: 'POST', body: { finish: true } });
      await refreshStatus();
      wizardStep = 0;
      wizardScan = null;
      sessionStorage.removeItem('thwiparr.wizardSkip');
      location.hash = '#/';
    } catch (err) {
      document.getElementById('setup-msg').innerHTML = `<p class="err">${esc(err.message)}</p>`;
    }
  };
}

function renderMore() {
  view.innerHTML = `<h1>More</h1><div class="actions">
    <a class="btn secondary" href="#/lists">Recent</a>
    <a class="btn secondary" href="#/authors">Creators</a>
    <a class="btn secondary" href="#/setup">Library setup</a>
    <a class="btn secondary" href="#/manual">Manual request</a>
    ${status.user?.role === 'admin' ? '<a class="btn secondary" href="#/users">Users</a><a class="btn secondary" href="#/settings">Settings</a>' : ''}
    <button class="btn" id="more-out">Sign out</button>
  </div>`;
  document.getElementById('more-out').onclick = doLogout;
}

async function doLogout() {
  await stopMatching();
  await api('/api/auth/logout', { method: 'POST', body: {} });
  status.user = null;
  discoverMem = { query: '', rows: [] };
  forgetDiscoverPlace();
  wizardStep = 0;
  wizardScan = null;
  await boot();
}

async function route() {
  rememberDiscoverPlace();
  if (status.setupRequired) return renderSetup();
  if (!status.user) return renderLogin();
  setChrome(true);
  markNav();
  const hash = location.hash.replace(/^#/, '') || '/';
  if (!hash.startsWith('/setup')) stopMatching();
  try {
    if (hash === '/' || hash === '') await renderDiscover();
    else if (hash.startsWith('/search')) await renderSearch(new URLSearchParams(hash.split('?')[1] || '').get('q') || document.getElementById('search-q').value);
    else if (hash.startsWith('/book/')) {
      const [id, qs] = hash.slice(6).split('?');
      const params = new URLSearchParams(qs || '');
      await renderBook(id, params.get('edition') || '');
    }
    else if (hash.startsWith('/requests')) await renderRequests();
    else if (hash.startsWith('/lists')) await renderLists();
    else if (hash.startsWith('/authors')) await renderAuthors(new URLSearchParams(hash.split('?')[1] || '').get('q') || '');
    else if (hash.startsWith('/author/')) await renderAuthor(hash.slice(8).split('?')[0]);
    else if (hash.startsWith('/series/')) await renderSeries(hash.slice(8).split('?')[0]);
    else if (hash.startsWith('/setup')) await renderLibrarySetup();
    else if (hash.startsWith('/manual')) await renderManual();
    else if (hash.startsWith('/users') && status.user.role === 'admin') await renderUsers();
    else if (hash.startsWith('/settings') && status.user.role === 'admin') await renderSettings();
    else if (hash.startsWith('/more')) renderMore();
    else await renderDiscover();
  } catch (err) {
    if (err.code === 'unauthorized') { status.user = null; return renderLogin(); }
    view.innerHTML = `<p class="err">${esc(err.message)}</p>`;
  }
}

async function boot() {
  try {
    await refreshStatus();
  } catch (err) {
    authBox.hidden = true;
    appBox.hidden = true;
    bootBox.hidden = false;
    bootBox.innerHTML = `<div class="auth-brand"><img src="/logo.svg?v=thwip7" alt="" width="52" height="52"><span>Thwiparr</span></div>
      <p class="err">${esc(err.message || 'Thwiparr could not be reached.')}</p>
      <button type="button" class="btn" id="boot-retry">Retry</button>`;
    document.getElementById('boot-retry').onclick = () => {
      bootBox.innerHTML = `<div class="auth-brand"><img src="/logo.svg?v=thwip7" alt="" width="52" height="52"><span>Thwiparr</span></div><p class="muted">Loading…</p>`;
      boot();
    };
    return;
  }
  if (status.user && status.library?.offerWizard && !status.library.wizardCompleted && !location.hash.replace(/^#\/?/, '') && sessionStorage.getItem('thwiparr.wizardSkip') !== '1') {
    location.hash = '#/setup';
  }
  await route();
}

document.getElementById('search-form').onsubmit = (e) => {
  e.preventDefault();
  const q = document.getElementById('search-q').value.trim();
  location.hash = `#/search?q=${encodeURIComponent(q)}`;
};
document.getElementById('logout').onclick = doLogout;
window.addEventListener('hashchange', route);
window.addEventListener('pagehide', () => stopMatching({ keepalive: true }));
boot();
