import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  TikTokLiveConnection,
  WebcastEvent,
  ControlEvent,
  UserOfflineError,
} from 'tiktok-live-connector';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 3000;
// Saat dibungkus Electron, data (settings + upload) disimpan di folder user, bukan di folder app.
const DATA_DIR = process.env.OVERLAY_DATA_DIR || ROOT;
const UPLOADS = path.join(DATA_DIR, 'uploads');
fs.mkdirSync(UPLOADS, { recursive: true });

const DEFAULTS = {
  background: '',
  width: 420,
  height: 640,
  fontSize: 18,
  maxMessages: 8,
  corner: 'bottom-left',
  tts: false,
  ttsLang: 'id',
};
const SETTINGS_FILE = path.join(DATA_DIR, 'settings.json');
let settings = DEFAULTS;
try {
  settings = { ...DEFAULTS, ...JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8')) };
} catch {}

function saveSettings() {
  // Tulis ke file sementara lalu ganti nama: settings.json tidak pernah setengah tertulis.
  const tmp = `${SETTINGS_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(settings, null, 2));
  fs.renameSync(tmp, SETTINGS_FILE);
}

const app = express();
app.use(express.json({ limit: '16mb' }));

// Tolak POST dari halaman lain (CSRF): browser mengirim Origin / Sec-Fetch-Site.
app.use((req, res, next) => {
  if (req.method !== 'POST') return next();
  const origin = req.headers.origin;
  let crossSite = req.headers['sec-fetch-site'] === 'cross-site';
  if (origin) {
    try {
      if (new URL(origin).host.toLowerCase() !== String(req.headers.host).toLowerCase()) {
        crossSite = true;
      }
    } catch {
      crossSite = true;
    }
  }
  if (crossSite) return res.status(403).json({ error: 'Permintaan dari situs lain ditolak.' });
  next();
});

app.use('/uploads', express.static(UPLOADS));
app.use(express.static(path.join(ROOT, 'public')));
app.get('/overlay', (_req, res) => res.sendFile(path.join(ROOT, 'public', 'overlay.html')));

// --- Live updates ke semua halaman overlay/panel lewat SSE ---
const clients = new Set();

function send(res, type, data) {
  try {
    res.write(`data: ${JSON.stringify({ type, data })}\n\n`);
  } catch {
    clients.delete(res);
  }
}

function broadcast(type, data) {
  for (const res of clients) send(res, type, data);
}

app.get('/events', (req, res) => {
  res.set({
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
  });
  res.flushHeaders();
  send(res, 'settings', settings);
  send(res, 'status', status());
  clients.add(res);
  res.on('error', () => clients.delete(res));
  req.on('close', () => clients.delete(res));
});

// Keep-alive supaya koneksi OBS tidak putus saat chat sepi
setInterval(() => {
  for (const res of clients) {
    try {
      res.write(': ping\n\n');
    } catch {
      clients.delete(res);
    }
  }
}, 25000).unref();

// --- Koneksi TikTok ---
let conn = null;
let currentUser = '';
let state = 'offline';

function status() {
  return { state, username: currentUser, demo: !!demoTimer };
}

function setState(next) {
  state = next;
  broadcast('status', status());
}

async function disconnect() {
  const c = conn;
  conn = null;
  if (c) {
    try {
      await c.disconnect();
    } catch {}
  }
  if (state !== 'offline') setState('offline');
}

// Terima URL live TikTok (https://www.tiktok.com/@nama/live), teks share, @nama, atau nama.
function parseUsername(input) {
  const s = String(input || '').trim();
  const url = s.match(/(?:https?:\/\/)?(?:[\w-]+\.)?tiktok\.com\/@([A-Za-z0-9._]{1,24})/i);
  if (url) return url[1];
  if (/tiktok\.com/i.test(s)) return ''; // URL tanpa @nama, mis. tautan pendek vm.tiktok.com
  return s.replace(/^@/, '');
}

app.post('/api/connect', async (req, res) => {
  const username = parseUsername(req.body?.username);
  if (!username) return res.status(400).json({ error: 'Tempel URL live TikTok atau username-nya.' });
  if (!/^[A-Za-z0-9._]{1,24}$/.test(username)) {
    return res.status(400).json({ error: 'Username tidak valid (huruf, angka, titik, underscore).' });
  }

  await disconnect();
  stopDemo();
  currentUser = username;
  setState('connecting');

  const c = new TikTokLiveConnection(username, {
    signApiKey: process.env.EULER_API_KEY || undefined,
    processInitialData: false,
  });
  conn = c;

  c.on(WebcastEvent.CHAT, (msg) => {
    // tiktok-live-connector 2.5.x: teks chat di msg.content, handle di user.displayId.
    if (conn !== c || !msg.content) return;
    broadcast('chat', {
      user: msg.user?.displayId || msg.user?.uniqueId || '',
      nickname: msg.user?.nickname || msg.user?.displayId || '',
      text: msg.content,
    });
  });

  c.on(ControlEvent.DISCONNECTED, () => {
    if (conn === c) {
      conn = null;
      setState('offline');
    }
  });

  try {
    await c.connect();
    if (conn !== c) {
      // Diputuskan (atau diganti koneksi lain) saat masih menyambung.
      // Library mengabaikan disconnect() selama CONNECTING, jadi tutup di sini.
      try {
        await c.disconnect();
      } catch {}
      return res.json(status());
    }
    setState('connected');
    res.json(status());
  } catch (err) {
    if (conn === c) {
      conn = null;
      setState('offline');
    }
    // Pesan library berbahasa Inggris; terjemahkan yang sering muncul.
    const msg = String(err?.message || err);
    let reason;
    if (err instanceof UserOfflineError || /not online|isn't online/i.test(msg)) {
      reason = `@${username} sedang tidak live.`;
    } else if (/Room ID/i.test(msg)) {
      reason = `@${username} tidak ditemukan atau sedang tidak live.`;
    } else if (/too many connections|rate.?limit/i.test(msg)) {
      reason = 'Terlalu banyak percobaan koneksi. Tunggu sebentar, lalu coba lagi.';
    } else if (/fetch failed|ENOTFOUND|ECONN|ETIMEDOUT|timed? out/i.test(msg)) {
      reason = 'Tidak bisa menghubungi TikTok. Periksa koneksi internet lalu coba lagi.';
    } else {
      reason = `Gagal menyambung: ${msg}`;
    }
    res.status(502).json({ error: reason });
  }
});

app.post('/api/disconnect', async (_req, res) => {
  await disconnect();
  res.json(status());
});

app.get('/api/status', (_req, res) => res.json(status()));

// --- Chat contoh untuk preview overlay tanpa live ---
let demoTimer = null;

function stopDemo() {
  if (!demoTimer) return;
  clearInterval(demoTimer);
  demoTimer = null;
  broadcast('status', status());
}

app.post('/api/demo', (req, res) => {
  const want = req.body?.on;
  if (want === false || (want === undefined && demoTimer)) {
    stopDemo();
    return res.json(status());
  }
  if (demoTimer) return res.json(status());
  const names = ['rina_shop', 'budi.exe', 'sarahlive', 'andi_23', 'dewi.ml', 'joko_gaming'];
  const texts = [
    'Halo kak, overlaynya keren!',
    'Semangat terus ya kak 🔥',
    'Suaranya jelas banget',
    'Ringan, ga bikin lag',
    'Bisa ganti background juga?',
    'Mantap, lanjut kak',
  ];
  let i = 0;
  demoTimer = setInterval(() => {
    broadcast('chat', {
      user: names[i % names.length],
      nickname: names[i % names.length],
      text: texts[i % texts.length],
    });
    i++;
  }, 1500);
  broadcast('status', status());
  res.json(status());
});

// --- Pengaturan overlay ---
const CORNERS = ['top-left', 'top-right', 'bottom-left', 'bottom-right'];
const BG_PATH = /^\/uploads\/[A-Za-z0-9._-]+$/;

app.get('/api/settings', (_req, res) => res.json(settings));

app.post('/api/settings', (req, res) => {
  const b = req.body || {};
  const int = (v, min, max, fallback) => {
    const n = Math.round(Number(v));
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
  };
  settings = {
    background:
      typeof b.background === 'string' && (b.background === '' || BG_PATH.test(b.background))
        ? b.background
        : settings.background,
    width: int(b.width, 160, 1920, settings.width),
    height: int(b.height, 160, 1920, settings.height),
    fontSize: int(b.fontSize, 10, 64, settings.fontSize),
    maxMessages: int(b.maxMessages, 1, 30, settings.maxMessages),
    corner: CORNERS.includes(b.corner) ? b.corner : settings.corner,
    tts: typeof b.tts === 'boolean' ? b.tts : settings.tts,
    ttsLang:
      typeof b.ttsLang === 'string' && /^[a-z]{2}(-[A-Za-z]{2})?$/.test(b.ttsLang)
        ? b.ttsLang
        : settings.ttsLang,
  };
  saveSettings();
  broadcast('settings', settings);
  res.json(settings);
});

app.post('/api/background', (req, res) => {
  const match = String(req.body?.dataUrl || '').match(
    /^data:image\/(png|jpe?g|webp|gif);base64,(.+)$/,
  );
  if (!match) return res.status(400).json({ error: 'File harus gambar PNG/JPG/WEBP/GIF.' });

  const buf = Buffer.from(match[2], 'base64');
  if (buf.length > 8 * 1024 * 1024) {
    return res.status(413).json({ error: 'Ukuran gambar maksimal 8MB.' });
  }

  const ext = /^jpe?g$/.test(match[1]) ? 'jpg' : match[1];
  const name = `bg-${Date.now()}.${ext}`;
  fs.writeFileSync(path.join(UPLOADS, name), buf);
  for (const f of fs.readdirSync(UPLOADS)) {
    if (f.startsWith('bg-') && f !== name) fs.rmSync(path.join(UPLOADS, f), { force: true });
  }

  settings.background = `/uploads/${name}`;
  saveSettings();
  broadcast('settings', settings);
  res.json(settings);
});

// --- Google Translate TTS (gratis, tanpa API key) ---
// shortcut: translate_tts membatasi ~200 karakter per request, chat lebih panjang dipotong.
app.get('/api/tts', async (req, res) => {
  const text = String(req.query.text || '').slice(0, 200).trim();
  const lang = /^[a-z]{2}(-[A-Za-z]{2})?$/.test(String(req.query.lang || ''))
    ? String(req.query.lang)
    : 'id';
  if (!text) return res.status(400).json({ error: 'Teks kosong.' });

  const url = `https://translate.google.com/translate_tts?${new URLSearchParams({
    ie: 'UTF-8',
    client: 'tw-ob',
    tl: lang,
    q: text,
  })}`;

  try {
    const upstream = await fetch(url, {
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36',
        Referer: 'https://translate.google.com/',
      },
      // Jangan biarkan satu request menggantung: overlay berhenti membacakan chat berikutnya.
      signal: AbortSignal.timeout(8000),
    });
    if (!upstream.ok) throw new Error(`HTTP ${upstream.status}`);
    res.set({ 'Content-Type': 'audio/mpeg', 'Cache-Control': 'public, max-age=3600' });
    res.send(Buffer.from(await upstream.arrayBuffer()));
  } catch (err) {
    res.status(502).json({ error: `TTS Google gagal: ${err.message}` });
  }
});

const server = app.listen(PORT, '127.0.0.1', () => {
  console.log(`Overlay TT jalan di http://localhost:${PORT}`);
});

export { server };
