const { app, BrowserWindow, ipcMain, dialog, screen, shell, Menu } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');

const SMOKE = !!process.env.OVERLAY_SMOKE;
let panelWin = null;
let overlayWin = null;
let baseUrl = '';
let overlayState = { width: 420, height: 640 };
let resizeStartBounds = null;
let clickThrough = false;
let saveTimer = null;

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

function isPortFree(port) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once('error', () => resolve(false));
    srv.listen(port, '127.0.0.1', () => srv.close(() => resolve(true)));
  });
}

function stateFile() {
  return path.join(app.getPath('userData'), 'overlay-window.json');
}

function loadState() {
  try {
    const saved = JSON.parse(fs.readFileSync(stateFile(), 'utf8'));
    for (const key of ['x', 'y', 'width', 'height']) {
      if (Number.isFinite(saved[key])) overlayState[key] = saved[key];
    }
  } catch {}
}

// Monitor bisa berubah sejak overlay terakhir ditutup. Tarik jendela kembali ke
// layar yang tersedia supaya overlay tidak tersembunyi di luar tampilan.
function clampToScreen() {
  if (!Number.isFinite(overlayState.x) || !Number.isFinite(overlayState.y)) return;
  const { x, y, width, height } = overlayState;
  const area = screen.getDisplayMatching({ x, y, width, height }).workArea;
  const w = Math.min(width, area.width);
  const h = Math.min(height, area.height);
  overlayState = {
    x: Math.min(Math.max(x, area.x), area.x + area.width - w),
    y: Math.min(Math.max(y, area.y), area.y + area.height - h),
    width: w,
    height: h,
  };
}

function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    if (!overlayWin) return;
    const b = overlayWin.getBounds();
    overlayState = { x: b.x, y: b.y, width: b.width, height: b.height };
    try {
      fs.writeFileSync(stateFile(), JSON.stringify(overlayState));
    } catch {}
  }, 300);
}

// Menu bawaan Electron berbahasa Inggris; ganti dengan label Indonesia.
function createMenu() {
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      { label: 'Berkas', submenu: [{ role: 'quit', label: 'Keluar' }] },
      {
        label: 'Ubah',
        submenu: [
          { role: 'undo', label: 'Batalkan' },
          { role: 'redo', label: 'Ulangi' },
          { type: 'separator' },
          { role: 'cut', label: 'Potong' },
          { role: 'copy', label: 'Salin' },
          { role: 'paste', label: 'Tempel' },
          { role: 'selectAll', label: 'Pilih semua' },
        ],
      },
      {
        label: 'Tampilan',
        submenu: [
          { role: 'reload', label: 'Muat ulang' },
          { role: 'toggleDevTools', label: 'Alat pengembang' },
          { type: 'separator' },
          { role: 'resetZoom', label: 'Ukuran normal' },
          { role: 'zoomIn', label: 'Perbesar' },
          { role: 'zoomOut', label: 'Perkecil' },
          { type: 'separator' },
          { role: 'togglefullscreen', label: 'Layar penuh' },
        ],
      },
      {
        label: 'Jendela',
        submenu: [
          { role: 'minimize', label: 'Perkecil' },
          { role: 'close', label: 'Tutup' },
        ],
      },
    ]),
  );
}

function createPanelWindow() {
  panelWin = new BrowserWindow({
    width: 1000,
    height: 880,
    minWidth: 780,
    minHeight: 600,
    show: !SMOKE,
    autoHideMenuBar: true,
    backgroundColor: '#0e0f13',
    webPreferences: { preload: path.join(__dirname, 'preload.cjs') },
  });
  panelWin.loadURL(`${baseUrl}/`);
  panelWin.webContents.setWindowOpenHandler(({ url }) => {
    // Preview overlay dibuka di browser, bukan jendela Electron kedua yang ikut memutar TTS.
    if (/^https?:/i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  panelWin.on('closed', () => {
    panelWin = null;
    app.quit();
  });
  return panelWin;
}

function createOverlayWindow() {
  overlayWin = new BrowserWindow({
    x: overlayState.x,
    y: overlayState.y,
    width: overlayState.width,
    height: overlayState.height,
    minWidth: 200,
    minHeight: 160,
    show: !SMOKE,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    resizable: true,
    movable: true,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    hasShadow: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      autoplayPolicy: 'no-user-gesture-required',
      backgroundThrottling: false,
    },
  });
  overlayWin.setMenuBarVisibility(false);
  if (clickThrough) overlayWin.setIgnoreMouseEvents(true, { forward: true });
  overlayWin.on('resize', scheduleSave);
  overlayWin.on('move', scheduleSave);
  overlayWin.on('closed', () => {
    overlayWin = null;
  });
  overlayWin.loadURL(`${baseUrl}/overlay?app=1`);
  return overlayWin;
}

ipcMain.on('overlay-toggle', () => {
  if (!overlayWin) return createOverlayWindow();
  if (overlayWin.isVisible()) overlayWin.hide();
  else overlayWin.show();
});

ipcMain.on('overlay-close', () => {
  if (overlayWin) overlayWin.hide();
});

ipcMain.on('overlay-resize-start', () => {
  if (overlayWin) resizeStartBounds = overlayWin.getBounds();
});

ipcMain.on('overlay-resize-move', (_event, { dx, dy }) => {
  if (!overlayWin || !resizeStartBounds) return;
  overlayWin.setBounds({
    x: resizeStartBounds.x,
    y: resizeStartBounds.y,
    width: Math.max(200, resizeStartBounds.width + Math.round(dx)),
    height: Math.max(160, resizeStartBounds.height + Math.round(dy)),
  });
});

ipcMain.on('overlay-resize-end', () => {
  resizeStartBounds = null;
  scheduleSave();
});

ipcMain.on('overlay-clickthrough', (_event, enabled) => {
  clickThrough = !!enabled;
  if (overlayWin) overlayWin.setIgnoreMouseEvents(clickThrough, { forward: true });
});

ipcMain.handle('overlay-clickthrough-get', () => clickThrough);

async function start() {
  // Port 3000 dipakai lebih dulu supaya URL OBS tetap sama setelah aplikasi dibuka ulang.
  const port = (await isPortFree(3000)) ? 3000 : await freePort();
  process.env.PORT = String(port);
  process.env.OVERLAY_DATA_DIR = app.isPackaged
    ? app.getPath('userData')
    : path.join(__dirname, '..');

  const { server } = await import('../server.js');
  await new Promise((resolve, reject) => {
    if (server.listening) return resolve();
    server.once('listening', resolve);
    server.once('error', reject);
  });

  baseUrl = `http://127.0.0.1:${port}`;
  loadState();
  clampToScreen();
  createMenu();

  const panel = createPanelWindow();
  const overlay = createOverlayWindow();
  const panelReady = new Promise((resolve) => panel.webContents.once('did-finish-load', resolve));
  const overlayReady = new Promise((resolve) => overlay.webContents.once('did-finish-load', resolve));
  await Promise.all([panelReady, overlayReady]);

  if (SMOKE) {
    const result = {
      title: await panel.webContents.executeJavaScript('document.title'),
      appMode: await overlay.webContents.executeJavaScript(
        'document.body.classList.contains("app")',
      ),
    };
    fs.writeFileSync(path.join(os.tmpdir(), 'overlaytt-smoke.txt'), JSON.stringify(result));
    app.exit(result.appMode && result.title ? 0 : 1);
  }
}

if (!SMOKE && !app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (panelWin) {
      panelWin.show();
      panelWin.focus();
    }
  });

  app.whenReady().then(start).catch((err) => {
    console.error(err);
    dialog.showErrorBox('Overlay TT gagal dimulai', String(err?.stack || err));
    app.exit(1);
  });

  app.on('window-all-closed', () => app.quit());
}
