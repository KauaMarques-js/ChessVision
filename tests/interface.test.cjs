const test=require('node:test');const assert=require('node:assert/strict');const fs=require('node:fs');const path=require('node:path');const{JSDOM}=require('jsdom');
const tick=()=>new Promise(r=>setTimeout(r,100));
test('fluxos React com ponte simulada: instalação, erro, reparo e extensão',async()=>{
const dom=new JSDOM('<!doctype html><div id="root"></div>',{url:'http://localhost',runScripts:'outside-only'});const w=dom.window;w.HTMLElement.prototype.scrollIntoView=function(){};let listener=()=>{},calls=[],mode='success';let s={busy:false,online:false,python:false,engine:false,extension:false,root:'C:\\ChessVisionLab',platform:'win32'};
w.chessvision={status:async()=>({...s}),onEvent:fn=>(listener=fn,()=>{}),run:async action=>{calls.push(action);listener({type:'start',action});listener({type:'stage',action,number:4});listener({type:'log',text:'Download real informado pelo backend'});if(mode==='success'){s={...s,python:true,engine:true,extension:true};listener({type:'done',action})}else listener({type:'failure',action,text:'Falha de rede'});return s;},folder:async kind=>calls.push(kind),copyExtension:async()=>calls.push('copy'),exportLog:async()=>true};
try {
const asset=fs.readdirSync(path.join(__dirname,'../dist/assets')).find(f=>f.endsWith('.js'));w.eval(fs.readFileSync(path.join(__dirname,'../dist/assets',asset),'utf8'));await tick();
const click=async text=>{const button=[...w.document.querySelectorAll('button')].find(x=>x.textContent.trim()===text);assert.ok(button,'botão: '+text);assert.equal(button.disabled,false);button.click();await tick();};
assert.match(w.document.body.textContent,/Tudo pronto para o próximo lance/);await click('Instalar componentes');assert.deepEqual(calls,['install']);assert.match(w.document.body.textContent,/Operação concluída/);assert.match(w.document.body.textContent,/3\/3 encontrados/);await click('Abrir ChessVision');assert.equal(calls.at(-1),'launch');await click('Downloads');await click('Reparar ambiente');assert.ok(w.document.querySelector('[role="dialog"]'));await click('Voltar');assert.equal(w.document.querySelector('[role="dialog"]'),null);await click('Reparar ambiente');await click('Reparar agora');assert.equal(calls.at(-1),'repair');await click('Diagnóstico');mode='failure';await click('Executar diagnóstico');assert.match(w.document.body.textContent,/Falha de rede/);assert.match(w.document.body.textContent,/A operação falhou/);await click('Extensão');await click('Abrir pasta da extensão');assert.equal(calls.at(-1),'extension');await click('Copiar caminho');assert.equal(calls.at(-1),'copy');assert.match(w.document.body.textContent,/Caminho da extensão copiado/);}finally{dom.window.close();}
});

test('exibe badge LINUX x64 quando platform === linux', async () => {
  const dom = new JSDOM('<!doctype html><div id="root"></div>', {
    url: 'http://localhost',
    runScripts: 'outside-only',
  });
  const w = dom.window;
  w.HTMLElement.prototype.scrollIntoView = function () {};
  w.chessvision = {
    status: async () => ({
      busy: false,
      online: false,
      python: true,
      engine: true,
      extension: true,
      root: '/home/user/.local/share/ChessVisionLab',
      platform: 'linux',
    }),
    onEvent: () => () => {},
    run: async () => ({}),
    folder: async () => {},
    copyExtension: async () => {},
    exportLog: async () => true,
  };
  try {
    const asset = fs.readdirSync(path.join(__dirname, '../dist/assets')).find((f) => f.endsWith('.js'));
    w.eval(fs.readFileSync(path.join(__dirname, '../dist/assets', asset), 'utf8'));
    await tick();
    assert.match(w.document.body.textContent, /LINUX x64/);
    assert.match(w.document.body.textContent, /Linux x64/);
  } finally {
    dom.window.close();
  }
});
