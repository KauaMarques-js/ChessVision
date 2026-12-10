'use strict';

const { app, BrowserWindow, ipcMain, shell, dialog, clipboard } = require('electron');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { StringDecoder } = require('node:string_decoder');
const { parseStage, safeAction } = require('./protocol.cjs');
const {
  getLinuxRoot,
  getPayloadSource,
  findLinuxStockfish,
  runLinuxAction,
} = require('./linux-runner.cjs');

let mainWindow = null;
let child = null;
let busy = false;
const history = [];
let lastOperation = null;

function root() {
  if (process.platform === 'linux') {
    return getLinuxRoot();
  }
  return path.join(process.env.LOCALAPPDATA || app.getPath('userData'), 'ChessVisionLab');
}

function helper() {
  return app.isPackaged
    ? path.join(process.resourcesPath, 'chessvision-helper.exe')
    : path.join(__dirname, '../resources/chessvision-helper.exe');
}

async function exists(targetPath) {
  return Boolean(await fs.stat(targetPath).catch(() => null));
}

function emit(event) {
  history.push(event);
  if (history.length > 1500) history.shift();
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('manager:event', event);
  }
}

async function findWindowsStockfish(engineDir) {
  let found = false;
  async function scan(dir, depth = 0) {
    if (depth > 5 || found) return;
    const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (entry.isDirectory()) {
        await scan(path.join(dir, entry.name), depth + 1);
      } else if (/^stockfish.*\.exe$/i.test(entry.name)) {
        found = true;
        return;
      }
    }
  }
  await scan(engineDir);
  return found;
}

async function status() {
  const base = root();
  const isLinux = process.platform === 'linux';
  const pythonPath = isLinux
    ? path.join(base, '.venv', 'bin', 'python')
    : path.join(base, '.venv', 'Scripts', 'python.exe');

  const engine = isLinux
    ? Boolean(await findLinuxStockfish(base))
    : await findWindowsStockfish(path.join(base, 'engine'));

  let online = false;
  try {
    const res = await fetch('http://127.0.0.1:8765/health', { signal: AbortSignal.timeout(900) });
    const body = await res.text();
    online = res.ok && body.includes('ChessVision Lab');
  } catch {
    online = false;
  }

  return {
    root: base,
    platform: process.platform,
    busy,
    online,
    python: await exists(pythonPath),
    engine,
    extension: await exists(path.join(base, 'extension', 'manifest.json')),
    lastOperation,
    history,
  };
}

async function runWindowsAction(args, action) {
  await fs.access(helper());
  child = spawn(helper(), args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let pending = '';
  const decoder = new StringDecoder('utf8');

  const handleLine = (value) => {
    emit({ type: 'log', text: value, time: Date.now() });
    const stage = parseStage(value);
    if (stage) emit({ type: 'stage', action, ...stage });
  };

  const handleChunk = (data) => {
    pending += decoder.write(data);
    const lines = pending.split(/\r?\n/);
    pending = lines.pop();
    for (const line of lines) handleLine(line);
  };

  child.stdout.on('data', handleChunk);
  child.stderr.on('data', handleChunk);

  await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`Operação encerrada com código ${code}. Consulte o registro.`));
    });
  });

  pending += decoder.end();
  if (pending) handleLine(pending);
}

async function run(action) {
  const args = safeAction(action);
  if (process.platform !== 'win32' && process.platform !== 'linux') {
    throw new Error('Instalação e execução disponíveis no Windows x64 e Linux x64.');
  }
  if (busy) {
    throw new Error('Aguarde a operação em andamento.');
  }

  busy = true;
  lastOperation = { action, state: 'running' };
  emit({ type: 'start', action, time: Date.now() });

  try {
    if (process.platform === 'win32') {
      await runWindowsAction(args, action);
    } else {
      const payloadDir = getPayloadSource(app.isPackaged, process.resourcesPath);
      await runLinuxAction(action, {
        destDir: root(),
        payloadDir,
        emit: (value) => {
          emit({ type: 'log', text: value, time: Date.now() });
          const stage = parseStage(value);
          if (stage) emit({ type: 'stage', action, ...stage });
        },
        onChild: (proc) => {
          child = proc;
        },
      });
    }
    lastOperation = { action, state: 'success' };
    emit({ type: 'done', action, time: Date.now() });
  } catch (error) {
    lastOperation = { action, state: 'error', message: error.message };
    emit({ type: 'failure', action, text: error.message, time: Date.now() });
  } finally {
    busy = false;
    child = null;
  }

  return status();
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  });

  app.on('before-quit', () => {
    if (child && !child.killed) {
      try {
        child.kill();
      } catch {
        // ignore cleanup errors
      }
    }
  });

  app.whenReady().then(() => {
    const windowOptions = {
      width: 1250,
      height: 850,
      minWidth: 1000,
      minHeight: 720,
      backgroundColor: '#111723',
      autoHideMenuBar: true,
      title: 'ChessVision Manager',
      webPreferences: {
        preload: path.join(__dirname, 'preload.cjs'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    };
    if (process.platform === 'win32') {
      windowOptions.icon = app.isPackaged
        ? path.join(process.resourcesPath, 'icon.ico')
        : path.join(__dirname, '../resources/icon.ico');
    }

    mainWindow = new BrowserWindow(windowOptions);
    mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    mainWindow.webContents.on('will-navigate', (e) => e.preventDefault());
    mainWindow.loadFile(path.join(__dirname, '../dist/index.html'));

    mainWindow.on('close', (e) => {
      if (busy) {
        e.preventDefault();
        dialog.showMessageBox(mainWindow, {
          type: 'info',
          message: 'Uma operação está em andamento.',
          detail: 'Aguarde a conclusão antes de fechar a central.',
          buttons: ['Entendi'],
        });
      }
    });

    ipcMain.handle('manager:status', () => status());
    ipcMain.handle('manager:run', (_, action) => run(action));
    ipcMain.handle('manager:folder', async (_, kind) => {
      const locations = {
        installation: root(),
        extension: path.join(root(), 'extension'),
        logs: root(),
      };
      if (!Object.hasOwn(locations, kind)) throw new Error('Pasta inválida.');
      if (!(await exists(locations[kind]))) throw new Error('Instale os componentes primeiro.');
      const error = await shell.openPath(locations[kind]);
      if (error) throw new Error(error);
    });
    ipcMain.handle('manager:copy-extension', () => {
      clipboard.writeText(path.join(root(), 'extension'));
    });
    ipcMain.handle('manager:export', async () => {
      const result = await dialog.showSaveDialog(mainWindow, {
        defaultPath: 'ChessVision-registro.txt',
        filters: [{ name: 'Texto', extensions: ['txt'] }],
      });
      if (result.canceled) return false;
      const content = history
        .filter((e) => e.type === 'log' || e.type === 'failure')
        .map((e) => e.text)
        .join(os.EOL);
      await fs.writeFile(result.filePath, content, 'utf8');
      return true;
    });
  });

  app.on('window-all-closed', () => app.quit());
}
