import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { hashPassword } from '../src/auth.mjs';

const root = path.dirname(fileURLToPath(new URL('../package.json', import.meta.url)));

const cookieOf = (res) => {
  const raw = res.headers.getSetCookie?.() || [res.headers.get('set-cookie')].filter(Boolean);
  return raw.find((c) => String(c).startsWith('thwiparr_session=')) || '';
};
const cookieValue = (header) => decodeURIComponent(String(header).split(';')[0].split('=').slice(1).join('='));

async function withServer(fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'thwiparr-auth-'));
  await fs.writeFile(path.join(dir, 'users.json'), JSON.stringify([
    {
      id: 'owner1', username: 'owner', passwordHash: hashPassword('correct horse'), source: 'local',
      role: 'admin', owner: true, permissions: { request: true, autoApprove: true, manageRequests: true },
      createdAt: new Date().toISOString(),
    },
    {
      id: 'user1', username: 'reader', passwordHash: hashPassword('reader pass'), source: 'local',
      role: 'user', owner: false, permissions: { request: true, autoApprove: false, manageRequests: false },
      createdAt: new Date().toISOString(),
    },
  ]));
  const child = spawn(process.execPath, ['server.mjs'], {
    cwd: root,
    env: { ...process.env, PORT: '0', DATA_DIR: dir, LIBRARY_DIR: path.join(dir, 'comics') },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk; });
  child.stderr.on('data', (chunk) => { output += chunk; });
  try {
    const port = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`server did not start:\n${output}`)), 8000);
      child.stdout.on('data', () => {
        const m = output.match(/listening on port (\d+)/);
        if (m) { clearTimeout(timer); resolve(Number(m[1])); }
      });
      child.on('exit', (code) => { clearTimeout(timer); reject(new Error(`server exited ${code}:\n${output}`)); });
    });
    const base = `http://127.0.0.1:${port}`;
    const api = (pathname, { method = 'GET', body, cookie } = {}) => fetch(`${base}${pathname}`, {
      method,
      headers: {
        ...(method !== 'GET' ? { 'Content-Type': 'application/json' } : {}),
        ...(cookie ? { Cookie: `thwiparr_session=${cookie}` } : {}),
      },
      body: method !== 'GET' ? JSON.stringify(body || {}) : undefined,
    });
    await fn({ api, dir });
  } finally {
    const exited = new Promise((resolve) => child.once('exit', resolve));
    child.kill('SIGTERM');
    await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 2000))]);
    if (child.exitCode == null) child.kill('SIGKILL');
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
}

test('login without Keep me signed in sets a session cookie', async () => {
  await withServer(async ({ api }) => {
    const res = await api('/api/auth/login', { method: 'POST', body: { username: 'owner', password: 'correct horse', remember: false } });
    assert.equal(res.status, 200);
    const cookie = cookieOf(res);
    assert.match(cookie, /^thwiparr_session=[0-9a-f]+;/);
    assert.doesNotMatch(cookie, /Max-Age=/i);
    const status = await api('/api/status', { cookie: cookieValue(cookie) });
    assert.equal((await status.json()).user.username, 'owner');
  });
});

test('login with Keep me signed in sets a persistent cookie', async () => {
  await withServer(async ({ api }) => {
    const res = await api('/api/auth/login', { method: 'POST', body: { username: 'owner', password: 'correct horse', remember: true } });
    assert.equal(res.status, 200);
    const cookie = cookieOf(res);
    assert.match(cookie, /Max-Age=2592000/);
    const status = await api('/api/status', { cookie: cookieValue(cookie) });
    assert.equal((await status.json()).user.username, 'owner');
  });
});

test('wrong password still fails and Settings stay admin-only', async () => {
  await withServer(async ({ api }) => {
    const bad = await api('/api/auth/login', { method: 'POST', body: { username: 'owner', password: 'wrong', remember: true } });
    assert.equal(bad.status, 401);
    assert.equal((await bad.json()).error, 'login_failed');
    assert.equal(cookieOf(bad), '');

    const login = await api('/api/auth/login', { method: 'POST', body: { username: 'reader', password: 'reader pass', remember: true } });
    const cookie = cookieValue(cookieOf(login));
    const settings = await api('/api/settings', { cookie });
    assert.equal(settings.status, 403);
    assert.equal((await settings.json()).error, 'forbidden');

    const admin = await api('/api/auth/login', { method: 'POST', body: { username: 'owner', password: 'correct horse' } });
    const adminCookie = cookieValue(cookieOf(admin));
    const allowed = await api('/api/settings', { cookie: adminCookie });
    assert.equal(allowed.status, 200);
  });
});

test('sign out clears the session cookie and store', async () => {
  await withServer(async ({ api, dir }) => {
    const login = await api('/api/auth/login', { method: 'POST', body: { username: 'owner', password: 'correct horse', remember: true } });
    const cookie = cookieValue(cookieOf(login));
    const logout = await api('/api/auth/logout', { method: 'POST', body: {}, cookie });
    assert.equal(logout.status, 200);
    assert.match(cookieOf(logout), /Max-Age=0/);
    const status = await api('/api/status', { cookie });
    assert.equal((await status.json()).user, null);
    const sessions = JSON.parse(await fs.readFile(path.join(dir, 'sessions.json'), 'utf8'));
    assert.equal(Object.keys(sessions).length, 0);
  });
});
