// Discover rows served from the disk cache and refreshed in the background
import { catalogId, discoverFilterKey, discoverPlan, discoverRow, parseDiscoverFilters } from './catalog.mjs';
import { diskCache } from './disk-cache.mjs';
import { state } from './store.mjs';
import { UserError } from './util.mjs';

const FRESH = 30 * 60e3;
const cache = diskCache('discover', { max: 120 });

const rowLimit = (hideOwned) => {
  const shown = state.settings.general.rowItems || 18;
  return hideOwned ? shown * 2 : shown;
};
const plan = (genres = state.settings.general.discoverGenres, filters) => discoverPlan(genres, filters);
const keyOf = (id, limit, filters) => {
  const filterKey = discoverFilterKey(filters);
  return filterKey ? `${catalogId()}:${id}:${limit}:${filterKey}` : `${catalogId()}:${id}:${limit}`;
};
const filtersOf = (filters) => parseDiscoverFilters(filters || {});

async function fetchRow(id, limit, filters) {
  const items = await discoverRow(id, limit, filters);
  if (!items.length) throw Object.assign(new Error('empty_row'), { code: 'empty_row' });
  return items;
}

function stored(row, limit, filters) {
  const key = keyOf(row.id, limit, filters);
  const hit = cache.get(key);
  if (!hit || !Array.isArray(hit.value)) return { ...row, items: null, updatedAt: null };
  if (Date.now() - hit.at > FRESH) cache.refresh(key, () => fetchRow(row.id, limit, filters));
  return { ...row, items: hit.value, updatedAt: new Date(hit.at).toISOString() };
}

export async function discoverRowList({ hideOwned = false, filters } = {}) {
  await cache.load();
  const parsed = filtersOf(filters);
  const limit = rowLimit(hideOwned);
  return plan(undefined, parsed).map((row) => stored(row, limit, parsed));
}

export async function discoverOne(id, { hideOwned = false, genres, filters } = {}) {
  await cache.load();
  const parsed = filtersOf(filters);
  const row = plan(genres, parsed).find((r) => r.id === id);
  if (!row) throw new UserError('not_found', {}, 404);
  const limit = rowLimit(hideOwned);
  const have = stored(row, limit, parsed);
  if (have.items) return have;
  const key = keyOf(id, limit, parsed);
  try {
    const items = await cache.fill(key, () => fetchRow(id, limit, parsed));
    return { ...row, items, updatedAt: new Date(cache.get(key)?.at || Date.now()).toISOString() };
  } catch (e) {
    if (e.code === 'empty_row') return { ...row, items: [], updatedAt: null };
    throw e;
  }
}

export async function discoverAll({ hideOwned = false, genres, filters } = {}) {
  const parsed = filtersOf(filters);
  const rows = [];
  for (const row of plan(genres, parsed)) {
    try {
      const out = await discoverOne(row.id, { hideOwned, genres, filters: parsed });
      if (out.items.length) rows.push(out);
    } catch (e) {
      if (row.id === 'comics') throw e;
    }
  }
  return rows;
}
