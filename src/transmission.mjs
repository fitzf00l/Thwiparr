// Transmission RPC
import { state } from './store.mjs';
import { logWarn, trimUrl, UserError } from './util.mjs';

export const transmissionEnabled = (conf = state.settings.transmission) => !!conf && conf.enabled === true && !!conf.url;

export const rpcUrl = (url) => {
  const u = trimUrl(String(url || '').replace(/#.*$/, ''));
  if (/\/rpc$/.test(u)) return u;
  return `${u.replace(/\/transmission(\/web)?$/, '')}/transmission/rpc`;
};

const sessionIds = new Map();

export async function transmission(method, args = {}, conf = state.settings.transmission, retry = true) {
  if (!conf?.url) throw new UserError('transmission_not_configured');
  const url = rpcUrl(conf.url);
  const headers = { 'Content-Type': 'application/json' };
  if (conf.username || conf.password) headers.Authorization = 'Basic ' + Buffer.from(`${conf.username || ''}:${conf.password || ''}`).toString('base64');
  if (sessionIds.has(url)) headers['X-Transmission-Session-Id'] = sessionIds.get(url);
  let r;
  try {
    r = await fetch(url, { method: 'POST', headers, body: JSON.stringify({ method, arguments: args }), signal: AbortSignal.timeout(20000) });
  } catch {
    throw new UserError('transmission_unreachable', { url: trimUrl(conf.url) });
  }
  if (r.status === 409 && retry) {
    sessionIds.set(url, r.headers.get('x-transmission-session-id') || '');
    return transmission(method, args, conf, false);
  }
  if (r.status === 401) throw new UserError('transmission_bad_login');
  if (r.status === 403) throw new UserError('transmission_forbidden');
  if (!r.ok) throw new UserError('transmission_error', { status: r.status });
  const d = await r.json().catch(() => null);
  if (!d) throw new UserError('transmission_error', { status: r.status });
  if (d.result !== 'success') throw new UserError('transmission_rejected', { message: d.result || '' });
  return d.arguments || {};
}

export async function testTransmission(conf) {
  const s = await transmission('session-get', { fields: ['version', 'rpc-version', 'download-dir'] }, conf);
  return { version: String(s.version || '').split(' ')[0], categoryExists: true, downloadDir: s['download-dir'] || '' };
}

async function torrentSource(link) {
  if (/^magnet:/i.test(link)) return { filename: link };
  let url = link;
  try {
    for (let hop = 0; hop < 5; hop++) {
      const r = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(30000) });
      if (r.status >= 300 && r.status < 400) {
        const loc = r.headers.get('location') || '';
        if (/^magnet:/i.test(loc)) return { filename: loc };
        if (!loc) break;
        url = new URL(loc, url).toString();
        continue;
      }
      if (!r.ok) break;
      const buf = Buffer.from(await r.arrayBuffer());
      if (buf[0] === 0x64 && buf.includes('4:info')) return { metainfo: buf.toString('base64') };
      const text = buf.toString('utf8').trim();
      if (/^magnet:/i.test(text)) return { filename: text };
      break;
    }
  } catch { /* fall through */ }
  return { filename: link };
}

export async function sendToTransmission(reqId, rel) {
  const conf = state.settings.transmission;
  const args = { ...(await torrentSource(rel.link)), paused: false };
  if (conf.downloadDir) args['download-dir'] = conf.downloadDir;
  const out = await transmission('torrent-add', args);
  const t = out['torrent-added'] || out['torrent-duplicate'];
  if (!t?.hashString) throw new UserError('transmission_rejected', { message: 'no torrent' });
  const label = String(conf.label || '').replace(/,/g, ' ').trim();
  if (label) await transmission('torrent-set', { ids: [t.hashString], labels: [label] }).catch((e) => logWarn('Transmission label not set:', e.message));
  return t.hashString;
}

const fmtEta = (s) => `${Math.floor(s / 3600)}:${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
const FIELDS = ['hashString', 'name', 'status', 'percentDone', 'leftUntilDone', 'eta', 'error', 'errorString', 'downloadDir'];

export async function transmissionStatus(hash) {
  const out = await transmission('torrent-get', { ids: [hash], fields: FIELDS });
  const t = (out.torrents || [])[0];
  if (!t) return { state: 'missing' };
  if (t.error === 3) return { state: 'failed', message: t.errorString || 'local error' };
  const p = Number(t.percentDone) || 0;
  const verifying = t.status === 1 || t.status === 2;
  if (p >= 1 && t.leftUntilDone === 0 && !verifying) {
    const dir = String(t.downloadDir || '').replace(/\/+$/, '');
    return { state: 'done', path: `${dir}/${t.name}`, keep: true };
  }
  return {
    state: 'downloading',
    progress: Math.round(p * 1000) / 10,
    eta: t.eta > 0 && t.eta < 8640000 ? fmtEta(t.eta) : '',
    paused: t.status === 0,
    queued: t.status === 3 || t.status === 1,
  };
}

export async function transmissionRemove(hash) {
  await transmission('torrent-remove', { ids: [hash], 'delete-local-data': true }).catch(() => {});
}
