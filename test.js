// Smoke test mandiri: server dijalankan sendiri dengan folder data sementara,
// jadi settings dan background milik pengguna tidak pernah tersentuh.
// Isi BASE_URL kalau ingin menguji server lain yang sudah jalan.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const ok = (cond, label) => {
  if (!cond) {
    console.error('GAGAL:', label);
    process.exitCode = 1;
    throw new Error(label);
  }
  console.log('ok -', label);
};

let child = null;
let dataDir = null;
let logs = '';
let base = process.env.BASE_URL || '';

function cleanup() {
  if (child && child.exitCode === null) child.kill();
  if (dataDir) {
    try {
      fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    } catch {}
  }
}
process.on('exit', cleanup);

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

async function startServer() {
  if (base) return;
  const port = await freePort();
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'overlaytt-test-'));
  child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(port), OVERLAY_DATA_DIR: dataDir },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (chunk) => (logs += chunk));
  child.stderr.on('data', (chunk) => (logs += chunk));
  base = `http://127.0.0.1:${port}`;

  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) break;
    try {
      const res = await fetch(`${base}/api/settings`);
      if (res.ok) return;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error(`Server uji gagal start.\n${logs}`);
}

async function stopServer() {
  if (!child) return;
  if (child.exitCode === null) {
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, 3000);
      child.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
      child.kill();
    });
  }
  cleanup();
}

await startServer();
try {
  const original = await (await fetch(`${base}/api/settings`)).json();
  ok(typeof original.width === 'number', 'GET /api/settings mengembalikan settings');

  const patched = await (
    await fetch(`${base}/api/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...original, maxMessages: 5 }),
    })
  ).json();
  ok(patched.maxMessages === 5, 'POST /api/settings menyimpan perubahan');

  const page = await fetch(`${base}/overlay`);
  ok(page.ok, 'GET /overlay tersedia');
  await page.text();

  const ctrl = new AbortController();
  const stream = await fetch(`${base}/events`, { signal: ctrl.signal });
  const reader = stream.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';

  async function nextChat(deadline) {
    while (Date.now() < deadline) {
      const { value, done } = await reader.read();
      if (done) return null;
      buf += decoder.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const frame = buf.slice(0, i);
        buf = buf.slice(i + 2);
        const line = frame.split('\n').find((l) => l.startsWith('data: '));
        if (!line) continue;
        const msg = JSON.parse(line.slice(6));
        if (msg.type === 'chat' && msg.data?.text) return msg.data;
      }
    }
    return null;
  }

  const chatPromise = nextChat(Date.now() + 5000);
  await fetch(`${base}/api/demo`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ on: true }),
  });
  const chat = await chatPromise;
  ctrl.abort();
  await fetch(`${base}/api/demo`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ on: false }),
  });
  ok(chat?.text, 'SSE menerima chat dari mode demo');

  const png =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const uploaded = await (
    await fetch(`${base}/api/background`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ dataUrl: `data:image/png;base64,${png}` }),
    })
  ).json();
  ok(/^\/uploads\/bg-\d+\.png$/.test(uploaded.background), 'POST /api/background menyimpan gambar');
  const image = await fetch(base + uploaded.background);
  ok(image.ok && image.headers.get('content-type') === 'image/png', 'Gambar bisa diakses dari /uploads');

  const rejected = await fetch(`${base}/api/background`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ dataUrl: 'data:text/plain;base64,eA==' }),
  });
  ok(rejected.status === 400, 'Format selain gambar ditolak');

  const badUrl = await fetch(`${base}/api/connect`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'https://www.tiktok.com/live' }),
  });
  ok(badUrl.status === 400, 'URL live tanpa username ditolak');

  const saved = await (await fetch(`${base}/api/settings`)).json();
  ok(saved.background === uploaded.background, 'Settings memakai background hasil upload');
} finally {
  await stopServer();
}
console.log('Semua tes lulus.');
