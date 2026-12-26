const { app, BrowserWindow, Menu, dialog, ipcMain, nativeImage, nativeTheme, protocol, shell } = require('electron');
const { execFile } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

// Formats offered in the file dialog and registered with Windows.
const VIDEO_EXT = ['mp4', 'm4v', 'mkv', 'webm', 'mov', 'ogv', '3gp'];
// Also accepted when opened directly; the player reports an error if the codec is unsupported.
const OTHER_EXT = ['avi', 'wmv', 'flv', 'mpg', 'mpeg', 'ts', 'm2ts'];
const SUB_EXT = ['srt', 'vtt'];

const ORIGIN = 'player://app';
const UI_DIR = path.join(__dirname, 'ui');
const MIME = {
  html: 'text/html', js: 'text/javascript', css: 'text/css', svg: 'image/svg+xml',
  mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/mp4', webm: 'video/webm', mkv: 'video/webm', ogv: 'video/ogg',
};

const extOf = (p) => path.extname(p).slice(1).toLowerCase();
const isVideo = (p) => VIDEO_EXT.includes(extOf(p)) || OTHER_EXT.includes(extOf(p));

// The page and the videos share one origin, so audio processing and range seeking both work.
protocol.registerSchemesAsPrivileged([
  { scheme: 'player', privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true } },
]);

let win = null;
let pendingFile = null;
const allowedMedia = new Set();

function fileFromArgs(argv, cwd = process.cwd()) {
  for (const arg of argv.slice(1)) {
    if (arg.startsWith('--') || !isVideo(arg)) continue;
    const full = path.resolve(cwd, arg);
    if (fs.existsSync(full)) return full;
  }
  return null;
}

/* ---------- player:// protocol ---------- */

// Opens the file per chunk: the player abandons requests on every seek, and a handle
// held for the life of the request would leak.
function streamRange(file, start, end) {
  let pos = start;
  return new ReadableStream({
    async pull(controller) {
      const size = Math.min(1024 * 1024, end - pos + 1);
      if (size <= 0) {
        controller.close();
        return;
      }
      const handle = await fs.promises.open(file, 'r');
      let result;
      try {
        result = await handle.read(new Uint8Array(size), 0, size, pos);
      } finally {
        await handle.close();
      }
      if (!result.bytesRead) {
        controller.close();
        return;
      }
      pos += result.bytesRead;
      controller.enqueue(result.buffer.subarray(0, result.bytesRead));
    },
  }, { highWaterMark: 1 });
}

async function serveMedia(request, file) {
  if (!allowedMedia.has(file)) return new Response('Forbidden', { status: 403 });
  let size;
  try {
    size = (await fs.promises.stat(file)).size;
  } catch {
    return new Response('Not found', { status: 404 });
  }
  const headers = {
    'Content-Type': MIME[extOf(file)] || 'application/octet-stream',
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-store',
  };
  const match = /^bytes=(\d*)-(\d*)$/.exec(request.headers.get('Range') || '');
  let start = 0;
  let end = size - 1;
  if (match && (match[1] || match[2])) {
    if (match[1]) {
      start = Number(match[1]);
      if (match[2]) end = Math.min(Number(match[2]), end);
    } else {
      start = Math.max(0, size - Number(match[2]));
    }
    if (start > end) {
      return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } });
    }
    headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
  }
  headers['Content-Length'] = String(end - start + 1);
  return new Response(streamRange(file, start, end), { status: headers['Content-Range'] ? 206 : 200, headers });
}

async function handleProtocol(request) {
  const url = new URL(request.url);
  if (url.pathname === '/media') return serveMedia(request, url.searchParams.get('p') || '');
  const file = path.join(UI_DIR, path.normalize(decodeURIComponent(url.pathname)));
  if (!file.startsWith(UI_DIR + path.sep)) return new Response('Forbidden', { status: 403 });
  try {
    const body = await fs.promises.readFile(file);
    return new Response(body, { headers: { 'Content-Type': MIME[extOf(file)] || 'application/octet-stream' } });
  } catch {
    return new Response('Not found', { status: 404 });
  }
}

/* ---------- files ---------- */

async function describeVideo(file) {
  if (typeof file !== 'string' || !isVideo(file)) return { error: 'This is not a video file.' };
  file = path.resolve(file);
  let stat;
  try {
    stat = await fs.promises.stat(file);
  } catch {
    return { error: 'This file no longer exists.' };
  }
  const dir = path.dirname(file);
  const base = path.basename(file, path.extname(file)).toLowerCase();
  let names = [];
  try {
    names = await fs.promises.readdir(dir);
  } catch { /* an unreadable folder just means no next/previous video */ }
  const order = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' }).compare;
  allowedMedia.add(file);
  return {
    path: file,
    name: path.basename(file, path.extname(file)),
    fileName: path.basename(file),
    size: stat.size,
    url: `${ORIGIN}/media?p=${encodeURIComponent(file)}`,
    siblings: names.filter(isVideo).sort(order).map((n) => path.join(dir, n)),
    subtitles: names
      .filter((n) => SUB_EXT.includes(extOf(n)) && n.toLowerCase().startsWith(base))
      .sort(order)
      .map((n) => path.join(dir, n)),
  };
}

function decodeText(buf) {
  if (buf[0] === 0xff && buf[1] === 0xfe) return new TextDecoder('utf-16le').decode(buf);
  if (buf[0] === 0xfe && buf[1] === 0xff) return new TextDecoder('utf-16be').decode(buf);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    // Older subtitle files: mostly-accented bytes means Arabic, a few means Western European.
    let high = 0;
    let latin = 0;
    for (const b of buf) {
      if (b >= 0x80) high++;
      else if ((b | 32) >= 97 && (b | 32) <= 122) latin++;
    }
    return new TextDecoder(high > latin ? 'windows-1256' : 'windows-1252').decode(buf);
  }
}

/* ---------- Windows integration ---------- */

const reg = (...args) => new Promise((resolve, reject) => {
  execFile('reg.exe', ['add', ...args, '/f'], { windowsHide: true }, (err) => (err ? reject(err) : resolve()));
});

// Adds the app to "Open with" and to Settings > Default apps, for the current user only.
async function registerWithWindows() {
  const exe = process.execPath;
  const progId = 'LocalPlayer.Video';
  const classes = 'HKCU\\Software\\Classes';
  const caps = 'HKCU\\Software\\LocalPlayer\\Capabilities';
  await reg(`${classes}\\${progId}`, '/ve', '/d', 'Video file');
  await reg(`${classes}\\${progId}\\DefaultIcon`, '/ve', '/d', `${exe},0`);
  await reg(`${classes}\\${progId}\\shell\\open\\command`, '/ve', '/d', `"${exe}" "%1"`);
  await reg(caps, '/v', 'ApplicationName', '/d', 'Local Player');
  await reg(caps, '/v', 'ApplicationDescription', '/d', 'Plays local video files');
  for (const ext of VIDEO_EXT) {
    await reg(`${classes}\\.${ext}\\OpenWithProgids`, '/v', progId, '/t', 'REG_SZ', '/d', '');
    await reg(`${caps}\\FileAssociations`, '/v', `.${ext}`, '/d', progId);
  }
  await reg('HKCU\\Software\\RegisteredApplications', '/v', 'Local Player', '/d', 'Software\\LocalPlayer\\Capabilities');
  shell.writeShortcutLink(path.join(app.getPath('desktop'), 'Local Player.lnk'), { target: exe });
}

/* ---------- IPC ---------- */

function setupIpc() {
  ipcMain.handle('initial-file', () => {
    const file = pendingFile;
    pendingFile = null;
    return { file, packaged: app.isPackaged };
  });
  ipcMain.handle('describe', (_e, file) => describeVideo(file));
  ipcMain.handle('pick-video', async () => {
    const res = await dialog.showOpenDialog(win, {
      title: 'Open video',
      properties: ['openFile'],
      filters: [{ name: 'Videos', extensions: [...VIDEO_EXT, ...OTHER_EXT] }],
    });
    return res.canceled ? null : res.filePaths[0];
  });
  ipcMain.handle('pick-subtitle', async (_e, videoPath) => {
    const res = await dialog.showOpenDialog(win, {
      title: 'Open subtitles',
      defaultPath: videoPath ? path.dirname(videoPath) : undefined,
      properties: ['openFile'],
      filters: [{ name: 'Subtitles', extensions: SUB_EXT }],
    });
    return res.canceled ? null : res.filePaths[0];
  });
  ipcMain.handle('read-subtitle', async (_e, file) => {
    if (typeof file !== 'string' || !SUB_EXT.includes(extOf(file))) return null;
    try {
      return decodeText(await fs.promises.readFile(file));
    } catch {
      return null;
    }
  });
  ipcMain.handle('thumbnail', async (_e, file) => {
    if (typeof file !== 'string' || !isVideo(file)) return null;
    try {
      return (await nativeImage.createThumbnailFromPath(file, { width: 480, height: 270 })).toDataURL();
    } catch {
      return null;
    }
  });
  ipcMain.handle('reveal', (_e, file) => {
    if (allowedMedia.has(file)) shell.showItemInFolder(file);
  });
  ipcMain.handle('make-default', async () => {
    try {
      await registerWithWindows();
      await shell.openExternal('ms-settings:defaultapps?registeredAppUser=Local%20Player');
      return true;
    } catch {
      return false;
    }
  });
}

/* ---------- window ---------- */

function createWindow() {
  win = new BrowserWindow({
    width: 1120,
    height: 670,
    minWidth: 560,
    minHeight: 360,
    show: false,
    backgroundColor: '#0f0f0f',
    title: 'Local Player',
    icon: path.join(__dirname, '..', 'assets', 'icon.ico'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      autoplayPolicy: 'no-user-gesture-required',
    },
  });
  win.once('ready-to-show', () => win.show());
  win.on('closed', () => { win = null; });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.loadURL(`${ORIGIN}/index.html`);
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  pendingFile = fileFromArgs(process.argv);
  app.on('second-instance', (_e, argv, cwd) => {
    const file = fileFromArgs(argv, cwd);
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.focus();
    if (file) win.webContents.send('open-file', file);
  });
  app.on('window-all-closed', () => app.quit());
  app.whenReady().then(() => {
    nativeTheme.themeSource = 'dark';
    Menu.setApplicationMenu(null);
    protocol.handle('player', handleProtocol);
    setupIpc();
    createWindow();
  });
}
