// Pick a download client for a release and wrap status / path mapping
import { nzbgetEnabled, nzbgetRemove, nzbgetStatus, sendToNzbget } from './nzbget.mjs';
import { qbitEnabled, qbitRemove, qbitStatus, sendToQbit } from './qbit.mjs';
import { sabEnabled, sabRemove, sabStatus, sendToSab } from './sab.mjs';
import { state } from './store.mjs';
import { sendToTransmission, transmissionEnabled, transmissionRemove, transmissionStatus } from './transmission.mjs';
import { UserError } from './util.mjs';

export const CLIENT_NAMES = { sab: 'SABnzbd', nzbget: 'NZBGet', qbit: 'qBittorrent', transmission: 'Transmission' };

export function clientFor(protocol) {
  if (protocol === 'torrent') return qbitEnabled() ? 'qbit' : transmissionEnabled() ? 'transmission' : null;
  if (sabEnabled()) return 'sab';
  return nzbgetEnabled() ? 'nzbget' : null;
}

export async function startClientDownload(req, rel) {
  const client = clientFor(rel.protocol);
  if (!client) throw new UserError('no_client', { protocol: rel.protocol || 'usenet' });
  const ref = client === 'qbit' ? await sendToQbit(req.id, rel)
    : client === 'transmission' ? await sendToTransmission(req.id, rel)
      : client === 'nzbget' ? await sendToNzbget(req.book, rel)
        : await sendToSab(req.book, rel);
  return { client, ref };
}

export async function clientStatus(download) {
  const st = download.client === 'qbit' ? await qbitStatus(download.ref)
    : download.client === 'transmission' ? await transmissionStatus(download.ref)
      : download.client === 'nzbget' ? await nzbgetStatus(download.ref)
        : await sabStatus(download.ref);
  if (st.path) st.path = mapPath(download.client, st.path);
  return st;
}

const WINDOWS = /^([a-z]:[\\/]|\\\\)/i;
const slashes = (p) => (WINDOWS.test(p) ? p.replace(/\\/g, '/') : p);

export function mapPath(client, p) {
  const conf = state.settings[client] || {};
  const rawFrom = String(conf.pathFrom || '').trim();
  const from = slashes(rawFrom).replace(/\/+$/, '');
  const to = String(conf.pathTo || '').trim().replace(/\/+$/, '');
  if (!rawFrom || !to || !p) return p;
  const path = slashes(p);
  const fold = WINDOWS.test(rawFrom) ? (x) => x.toLowerCase() : (x) => x;
  const under = fold(path) === fold(from) || fold(path).startsWith(fold(from) + '/');
  return under ? to + path.slice(from.length) : p;
}

export async function removeClientDownload(download) {
  if (!download) return;
  if (download.client === 'qbit') await qbitRemove(download.ref);
  else if (download.client === 'transmission') await transmissionRemove(download.ref);
  else if (download.client === 'nzbget') await nzbgetRemove(download.ref);
  else await sabRemove(download.ref);
}
