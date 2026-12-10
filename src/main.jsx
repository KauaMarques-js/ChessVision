import React, { useState, useEffect, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import {
  LayoutDashboard,
  Download,
  Stethoscope,
  Puzzle,
  FolderOpen,
  ArrowUpRight,
  Play,
  RefreshCw,
  Terminal,
  Check,
  ChevronRight,
  ShieldCheck,
  HardDrive,
  Copy,
  FileDown,
  LoaderCircle,
  AlertCircle,
} from 'lucide-react';
import './style.css';

const api = window.chessvision;
const initial = {
  busy: false,
  online: false,
  python: false,
  engine: false,
  extension: false,
  root: '~/.local/share/ChessVisionLab',
  platform: 'preview',
};
const steps = [
  'Arquivos do programa',
  'Python e Tkinter',
  'Ambiente isolado',
  'Stockfish 19',
  'Testes de integração',
  'Extensão do navegador',
  'Finalização',
];

function formatPlatformBadge(platform) {
  if (platform === 'linux') return 'LINUX x64';
  if (platform === 'darwin') return 'MACOS';
  return 'WINDOWS x64';
}

function App() {
  const [s, setS] = useState(initial);
  const [tab, setTab] = useState('overview');
  const [logs, setLogs] = useState([]);
  const [stage, setStage] = useState(0);
  const [op, setOp] = useState(null);
  const [notice, setNotice] = useState('');
  const [repair, setRepair] = useState(false);
  const end = useRef(null);

  useEffect(() => {
    if (!api) return;
    let live = true;
    const refresh = () =>
      api
        .status()
        .then((v) => {
          if (live) setS(v);
        })
        .catch((e) => {
          if (live) setNotice(e.message);
        });

    refresh();
    const timer = setInterval(refresh, 4000);
    const off = api.onEvent((e) => {
      if (e.type === 'log' || e.type === 'failure') {
        setLogs((v) => [...v.slice(-599), e.text]);
      }
      if (e.type === 'stage' && ['install', 'repair'].includes(e.action)) {
        setStage(e.number);
      }
      if (e.type === 'start') {
        setStage(0);
        setOp({ action: e.action, state: 'running' });
        setS((v) => ({ ...v, busy: true }));
      }
      if (e.type === 'done' || e.type === 'failure') {
        setOp({ action: e.action, state: e.type === 'done' ? 'success' : 'error' });
        refresh();
      }
    });

    return () => {
      live = false;
      off();
      clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    end.current?.scrollIntoView({ block: 'nearest' });
  }, [logs]);

  const call = async (fn) => {
    setNotice('');
    try {
      if (!api) throw new Error('Prévia visual. Use o aplicativo desktop para executar esta ação.');
      await fn();
    } catch (e) {
      setNotice(e.message);
    }
  };

  const run = (action) =>
    call(async () => {
      setLogs([]);
      setNotice('');
      setS((v) => ({ ...v, busy: true }));
      try {
        setS(await api.run(action));
      } finally {
        setS((v) => ({ ...v, busy: false }));
      }
    });

  const ready = s.python && s.engine;
  const count = [s.python, s.engine, s.extension].filter(Boolean).length;
  const nav = [
    ['overview', LayoutDashboard, 'Visão geral'],
    ['downloads', Download, 'Downloads'],
    ['diagnostics', Stethoscope, 'Diagnóstico'],
    ['extension', Puzzle, 'Extensão'],
  ];
  const installedSuccess = op?.state === 'success' && ['install', 'repair'].includes(op?.action);

  const componentCards = () => (
    <div className="components">
      {[
        {
          icon: '♞',
          name: 'Stockfish 19',
          tag: 'ENGINE · UCI / NNUE',
          description:
            'Motor oficial de análise. Versão compatível para ' +
            (s.platform === 'linux' ? 'Linux x64.' : 'Windows x64.'),
          ok: s.engine,
          foot: 'Download de aproximadamente 81 MB',
        },
        {
          icon: 'Py',
          name: 'Python + Tkinter',
          tag: 'RUNTIME · AMBIENTE ISOLADO',
          description: 'Reutiliza um Python compatível ou prepara um runtime dedicado.',
          ok: s.python,
          foot: 'Inclui dependências do ChessVision Lab',
        },
        {
          icon: '⌘',
          name: 'Extensão do navegador',
          tag: 'INTEGRAÇÃO · CHROME / EDGE',
          description: 'Conecta o tabuleiro do navegador ao analisador local.',
          ok: s.extension,
          foot: 'Ativação manual no navegador',
        },
      ].map((c) => (
        <article className="component" key={c.name}>
          <div className="component-top">
            <div className="component-icon">{c.icon}</div>
            <span className={'pill ' + (c.ok ? 'green' : '')}>
              {c.ok ? 'Encontrado' : 'Pendente'}
            </span>
          </div>
          <small>{c.tag}</small>
          <h3>{c.name}</h3>
          <p>{c.description}</p>
          <footer>
            <span className={'dot ' + (c.ok ? 'green-dot' : '')} />
            {c.foot}
          </footer>
        </article>
      ))}
    </div>
  );

  return (
    <div className="app">
      <aside>
        <div className="brand">
          <div className="brand-icon">♞</div>
          <div>
            ChessVision<span>MANAGER</span>
          </div>
        </div>
        <div className="workspace">
          <span className="dot green-dot" /> CENTRAL LOCAL <span className="version">v1.0</span>
        </div>
        <nav>
          {nav.map(([id, Icon, label]) => (
            <button
              key={id}
              className={tab === id ? 'active' : ''}
              onClick={() => setTab(id)}
            >
              <Icon size={18} />
              {label}
              {tab === id && <ChevronRight size={15} />}
            </button>
          ))}
        </nav>
        <div className="aside-bottom">
          <div className="local-note">
            <ShieldCheck size={19} />
            <div>
              Seu ambiente. Seu controle.
              <p>Análise executada localmente.</p>
            </div>
          </div>
          <button className="folder-link" onClick={() => call(() => api.folder('installation'))}>
            <FolderOpen size={17} /> Pasta do programa
            <ArrowUpRight size={15} />
          </button>
          <div className="aside-footer">
            CHESSVISION LAB <span>2.1</span>
          </div>
        </div>
      </aside>

      <main>
        <header>
          <div className="breadcrumb">
            Workspace <ChevronRight size={13} />
            <b>{nav.find((n) => n[0] === tab)[2]}</b>
          </div>
          <div className="header-status">
            <span className={'dot ' + (s.online ? 'green-dot' : '')} />
            {s.online ? 'Analisador em execução' : 'Analisador desconectado'}
            <span className="os">{formatPlatformBadge(s.platform)}</span>
          </div>
        </header>

        <div className="content">
          <div className="heading">
            <div>
              <div className="eyebrow">CHESSVISION LAB / ADMINISTRAÇÃO</div>
              <h1>
                {tab === 'overview'
                  ? 'Tudo pronto para o próximo lance.'
                  : tab === 'downloads'
                    ? 'Um lugar para cada componente.'
                    : tab === 'diagnostics'
                      ? 'Um ambiente em boa forma.'
                      : 'Do navegador ao tabuleiro.'}
              </h1>
              <p>
                {tab === 'overview'
                  ? 'Instale, acompanhe e gerencie seu ambiente de análise.'
                  : tab === 'downloads'
                    ? 'Os downloads e a configuração são executados pelo instalador do ChessVision.'
                    : tab === 'diagnostics'
                      ? 'Verifique Python, Tkinter, dependências e a comunicação UCI da engine.'
                      : 'Conecte o leitor de posições do Chrome ou Edge ao ChessVision Lab.'}
              </p>
            </div>
          </div>

          {!api && (
            <div className="notice">
              Prévia visual • As ações de instalação funcionam no aplicativo desktop.
            </div>
          )}
          {notice && (
            <div className="notice error" role="alert">
              <AlertCircle size={17} />
              {notice}
              <button onClick={() => setNotice('')}>Fechar</button>
            </div>
          )}

          {tab === 'overview' && (
            <>
              <section className="hero">
                <div className="hero-text">
                  <div className="hero-kicker">
                    <span className="dot green-dot" /> SUA CENTRAL DE ANÁLISE
                  </div>
                  <h2>
                    A força da engine.
                    <br />
                    <span>O controle em suas mãos.</span>
                  </h2>
                  <p>
                    Stockfish 19, ambiente Python e integração com o navegador. Tudo organizado em
                    um só lugar.
                  </p>
                  <div className="hero-actions">
                    <button
                      className="primary"
                      disabled={s.busy}
                      onClick={() => run(ready ? 'launch' : 'install')}
                    >
                      {s.busy ? (
                        <LoaderCircle className="spin" size={17} />
                      ) : ready ? (
                        <Play size={17} />
                      ) : (
                        <Download size={17} />
                      )}
                      {s.busy
                        ? 'Operação em andamento'
                        : ready
                          ? 'Abrir ChessVision'
                          : 'Instalar componentes'}
                    </button>
                    <button className="text-button" onClick={() => setTab('downloads')}>
                      Ver componentes <ArrowUpRight size={16} />
                    </button>
                  </div>
                  <div className="hero-foot">
                    <ShieldCheck size={14} /> Fontes oficiais <span>·</span> Instalação por usuário
                  </div>
                </div>
                <div className="board-art" aria-hidden="true">
                  <div className="board">
                    {Array.from({ length: 64 }, (_, i) => (
                      <div key={i} className={(Math.floor(i / 8) + (i % 8)) % 2 ? 'dark' : 'light'}>
                        {i === 20 ? '♚' : i === 43 ? '♞' : i === 49 ? '♙' : ''}
                      </div>
                    ))}
                  </div>
                  <div className="engine-label">
                    <span className="dot green-dot" /> STOCKFISH 19 <span>UCI + NNUE</span>
                  </div>
                </div>
              </section>

              <div className="section-title">
                <h2>
                  Seu ambiente <span>{count}/3 encontrados</span>
                </h2>
                <button onClick={() => call(async () => setS(await api.status()))}>
                  <RefreshCw size={14} /> Atualizar
                </button>
              </div>
              {componentCards()}
              <div className="quick-grid">
                <button onClick={() => setTab('diagnostics')}>
                  <Stethoscope size={22} />
                  <div>
                    <b>Diagnóstico do ambiente</b>
                    <span>Confira se todos os componentes respondem.</span>
                  </div>
                  <ChevronRight size={17} />
                </button>
                <button onClick={() => setTab('extension')}>
                  <Puzzle size={22} />
                  <div>
                    <b>Conectar o navegador</b>
                    <span>Configure a extensão em poucos passos.</span>
                  </div>
                  <ChevronRight size={17} />
                </button>
              </div>
            </>
          )}

          {tab === 'downloads' && (
            <>
              <section className="download-banner">
                <div>
                  <div className="eyebrow">INSTALAÇÃO INTEGRADA</div>
                  <h2>Prepare o ChessVision Lab</h2>
                  <p>Aproveita componentes compatíveis e baixa o que estiver faltando.</p>
                </div>
                <button className="primary" disabled={s.busy} onClick={() => run('install')}>
                  <Download size={17} />
                  {s.busy ? 'Instalando…' : 'Instalar / verificar'}
                </button>
              </section>
              {componentCards()}
              <section className="panel">
                <div className="section-title">
                  <h2>Etapas da instalação</h2>
                  <span className="muted">
                    {installedSuccess ? 'Concluído' : s.busy ? 'Em andamento' : 'Aguardando operação'}
                  </span>
                </div>
                <div className="steps">
                  {steps.map((text, i) => (
                    <div key={text} className={stage === i + 1 && s.busy ? 'current' : ''}>
                      <span>{installedSuccess || stage > i + 1 ? <Check size={14} /> : i + 1}</span>
                      {text}
                      {stage === i + 1 && s.busy && <LoaderCircle size={14} className="spin" />}
                    </div>
                  ))}
                </div>
                <p className="muted">
                  O registro abaixo informa os downloads e comandos executados. A extensão precisa
                  ser ativada manualmente.
                </p>
              </section>
              <section className="repair-row">
                <div>
                  <b>Algo não está funcionando?</b>
                  <p>O reparo reinstala dependências e baixa a engine novamente.</p>
                </div>
                <button className="secondary" disabled={s.busy} onClick={() => setRepair(true)}>
                  <RefreshCw size={15} /> Reparar ambiente
                </button>
              </section>
            </>
          )}

          {tab === 'diagnostics' && (
            <>
              <section className="download-banner">
                <div>
                  <div className="eyebrow">VERIFICAÇÃO REAL</div>
                  <h2>Cheque os componentes instalados</h2>
                  <p>Testa a janela Tkinter, bibliotecas Python e respostas da engine.</p>
                </div>
                <button
                  className="primary"
                  disabled={s.busy || !s.python}
                  onClick={() => run('diagnose')}
                >
                  <Stethoscope size={18} /> Executar diagnóstico
                </button>
              </section>
              {componentCards()}
              <section className="panel diagnostic">
                <ShieldCheck size={29} />
                <div>
                  <h3>
                    {op?.action === 'diagnose' && op.state === 'success'
                      ? 'Diagnóstico concluído com sucesso'
                      : 'Componentes encontrados ainda precisam ser testados'}
                  </h3>
                  <p>
                    O indicador “Encontrado” confirma a presença dos arquivos. Execute o diagnóstico
                    para verificar o funcionamento.
                  </p>
                  <button className="secondary" onClick={() => call(() => api.folder('logs'))}>
                    <FolderOpen size={15} /> Abrir pasta dos registros
                  </button>
                </div>
              </section>
            </>
          )}

          {tab === 'extension' && (
            <section className="panel extension">
              <div className="extension-title">
                <Puzzle size={30} />
                <div>
                  <h2>Conecte seu navegador</h2>
                  <p>A extensão lê o tabuleiro; nunca executa lances.</p>
                </div>
              </div>
              <ol>
                <li>
                  <b>Instale os componentes</b>
                  <p>O instalador extrai a extensão junto com os arquivos do ChessVision Lab.</p>
                </li>
                <li>
                  <b>Abra a página de extensões</b>
                  <p>
                    Digite <code>chrome://extensions</code> ou <code>edge://extensions</code> na
                    barra do navegador.
                  </p>
                </li>
                <li>
                  <b>Ative o Modo do desenvolvedor</b>
                  <p>Clique em “Carregar sem compactação” e selecione a pasta da extensão.</p>
                </li>
                <li>
                  <b>Abra o ChessVision Lab</b>
                  <p>
                    Com o analisador aberto, use uma página compatível para enviar a posição.
                  </p>
                </li>
              </ol>
              <div className="extension-actions">
                <button
                  className="primary"
                  disabled={!s.extension}
                  onClick={() => call(() => api.folder('extension'))}
                >
                  <FolderOpen size={16} /> Abrir pasta da extensão
                </button>
                <button
                  className="secondary"
                  onClick={() =>
                    call(async () => {
                      await api.copyExtension();
                      setNotice('Caminho da extensão copiado.');
                    })
                  }
                >
                  <Copy size={16} /> Copiar caminho
                </button>
              </div>
            </section>
          )}

          {(logs.length > 0 || tab === 'diagnostics' || tab === 'downloads') && (
            <section className="log-panel">
              <div className="log-header">
                <span>
                  <Terminal size={15} /> Registro da operação{' '}
                  {s.busy && <span className="live">AO VIVO</span>}
                </span>
                <button disabled={!logs.length} onClick={() => call(() => api.exportLog())}>
                  <FileDown size={14} /> Exportar
                </button>
              </div>
              <div className="logs" role="log" aria-label="Registro da operação">
                {logs.length ? (
                  logs.map((l, i) => <div key={i}>{l || ' '}</div>)
                ) : (
                  <div className="muted">
                    Aguardando uma operação. Os resultados serão exibidos aqui.
                  </div>
                )}
                <div ref={end} />
              </div>
              {op?.state === 'error' && (
                <div className="log-result error">
                  A operação falhou. Confira as mensagens acima e tente novamente.
                </div>
              )}
              {op?.state === 'success' && (
                <div className="log-result">
                  <Check size={14} /> Operação concluída.
                </div>
              )}
            </section>
          )}

          <div className="bottom-line">
            <span>
              <HardDrive size={13} />
              {s.root}
            </span>
            <span>
              CHESSVISION LAB 2.1 <span className="tiny-square" /> MANAGER 1.0
            </span>
          </div>
        </div>
      </main>

      {repair && (
        <div className="modal-backdrop">
          <div className="modal" role="dialog" aria-modal="true" aria-labelledby="repair-title">
            <RefreshCw size={25} />
            <h2 id="repair-title">Reparar o ambiente?</h2>
            <p>
              Esta ação reinstala as dependências Python e baixa novamente o Stockfish 19. A
              configuração do analisador é preservada.
            </p>
            <div>
              <button className="secondary" onClick={() => setRepair(false)}>
                Voltar
              </button>
              <button
                className="primary"
                onClick={() => {
                  setRepair(false);
                  run('repair');
                }}
              >
                Reparar agora
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

createRoot(document.getElementById('root')).render(<App />);
