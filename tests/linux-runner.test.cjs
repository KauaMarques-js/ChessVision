const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const {
  syncPayload,
  findLinuxStockfish,
  selectStockfishAsset,
  validateTarEntries,
} = require('../electron/linux-runner.cjs');

test('syncPayload copia arquivos, ignora __pycache__ e preserva config.json', async () => {
  const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'cv-sync-'));
  try {
    const src = path.join(tmp, 'src');
    const dst = path.join(tmp, 'dst');
    await fsp.mkdir(path.join(src, '__pycache__'), { recursive: true });
    await fsp.mkdir(path.join(src, 'extension'), { recursive: true });
    await fsp.writeFile(path.join(src, 'app.py'), 'print("v2")\n');
    await fsp.writeFile(path.join(src, 'config.json'), '{"should":"not overwrite"}');
    await fsp.writeFile(path.join(src, '__pycache__', 'app.cpython-312.pyc'), 'pyc');
    await fsp.writeFile(path.join(src, 'extension', 'manifest.json'), '{"manifest_version":3}');

    await fsp.mkdir(dst, { recursive: true });
    await fsp.writeFile(path.join(dst, 'config.json'), '{"depth":42}');

    await syncPayload(src, dst);

    assert.equal(await fsp.readFile(path.join(dst, 'app.py'), 'utf8'), 'print("v2")\n');
    assert.equal(await fsp.readFile(path.join(dst, 'config.json'), 'utf8'), '{"depth":42}');
    assert.equal(fs.existsSync(path.join(dst, '__pycache__')), false);
    assert.equal(
      await fsp.readFile(path.join(dst, 'extension', 'manifest.json'), 'utf8'),
      '{"manifest_version":3}'
    );
  } finally {
    await fsp.rm(tmp, { recursive: true, force: true });
  }
});

test('findLinuxStockfish encontra executavel e ignora artefatos nao executaveis', async () => {
  const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'cv-sf-'));
  try {
    const engineDir = path.join(tmp, 'engine', 'stockfish');
    await fsp.mkdir(engineDir, { recursive: true });
    await fsp.writeFile(path.join(engineDir, 'stockfish-readme.txt'), 'info');
    await fsp.writeFile(path.join(engineDir, 'stockfish-ubuntu-x86-64.tar'), 'tar');
    const nonExec = path.join(engineDir, 'stockfish-nonexec');
    await fsp.writeFile(nonExec, '#!/bin/sh\necho hi\n');
    await fsp.chmod(nonExec, 0o644);

    const validExec = path.join(engineDir, 'stockfish-ubuntu-x86-64-avx2');
    await fsp.writeFile(validExec, '#!/bin/sh\necho uciok\n');
    await fsp.chmod(validExec, 0o755);

    const found = await findLinuxStockfish(tmp);
    assert.equal(found, validExec);
  } finally {
    await fsp.rm(tmp, { recursive: true, force: true });
  }
});

test('selectStockfishAsset escolhe variante universal conforme arquitetura', () => {
  assert.equal(selectStockfishAsset('x64'), 'stockfish-linux-x86-64-universal.tar.gz');
  assert.equal(selectStockfishAsset('arm64'), 'stockfish-linux-arm64-universal.tar.gz');
});

test('validateTarEntries rejeita caminhos inseguros e aceita caminhos relativos', () => {
  assert.throws(() => validateTarEntries([]), /vazio/);
  assert.throws(() => validateTarEntries(['/etc/passwd']), /absoluto/);
  assert.throws(() => validateTarEntries(['../escape']), /traversal/);
  assert.throws(() => validateTarEntries(['stockfish/../../escape']), /traversal/);
  assert.equal(
    validateTarEntries(['stockfish/', 'stockfish/stockfish-ubuntu-x86-64-avx2']),
    true
  );
});
