// Discord and ntfy notifications
import { state } from './store.mjs';
import { log, trimUrl, UserError } from './util.mjs';

export const EVENTS = ['pending', 'approved', 'available', 'declined', 'failed', 'stalled'];

async function post(url, opts) {
  const r = await fetch(url, { ...opts, signal: AbortSignal.timeout(10000) });
  if (!r.ok) throw new Error(`notify ${r.status}`);
}

export async function notify(event, { title, body, cover, url } = {}) {
  const n = state.settings.notifications || {};
  const jobs = [];
  if (n.discord?.enabled && n.discord.webhook && (n.discord.events || []).includes(event)) {
    jobs.push(post(n.discord.webhook, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        embeds: [{ title, description: body, url, thumbnail: cover ? { url: cover } : undefined, color: 0xc41e3a }],
      }),
    }).catch((e) => log('Discord notify failed:', e.message)));
  }
  if (n.ntfy?.enabled && n.ntfy.topic && (n.ntfy.events || []).includes(event)) {
    const headers = { Title: title, Tags: 'comics' };
    if (n.ntfy.token) headers.Authorization = `Bearer ${n.ntfy.token}`;
    if (url) headers.Click = url;
    jobs.push(post(`${trimUrl(n.ntfy.server || 'https://ntfy.sh')}/${encodeURIComponent(n.ntfy.topic)}`, {
      method: 'POST', headers, body: body || title,
    }).catch((e) => log('ntfy notify failed:', e.message)));
  }
  await Promise.all(jobs);
}

export async function testNotify(kind, conf) {
  if (kind === 'discord') {
    if (!conf.webhook) throw new UserError('notify_incomplete');
    await post(conf.webhook, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: 'Thwiparr notification test' }),
    });
    return { ok: true };
  }
  if (!conf.topic) throw new UserError('notify_incomplete');
  const headers = { Title: 'Thwiparr' };
  if (conf.token) headers.Authorization = `Bearer ${conf.token}`;
  await post(`${trimUrl(conf.server || 'https://ntfy.sh')}/${encodeURIComponent(conf.topic)}`, {
    method: 'POST', headers, body: 'Thwiparr notification test',
  });
  return { ok: true };
}
