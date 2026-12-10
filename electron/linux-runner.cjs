'use strict';

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { spawn, execFile } = require('node:child_process');
const { StringDecoder } = require('node:string_decoder');

const STOCKFISH_BASE_URL = 'https://github.com/official-stockfish/Stockfish/releases/download/sf_19/';
const PRESERVED_USER_ENTRIES = new Set([
  'config.json',
  '.reader_templates.json',
  '.reader_draft.json',
  'reader_profiles',
  'aplicativo.log',
  'instalacao.log',
  '.venv',
  'engine',
  'downloads',
]);

function getLinuxRoot() {
  const dataHome = process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share');
  return path.join(dataHome, 'ChessVisionLab');
}

function getPayloadSource(isPackaged, resourcesPath) {
  if (isPackaged && resourcesPath) {
    return path.join(resourcesPath, 'payload', 'ChessVisionLab');
  }
  return path.join(__dirname, '../backend/payload/ChessVisionLab');
}

function cleanPythonEnv(env = process.env) {
  const blocked = new Set(['TCL_LIBRARY', 'TK_LIBRARY', 'PYTHONHOME', 'PYTHONPATH']);
  const out = {};
  for (const [k, v] of Object.entries(env)) {
    if (!blocked.has(k.toUpperCase())) out[k] = v;
  }
  return out;
}

async function syncPayload(sourceDir, destDir) {
  await fsp.mkdir(destDir, { recursive: true });

  async function walk(src, dst, isTopLevel) {
    const entries = await fsp.readdir(src, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name === '__pycache__' || entry.name.endsWith('.pyc')) continue;
      if (isTopLevel && PRESERVED_USER_ENTRIES.has(entry.name)) continue;

      const srcPath = path.join(src, entry.name);
      const dstPath = path.join(dst, entry.name);

      if (entry.isDirectory()) {
        await fsp.mkdir(dstPath, { recursive: true });
        await walk(srcPath, dstPath, false);
        continue;
      }

      const data = await fsp.readFile(srcPath);
      const existing = await fsp.readFile(dstPath).catch(() => null);
      if (existing && existing.equals(data)) continue;

      await fsp.mkdir(path.dirname(dstPath), { recursive: true });
      const tmp = `${dstPath}.tmp-${process.pid}`;
      await fsp.writeFile(tmp, data);
      await fsp.rename(tmp, dstPath);
    }
  }

  await walk(sourceDir, destDir, true);
}

function isIgnoredEngineArtifact(name) {
  return /\.(zip|tar|gz|xz|bz2|txt|md|exe|dll|so)$/i.test(name);
}

async function isExecutableFile(filePath) {
  try {
    const st = await fsp.stat(filePath);
    if (!st.isFile()) return false;
    await fsp.access(filePath, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

async function findLinuxStockfish(destDir) {
  const engineRoot = path.join(destDir, 'engine');

  async function scan(dir, depth = 0) {
    if (depth > 5) return '';
    const entries = await fsp.readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        const found = await scan(full, depth + 1);
        if (found) return found;
      } else if (
        /^stockfish/i.test(entry.name) &&
        !isIgnoredEngineArtifact(entry.name) &&
        (await isExecutableFile(full))
      ) {
        return full;
      }
    }
    return '';
  }

  const bundled = await scan(engineRoot, 0);
  if (bundled) return bundled;

  const systemCandidates = ['/usr/games/stockfish', '/usr/bin/stockfish', '/usr/local/bin/stockfish'];
  for (const candidate of systemCandidates) {
    if (await isExecutableFile(candidate)) return candidate;
  }

  const pathDirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  for (const dir of pathDirs) {
    const candidate = path.join(dir, 'stockfish');
    if (await isExecutableFile(candidate)) return candidate;
  }

  return '';
}

function selectStockfishAsset(arch = process.arch) {
  if (arch === 'arm64') {
    return 'stockfish-linux-arm64-universal.tar.gz';
  }
  return 'stockfish-linux-x86-64-universal.tar.gz';
}

function validateTarEntries(entries) {
  if (!Array.isArray(entries) || entries.length === 0) {
    throw new Error('Arquivo tar vazio ou inválido.');
  }
  for (const raw of entries) {
    const entry = String(raw || '').trim();
    if (!entry) {
      throw new Error('Entrada vazia encontrada no arquivo tar.');
    }
    if (entry.startsWith('/') || entry.startsWith('\\')) {
      throw new Error(`Caminho absoluto inseguro no tar: ${entry}`);
    }
    const normalized = path.posix.normalize(entry);
    if (normalized === '..' || normalized.startsWith('../') || normalized.includes('/../')) {
      throw new Error(`Caminho inseguro (path traversal) no tar: ${entry}`);
    }
  }
  return true;
}

function execPromise(binary, args, opts = {}) {
  return new Promise((resolve, reject) => {
    execFile(binary, args, { maxBuffer: 8 * 1024 * 1024, ...opts }, (err, stdout, stderr) => {
      if (err) {
        err.stdout = stdout;
        err.stderr = stderr;
        reject(err);
        return;
      }
      resolve({ stdout, stderr });
    });
  });
}

async function verifyStockfishUci(binPath) {
  if (!binPath || !(await isExecutableFile(binPath))) return false;
  return new Promise((resolve) => {
    let output = '';
    let settled = false;
    const child = spawn(binPath, [], { stdio: ['pipe', 'pipe', 'pipe'] });
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        child.kill();
        resolve(false);
      }
    }, 15000);

    const finish = (ok) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(ok);
    };

    child.stdout.on('data', (chunk) => {
      output += chunk.toString('utf8');
      if (output.includes('uciok')) {
        finish(true);
        child.kill();
      }
    });
    child.on('error', () => finish(false));
    child.on('close', () => finish(output.includes('uciok')));
    child.stdin.write('uci\nquit\n');
    child.stdin.end();
  });
}

function runStreamed(binary, args, opts, logFn, onChild) {
  return new Promise((resolve, reject) => {
    const child = spawn(binary, args, { ...opts, stdio: ['ignore', 'pipe', 'pipe'] });
    if (onChild) onChild(child);

    let pending = '';
    const decoder = new StringDecoder('utf8');
    const flushLines = (data) => {
      pending += decoder.write(data);
      const lines = pending.split(/\r?\n/);
      pending = lines.pop();
      for (const line of lines) logFn(line);
    };

    child.stdout.on('data', flushLines);
    child.stderr.on('data', flushLines);
    child.once('error', reject);
    child.once('close', (code) => {
      pending += decoder.end();
      if (pending) logFn(pending);
      if (code === 0) resolve();
      else reject(new Error(`Operação encerrada com código ${code}. Consulte o registro.`));
    });
  });
}

async function downloadFile(url, destFile, logFn) {
  const existing = await fsp.stat(destFile).catch(() => null);
  if (existing && existing.size > 100000) {
    logFn(`Arquivo armazenado: ${destFile}`);
    return;
  }

  await fsp.mkdir(path.dirname(destFile), { recursive: true });
  const tmp = `${destFile}.partial`;
  await fsp.rm(tmp, { force: true });

  const response = await fetch(url, {
    headers: { 'User-Agent': 'ChessVisionLab-LinuxManager/1.0' },
    signal: AbortSignal.timeout(18 * 60 * 1000),
  });
  if (!response.ok || !response.body) {
    throw new Error(`Download retornou HTTP ${response.status} (${url})`);
  }

  const expected = Number(response.headers.get('content-length') || 0);
  const writer = fs.createWriteStream(tmp);
  let total = 0;
  let lastReport = Date.now();

  try {
    for await (const chunk of response.body) {
      total += chunk.length;
      if (!writer.write(chunk)) {
        await new Promise((r) => writer.once('drain', r));
      }
      if (Date.now() - lastReport > 4000) {
        if (expected > 0) {
          const pct = Math.round((total * 100) / expected);
          logFn(`Baixados ${(total / 1048576).toFixed(1)} de ${(expected / 1048576).toFixed(1)} MB (${pct}%)`);
        } else {
          logFn(`Baixados ${(total / 1048576).toFixed(1)} MB`);
        }
        lastReport = Date.now();
      }
    }
    await new Promise((resolve, reject) => {
      writer.end((err) => (err ? reject(err) : resolve()));
    });
  } catch (err) {
    writer.destroy();
    await fsp.rm(tmp, { force: true });
    throw err;
  }

  if (expected > 0 && total !== expected) {
    await fsp.rm(tmp, { force: true });
    throw new Error(`Download incompleto: ${total}/${expected} bytes`);
  }
  if (total < 100000) {
    await fsp.rm(tmp, { force: true });
    throw new Error('Arquivo baixado é muito pequeno.');
  }
  await fsp.rename(tmp, destFile);
}

async function probeSystemPython() {
  const hasDisplay = Boolean(process.env.DISPLAY || process.env.WAYLAND_DISPLAY);
  const probe = hasDisplay
    ? "import sys,tkinter as tk,venv,ensurepip; assert sys.version_info >= (3,11); r=tk.Tk(); r.withdraw(); r.update_idletasks(); r.destroy()"
    : "import sys,tkinter,venv,ensurepip; assert sys.version_info >= (3,11)";

  for (const bin of ['python3', 'python']) {
    try {
      await execPromise(bin, ['-c', probe], { env: cleanPythonEnv(), timeout: 12000 });
      return bin;
    } catch {
      // try next candidate
    }
  }
  return '';
}

async function checkVenv(venvPython) {
  const hasDisplay = Boolean(process.env.DISPLAY || process.env.WAYLAND_DISPLAY);
  const probe = hasDisplay
    ? "import chess,chess.engine,tkinter as tk; from PIL import ImageGrab,ImageTk; assert hasattr(chess,'Board'); r=tk.Tk(); r.withdraw(); r.update_idletasks(); r.destroy()"
    : "import chess,chess.engine,tkinter; from PIL import ImageGrab,ImageTk; assert hasattr(chess,'Board')";
  await execPromise(venvPython, ['-c', probe], { env: cleanPythonEnv(), timeout: 15000 });
}

async function ensureLinuxVenv(destDir, systemPython, repair, logFn, onChild) {
  const venvDir = path.join(destDir, '.venv');
  const venvPython = path.join(venvDir, 'bin', 'python');

  if (!repair) {
    const valid = await checkVenv(venvPython).then(() => true).catch(() => false);
    if (valid) {
      logFn('Dependências Python e Tkinter aprovadas. Sem reinstalação.');
      return venvPython;
    }
    const basicOk = await execPromise(venvPython, ['-c', 'import tkinter,pip'], {
      env: cleanPythonEnv(),
      timeout: 10000,
    }).then(() => true).catch(() => false);

    if (basicOk) {
      logFn('Python e Tk funcionam; atualizando dependências no ambiente existente...');
      await runStreamed(
        venvPython,
        ['-m', 'pip', 'install', '--disable-pip-version-check', '-r', path.join(destDir, 'requirements.txt')],
        { cwd: destDir, env: cleanPythonEnv() },
        logFn,
        onChild
      );
      await checkVenv(venvPython);
      return venvPython;
    }
  }

  await fsp.rm(venvDir, { recursive: true, force: true });
  logFn('Criando ambiente virtual isolado (.venv)...');
  await runStreamed(systemPython, ['-m', 'venv', venvDir], { cwd: destDir, env: cleanPythonEnv() }, logFn, onChild);
  await runStreamed(
    venvPython,
    ['-m', 'pip', 'install', '--disable-pip-version-check', '-r', path.join(destDir, 'requirements.txt')],
    { cwd: destDir, env: cleanPythonEnv() },
    logFn,
    onChild
  );
  await checkVenv(venvPython);
  return venvPython;
}

async function ensureLinuxStockfish(destDir, repair, logFn) {
  const current = await findLinuxStockfish(destDir);
  if (!repair && current && (await verifyStockfishUci(current))) {
    logFn(`Stockfish verificado via UCI: ${current}`);
    return current;
  }

  const asset = selectStockfishAsset(process.arch);
  const tarDest = path.join(destDir, 'downloads', asset);
  if (repair) await fsp.rm(tarDest, { force: true });

  logFn(`Baixando Stockfish 19 oficial (${asset})...`);
  await downloadFile(`${STOCKFISH_BASE_URL}${asset}`, tarDest, logFn);

  const listFlag = asset.endsWith('.gz') ? '-tzf' : '-tf';
  const extractFlag = asset.endsWith('.gz') ? '-xzf' : '-xf';
  const { stdout } = await execPromise('tar', [listFlag, tarDest], { timeout: 30000 });
  const entries = stdout.split(/\r?\n/).filter(Boolean);
  validateTarEntries(entries);

  const engineDir = path.join(destDir, 'engine');
  await fsp.mkdir(engineDir, { recursive: true });
  await execPromise('tar', [extractFlag, tarDest, '-C', engineDir], { timeout: 60000 });

  // Ensure extracted stockfish binary is executable
  const walkAndChmod = async (dir, depth = 0) => {
    if (depth > 5) return;
    const list = await fsp.readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const item of list) {
      const p = path.join(dir, item.name);
      if (item.isDirectory()) await walkAndChmod(p, depth + 1);
      else if (/^stockfish/i.test(item.name) && !isIgnoredEngineArtifact(item.name)) {
        await fsp.chmod(p, 0o755).catch(() => {});
      }
    }
  };
  await walkAndChmod(engineDir);

  const bin = await findLinuxStockfish(destDir);
  if (!(await verifyStockfishUci(bin))) {
    throw new Error('O executável Stockfish não passou no teste UCI.');
  }
  logFn(`Stockfish pronto: ${bin}`);
  return bin;
}

async function healthReady() {
  try {
    const res = await fetch('http://127.0.0.1:8765/health', { signal: AbortSignal.timeout(800) });
    if (!res.ok) return false;
    const body = await res.text();
    return body.includes('ChessVision Lab');
  } catch {
    return false;
  }
}

async function launchLinuxApp(destDir, venvPython, logFn) {
  if (await healthReady()) {
    logFn('Já existe uma instância do ChessVision Lab ativa na porta 8765.');
    return;
  }

  const logPath = path.join(destDir, 'aplicativo.log');
  const outFd = fs.openSync(logPath, 'a');
  const child = spawn(venvPython, ['app.py'], {
    cwd: destDir,
    env: cleanPythonEnv(),
    detached: true,
    stdio: ['ignore', outFd, outFd],
  });
  fs.closeSync(outFd);

  let exited = null;
  child.once('exit', (code, signal) => {
    exited = `código ${code ?? signal}`;
  });
  child.unref();

  const deadline = Date.now() + 12000;
  while (Date.now() < deadline) {
    if (exited !== null) {
      throw new Error(`O programa terminou ao iniciar (${exited}). Consulte aplicativo.log.`);
    }
    if (await healthReady()) {
      logFn(`Interface iniciada (PID ${child.pid}) e servidor localhost confirmado.`);
      return;
    }
    await new Promise((r) => setTimeout(r, 350));
  }

  throw new Error('A interface não ativou o servidor local na porta 8765. Consulte aplicativo.log.');
}

async function runLinuxAction(action, { destDir, payloadDir, emit, onChild }) {
  await fsp.mkdir(destDir, { recursive: true });
  const installLog = path.join(destDir, 'instalacao.log');

  const log = (text) => {
    emit(text);
    fs.appendFile(installLog, `${text}\n`, () => {});
  };
  const stage = (num, title) => {
    log('');
    log('========================================================');
    log(` ETAPA ${num}/7 - ${title}`);
    log('========================================================');
  };

  log('CHESSVISION LAB 2.1 - LINUX MANAGER');
  log(`Local: ${destDir}`);

  if (action === 'launch') {
    await syncPayload(payloadDir, destDir);
    const venvPython = path.join(destDir, '.venv', 'bin', 'python');
    const valid = await checkVenv(venvPython).then(() => true).catch(() => false);
    if (!valid) {
      const sysPy = await probeSystemPython();
      if (!sysPy) {
        throw new Error('Python 3.11+ com Tkinter/venv não encontrado. Instale com: sudo apt update && sudo apt install -y python3-tk python3-venv');
      }
      await ensureLinuxVenv(destDir, sysPy, false, log, onChild);
    }
    await launchLinuxApp(destDir, venvPython, log);
    return;
  }

  if (action === 'diagnose') {
    const venvPython = path.join(destDir, '.venv', 'bin', 'python');
    const valid = await checkVenv(venvPython).then(() => true).catch(() => false);
    if (!valid) {
      throw new Error('Ambiente Python ausente ou incompleto. Execute Instalar componentes primeiro.');
    }
    stage(7, 'Diagnostico completo');
    await runStreamed(venvPython, ['diagnostico.py'], { cwd: destDir, env: cleanPythonEnv() }, log, onChild);
    return;
  }

  const repair = action === 'repair';

  stage(1, 'Arquivos do programa');
  await syncPayload(payloadDir, destDir);
  log('Código, testes e extensão copiados com sucesso.');

  stage(2, 'Python 3 + teste REAL de janela Tkinter');
  const sysPy = await probeSystemPython();
  if (!sysPy) {
    throw new Error(
      'Python 3.11+ com Tkinter ou venv não encontrado. No Linux Mint/Ubuntu execute: sudo apt update && sudo apt install -y python3-tk python3-venv'
    );
  }
  log(`Python detectado: ${sysPy}`);

  stage(3, 'Ambiente isolado e teste de janela');
  const venvPython = await ensureLinuxVenv(destDir, sysPy, repair, log, onChild);

  stage(4, 'Motor Stockfish 19 - oficial');
  await ensureLinuxStockfish(destDir, repair, log);

  stage(5, 'Integracao e testes reais');
  await runStreamed(venvPython, ['diagnostico.py'], { cwd: destDir, env: cleanPythonEnv() }, log, onChild);

  stage(6, 'Atalho e extensao Chrome/Edge');
  log(`Extensão disponível em: ${path.join(destDir, 'extension')}`);
  log('Compatível com Google Chrome, Chromium, Brave e Microsoft Edge no Linux.');

  stage(7, 'Abrir ChessVision Lab');
  log('Instalação concluída. Clique em Abrir ChessVision para iniciar.');
}

module.exports = {
  getLinuxRoot,
  getPayloadSource,
  syncPayload,
  findLinuxStockfish,
  selectStockfishAsset,
  validateTarEntries,
  verifyStockfishUci,
  runLinuxAction,
};
