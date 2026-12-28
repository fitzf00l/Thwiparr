// Persistent state as JSON files in DATA_DIR
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { appUrl, initLog, log, logWarn, randomId, trimUrl, UserError } from './util.mjs';

const env = process.env;
export const DATA_DIR = env.DATA_DIR || path.join(process.cwd(), 'data');
export const LIBRARY_DIR = env.LIBRARY_DIR || path.join(process.cwd(), 'comics');

export const mediaOf = () => 'comic';
export const libraryRoot = () => LIBRARY_DIR;

async function readJson(name, fallback, { disposable = false } = {}) {
  const f = path.join(DATA_DIR, name);
  let text;
  try { text = await fs.readFile(f, 'utf8'); } catch (e) {
    if (e.code === 'ENOENT') return fallback;
    throw new Error(`${f} cannot be read (${e.message}). Check its owner and permissions, then restart.`);
  }
  try { return JSON.parse(text.replace(/^\uFEFF/, '')); } catch (e) {
    const copy = `${f}.corrupt-${crypto.createHash('sha256').update(text).digest('hex').slice(0, 8)}`;
    await fs.copyFile(f, copy);
    const why = text.trim() ? e.message : 'the file is empty';
    if (disposable) { logWarn(`${name} is not valid JSON (${why}) – starting without it, a copy is in ${copy}`); return fallback; }
    throw new Error(`${f} is not valid JSON (${why}). Thwiparr stops instead of overwriting it. A copy is in ${copy}.`);
  }
}

function writer(name, get) {
  let chain = Promise.resolve();
  return () => {
    const done = chain.then(async () => {
      const f = path.join(DATA_DIR, name);
      await fs.rm(f + '.tmp', { force: true });
      const fh = await fs.open(f + '.tmp', 'w', 0o600);
      try {
        await fh.writeFile(JSON.stringify(get(), null, 2));
        await fh.sync();
      } finally {
        await fh.close();
      }
      await fs.rename(f + '.tmp', f);
    });
    chain = done.catch((e) => log(`Saving ${name} failed:`, e.message));
    const result = done.catch((e) => { throw new UserError('save_failed', { file: name, error: e.code || e.message }, 507); });
    result.catch(() => {});
    return result;
  };
}

export const DEFAULT_PERMISSIONS = { request: true, autoApprove: false, manageRequests: false };

function settingsFromEnv() {
  return {
    general: {
      contentLanguage: (env.CONTENT_LANGUAGE || 'english').toLowerCase(),
      discoverGenres: String(env.DISCOVER_GENRES || 'superhero,manga,science_fiction,horror,fantasy,crime').split(/[;,]/).map((x) => x.trim()).filter(Boolean),
      hiddenGenres: [],
      rowItems: 18,
      defaultPermissions: { ...DEFAULT_PERMISSIONS },
      tagRequester: true,
      appUrl: appUrl(env.APP_URL),
      stallHours: 6,
      retryHours: env.RETRY_HOURS !== undefined && env.RETRY_HOURS !== '' ? Number(env.RETRY_HOURS) : 12,
      requireAuthor: false,
      preferredFormats: ['cbz', 'cbr', 'cb7', 'pdf'],
      comicsBackend: env.ISSUARR_URL && !env.MYLAR_URL ? 'issuarr' : env.MYLAR_URL ? 'mylar' : 'indexers',
    },
    notifications: {
      discord: { enabled: false, webhook: '', events: ['pending', 'available', 'failed', 'stalled'] },
      ntfy: { enabled: false, server: 'https://ntfy.sh', topic: '', token: '', events: ['pending', 'available', 'failed', 'stalled'] },
    },
    library: {
      folderTemplate: env.FOLDER_TEMPLATE || '{series}/{title}',
    },
    comicvine: {
      enabled: env.COMICVINE_ENABLED !== 'false' && !!env.COMICVINE_API_KEY,
      apiKey: env.COMICVINE_API_KEY || '',
    },
    mylar: {
      enabled: !!env.MYLAR_URL,
      url: trimUrl(env.MYLAR_URL),
      apiKey: env.MYLAR_API_KEY || '',
    },
    issuarr: {
      enabled: !!env.ISSUARR_URL && !env.MYLAR_URL,
      url: trimUrl(env.ISSUARR_URL),
      apiKey: env.ISSUARR_API_KEY || '',
    },
    sab: {
      enabled: !!env.SAB_URL,
      url: trimUrl(env.SAB_URL),
      apiKey: env.SAB_API_KEY || '',
      category: env.SAB_CATEGORY || 'thwiparr',
      pathFrom: '', pathTo: '',
    },
    nzbget: {
      enabled: !!env.NZBGET_URL,
      url: trimUrl(env.NZBGET_URL),
      username: env.NZBGET_USERNAME || '',
      password: env.NZBGET_PASSWORD || '',
      category: env.NZBGET_CATEGORY || 'thwiparr',
      pathFrom: '', pathTo: '',
    },
    qbit: {
      enabled: !!env.QBIT_URL,
      url: trimUrl(env.QBIT_URL),
      username: env.QBIT_USERNAME || '',
      password: env.QBIT_PASSWORD || '',
      category: env.QBIT_CATEGORY || 'thwiparr',
      pathFrom: '', pathTo: '',
    },
    transmission: {
      enabled: !!env.TRANSMISSION_URL,
      url: trimUrl(env.TRANSMISSION_URL),
      username: env.TRANSMISSION_USERNAME || '',
      password: env.TRANSMISSION_PASSWORD || '',
      label: env.TRANSMISSION_LABEL ?? 'thwiparr',
      downloadDir: env.TRANSMISSION_DOWNLOAD_DIR || '',
      pathFrom: '', pathTo: '',
    },
    prowlarr: {
      enabled: !!env.PROWLARR_URL,
      url: trimUrl(env.PROWLARR_URL),
      apiKey: env.PROWLARR_API_KEY || '',
      categories: env.PROWLARR_CATEGORIES || '7030,7000',
    },
    indexers: env.NEWZNAB_URL ? [{
      id: randomId(4), name: 'Indexer', url: trimUrl(env.NEWZNAB_URL), apiKey: env.NEWZNAB_API_KEY || '',
      categories: env.NEWZNAB_CATEGORIES || '7030,7000',
      enabled: true,
    }] : [],
  };
}

export const state = { settings: null, users: [], sessions: {}, requests: [], watches: [], library: null };
export const save = {
  settings: writer('settings.json', () => state.settings),
  users: writer('users.json', () => state.users),
  sessions: writer('sessions.json', () => state.sessions),
  requests: writer('requests.json', () => state.requests),
  watches: writer('watches.json', () => state.watches),
  library: writer('library.json', () => state.library),
};

export async function loadState() {
  await fs.mkdir(DATA_DIR, { recursive: true });
  await fs.mkdir(LIBRARY_DIR, { recursive: true });
  await initLog(DATA_DIR).catch((e) => logWarn('Log file not available:', e.message));
  const seed = settingsFromEnv();
  const stored = await readJson('settings.json', null);
  state.settings = stored
    ? {
      ...seed, ...stored,
      general: {
        ...seed.general, ...stored.general,
        preferredFormats: stored.general?.preferredFormats || seed.general.preferredFormats,
      },
      comicvine: { ...seed.comicvine, ...stored.comicvine },
      mylar: { ...seed.mylar, ...stored.mylar },
      issuarr: { ...seed.issuarr, ...stored.issuarr },
      library: { ...seed.library, ...stored.library },
      sab: { ...seed.sab, ...stored.sab },
      nzbget: { ...seed.nzbget, ...stored.nzbget },
      qbit: { ...seed.qbit, ...stored.qbit },
      transmission: { ...seed.transmission, ...stored.transmission },
      prowlarr: { ...seed.prowlarr, ...stored.prowlarr },
      notifications: {
        discord: { ...seed.notifications.discord, ...stored.notifications?.discord },
        ntfy: { ...seed.notifications.ntfy, ...stored.notifications?.ntfy },
      },
    }
    : seed;
  delete state.settings.kavita;
  delete state.settings.hardcover;
  delete state.settings.chaptarr;
  if (!state.settings.comicvine) state.settings.comicvine = { ...seed.comicvine };
  if (!state.settings.mylar) state.settings.mylar = { ...seed.mylar };
  if (!state.settings.issuarr) state.settings.issuarr = { ...seed.issuarr };
  if (!stored?.general?.comicsBackend) {
    state.settings.general.comicsBackend = state.settings.issuarr?.enabled ? 'issuarr'
      : state.settings.mylar?.enabled ? 'mylar'
        : (state.settings.general.comicsBackend || 'indexers');
  }
  if (!state.settings.prowlarr) state.settings.prowlarr = { ...seed.prowlarr };
  if (!state.settings.prowlarr.categories) state.settings.prowlarr.categories = seed.prowlarr.categories;
  state.settings.indexers = (state.settings.indexers || []).map((ix) => ({
    ...ix, categories: ix.categories || '7030,7000',
  }));
  if (!stored) { await save.settings(); log('Created settings.json from environment variables'); }
  state.users = await readJson('users.json', []);
  state.sessions = await readJson('sessions.json', {}, { disposable: true });
  state.requests = await readJson('requests.json', []);
  state.watches = await readJson('watches.json', []);
  state.library = await readJson('library.json', {
    wizard: { completed: false, completedAt: null, completedBy: null },
    creators: [],
    series: [],
  });
  if (!state.library.wizard) state.library.wizard = { completed: false, completedAt: null, completedBy: null };
  if (!Array.isArray(state.library.creators)) state.library.creators = [];
  if (!Array.isArray(state.library.series)) state.library.series = [];
}
