// Testes da Gestão Acadêmica: identidade individual, permissões, exclusão total com todas as camadas,
// cópia de segurança cifrada e restauração. Rodar com: node --test tests/http/gestao.test.mjs
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { AMBIENTE, mensagens } from "./ambiente.mjs";
import { limparLojas, conteudoBruto, getStore } from "./fake-blobs.mjs";

const { default: dados } = await import("../../netlify/functions/dados.mjs");
const { default: backup } = await import("../../netlify/functions/backup.mjs");
const { default: exclusao } = await import("../../netlify/functions/gestao-exclusao.mjs");
const { default: leads } = await import("../../netlify/functions/leads.mjs");
const { default: whatsapp } = await import("../../netlify/functions/whatsapp.mjs");
const { empacotar, desempacotar, restaurar, chaveDe, FORMATO, PREFIXO_CIFRADO } = await import("../../netlify/lib/backup-lib.mjs");

const CHAVE_HEX = "a".repeat(64);
const DONO = "dono@walkerconsultoria.test";
const ADMIN = "admin@walkerconsultoria.test";
const SECRETARIA = "secretaria@walkerconsultoria.test";
const ORIGEM = "https://walkerconsultoria.com.br";

const contexto = (email, roles) => (email ? { clientContext: { user: { email, app_metadata: { roles } } } } : {});
const ctxDono = () => contexto(DONO, ["proprietario"]);
const ctxAdmin = () => contexto(ADMIN, ["admin"]);
const ctxSecretaria = () => contexto(SECRETARIA, ["secretaria"]);

function req(caminho, { metodo = "GET", corpo, cabecalhos = {}, cookie } = {}) {
  const h = new Headers(cabecalhos);
  if (corpo !== undefined) h.set("content-type", "application/json");
  if (cookie) h.set("cookie", cookie);
  h.set("origin", ORIGEM);
  return new Request(`https://walkerconsultoria.com.br${caminho}`, {
    method: metodo, headers: h, body: corpo === undefined ? undefined : JSON.stringify(corpo),
  });
}

const operar = (ctx, corpo) => dados(req("/api/dados", { metodo: "POST", corpo }), ctx);
const sistema = () => getStore({ name: "sistema" });
const chaves = (loja, prefixo) => [...loja._mapa.keys()].filter((k) => k.startsWith(prefixo));
const codigoDoEmail = () => {
  const m = mensagens[mensagens.length - 1];
  return m.texto.match(/é (\d{6})\./)[1];
};

beforeEach(() => {
  limparLojas();
  mensagens.length = 0;
  process.env.BREVO_API_KEY = AMBIENTE.BREVO_API_KEY;
  process.env.BACKUP_ATIVO = "sim";
  process.env.PORTAL_SEGREDO = AMBIENTE.PORTAL_SEGREDO;
  process.env.PORTAL_REMETENTE = AMBIENTE.PORTAL_REMETENTE;
  process.env.BACKUP_CHAVE = CHAVE_HEX;
  delete process.env.GESTAO_EXCLUSAO_TOTAL;
  delete process.env.LEADS_TOKEN;
});

async function cursoDeTeste(ctx = ctxAdmin()) {
  const r = await operar(ctx, { op: "set", col: "cursos", id: "curso1", data: {
    nome: "Curso de Teste", nivel: "Curso livre", disciplinas: [{ id: "d1", nome: "Disciplina 1", ch: 10 }],
  } });
  assert.equal(r.status, 200);
}
async function alunoDeTeste(ctx = ctxAdmin()) {
  await cursoDeTeste(ctx);
  const r = await operar(ctx, { op: "set", col: "alunos", id: "aluno1", data: {
    nome: "Ana Teste Pessoal", matricula: "RA1001", cursoId: "curso1", periodo: 1, status: "Ativo",
  } });
  assert.equal(r.status, 200);
}

// ---------- identidade ----------

test("sem conta individual, nenhuma operação da gestão é aceita", async () => {
  assert.equal((await dados(req("/api/dados"), {})).status, 401);
  assert.equal((await operar({}, { op: "set", col: "cursos", id: "x1", data: {} })).status, 401);
});

test("senha temporária antiga não concede acesso: cookie sozinho não basta", async () => {
  const r = await dados(req("/api/dados", { cookie: "acesso_tmp=99999999999999.abc" }), {});
  assert.equal(r.status, 401);
});

test("conta sem papel reconhecido não acessa a gestão", async () => {
  const r = await dados(req("/api/dados"), contexto("visitante@exemplo.com", ["cliente"]));
  assert.equal(r.status, 403);
});

// ---------- permissões por operação ----------

test("secretaria cria e lê, mas não exclui nem altera configuração", async () => {
  await cursoDeTeste(ctxAdmin());
  const leitura = await dados(req("/api/dados?col=cursos"), ctxSecretaria());
  assert.equal(leitura.status, 200);
  assert.equal((await operar(ctxSecretaria(), { op: "set", col: "alunos", id: "aluno2", data: { nome: "Bia Teste", matricula: "RA2", cursoId: "curso1", periodo: 1 } })).status, 200);
  assert.equal((await operar(ctxSecretaria(), { op: "delete", col: "alunos", id: "aluno2" })).status, 403, "exclusão exige admin");
  assert.equal((await operar(ctxSecretaria(), { op: "set", col: "config", data: { maxProgressao: 5 } })).status, 403, "configuração exige admin");
});

test("secretaria não lê cópias de segurança; admin lê", async () => {
  const sec = await dados(req("/api/dados?acao=backup"), ctxSecretaria());
  assert.equal(sec.status, 403);
  const adm = await dados(req("/api/dados?acao=backup"), ctxAdmin());
  assert.equal(adm.status, 404, "sem cópia ainda: admin tem permissão, a resposta é 'nenhum backup'");
});

test("cada gravação registra quem fez, o perfil, a operação e o registro", async () => {
  await alunoDeTeste(ctxAdmin());
  const logs = chaves(sistema(), "log/").map((k) => JSON.parse(conteudoBruto("sistema", k)));
  const registro = logs.find((l) => l.col === "alunos");
  assert.equal(registro.quem, ADMIN);
  assert.equal(registro.perfis, "admin");
  assert.equal(registro.op, "set");
  assert.equal(registro.id, "aluno1");
});

test("admin exclui aluno e a matrícula de quem excluiu fica identificada no log", async () => {
  await alunoDeTeste(ctxAdmin());
  const r = await operar(ctxAdmin(), { op: "delete", col: "alunos", id: "aluno1" });
  assert.equal(r.status, 200);
  const logs = chaves(sistema(), "log/").map((k) => JSON.parse(conteudoBruto("sistema", k)));
  assert.ok(logs.some((l) => l.op === "delete" && l.quem === ADMIN));
});

// ---------- exclusão total ----------

test("exclusão total: admin não pode solicitar autorização", async () => {
  process.env.GESTAO_EXCLUSAO_TOTAL = "habilitada";
  const r = await exclusao(req("/api/gestao/exclusao-total", { metodo: "POST", corpo: { acao: "solicitar" } }), ctxAdmin());
  assert.equal(r.status, 403);
  assert.equal(mensagens.length, 0, "nenhum código enviado");
});

test("exclusão total desabilitada por padrão: nem o proprietário consegue solicitar", async () => {
  const r = await exclusao(req("/api/gestao/exclusao-total", { metodo: "POST", corpo: { acao: "solicitar" } }), ctxDono());
  assert.equal(r.status, 403);
  assert.equal(mensagens.length, 0);
});

test("exclusão total: o código vai só para o e-mail do proprietário", async () => {
  process.env.GESTAO_EXCLUSAO_TOTAL = "habilitada";
  const r = await exclusao(req("/api/gestao/exclusao-total", { metodo: "POST", corpo: { acao: "solicitar" } }), ctxDono());
  assert.equal(r.status, 200);
  assert.equal(mensagens.length, 1);
  assert.equal(mensagens[0].para, DONO);
  assert.match(mensagens[0].assunto, /exclusão total/i);
});

test("exclusão total sem a confirmação digitada: recusada e o código continua válido", async () => {
  process.env.GESTAO_EXCLUSAO_TOTAL = "habilitada";
  await alunoDeTeste(ctxAdmin());
  await exclusao(req("/api/gestao/exclusao-total", { metodo: "POST", corpo: { acao: "solicitar" } }), ctxDono());
  const codigo = codigoDoEmail();
  const r = await exclusao(req("/api/gestao/exclusao-total", { metodo: "POST", corpo: { acao: "executar", confirmacao: "sim", codigo } }), ctxDono());
  assert.equal(r.status, 400);
  assert.equal(chaves(sistema(), "alunos/").length, 1, "nada apagado");
});

test("exclusão total com código errado: 403 e nada apagado", async () => {
  process.env.GESTAO_EXCLUSAO_TOTAL = "habilitada";
  await alunoDeTeste(ctxAdmin());
  await exclusao(req("/api/gestao/exclusao-total", { metodo: "POST", corpo: { acao: "solicitar" } }), ctxDono());
  const certo = codigoDoEmail();
  const errado = certo === "000000" ? "111111" : "000000";
  const r = await exclusao(req("/api/gestao/exclusao-total", { metodo: "POST", corpo: { acao: "executar", confirmacao: "APAGAR TUDO", codigo: errado } }), ctxDono());
  assert.equal(r.status, 403);
  assert.equal(chaves(sistema(), "alunos/").length, 1);
});

test("exclusão total sem cópia de segurança (BACKUP_CHAVE ausente): aborta e nada é apagado", async () => {
  process.env.GESTAO_EXCLUSAO_TOTAL = "habilitada";
  await alunoDeTeste(ctxAdmin());
  await exclusao(req("/api/gestao/exclusao-total", { metodo: "POST", corpo: { acao: "solicitar" } }), ctxDono());
  const codigo = codigoDoEmail();
  delete process.env.BACKUP_CHAVE;
  const r = await exclusao(req("/api/gestao/exclusao-total", { metodo: "POST", corpo: { acao: "executar", confirmacao: "APAGAR TUDO", codigo } }), ctxDono());
  assert.equal(r.status, 500);
  assert.match((await r.json()).erro, /Nada foi apagado/);
  assert.equal(chaves(sistema(), "alunos/").length, 1, "dados preservados");
  assert.equal(chaves(sistema(), "cursos/").length, 1);
});

test("exclusão total completa: cópia cifrada antes, dados apagados, log preservado e código de uso único", async () => {
  process.env.GESTAO_EXCLUSAO_TOTAL = "habilitada";
  await alunoDeTeste(ctxAdmin());
  await operar(ctxAdmin(), { op: "set", col: "matriculas", id: "mat1", data: { alunoId: "aluno1", disciplinaId: "d1", periodoLetivo: "2026.1", situacao: "Cursando" } });
  const logsAntes = chaves(sistema(), "log/").length;
  await exclusao(req("/api/gestao/exclusao-total", { metodo: "POST", corpo: { acao: "solicitar" } }), ctxDono());
  const codigo = codigoDoEmail();
  const r = await exclusao(req("/api/gestao/exclusao-total", { metodo: "POST", corpo: { acao: "executar", confirmacao: "APAGAR TUDO", codigo } }), ctxDono());
  assert.equal(r.status, 200);
  const corpo = await r.json();
  assert.equal(corpo.apagados.alunos, 1);
  assert.equal(corpo.apagados.cursos, 1);
  assert.equal(corpo.apagados.matriculas, 1);
  assert.equal(chaves(sistema(), "alunos/").length, 0);
  assert.equal(chaves(sistema(), "cursos/").length, 0);
  assert.equal(chaves(sistema(), "matriculas/").length, 0);
  assert.ok(chaves(sistema(), "log/").length > logsAntes, "a trilha de auditoria continua e recebe a exclusão");
  const copia = conteudoBruto("backups", corpo.copia).toString();
  assert.equal(copia.includes("Ana Teste Pessoal"), false, "cópia cifrada, sem texto claro");
  const again = await exclusao(req("/api/gestao/exclusao-total", { metodo: "POST", corpo: { acao: "executar", confirmacao: "APAGAR TUDO", codigo } }), ctxDono());
  assert.equal(again.status, 403, "o código não serve duas vezes");
});

test("exclusão total não pode ser executada por admin, mesmo com código", async () => {
  process.env.GESTAO_EXCLUSAO_TOTAL = "habilitada";
  await alunoDeTeste(ctxAdmin());
  await exclusao(req("/api/gestao/exclusao-total", { metodo: "POST", corpo: { acao: "solicitar" } }), ctxDono());
  const codigo = codigoDoEmail();
  const r = await exclusao(req("/api/gestao/exclusao-total", { metodo: "POST", corpo: { acao: "executar", confirmacao: "APAGAR TUDO", codigo } }), ctxAdmin());
  assert.equal(r.status, 403);
  assert.equal(chaves(sistema(), "alunos/").length, 1);
});

test("a API comum de dados não apaga tudo: não há operação de exclusão em massa", async () => {
  const r = await operar(ctxDono(), { op: "apagar_tudo", col: "todos" });
  assert.equal(r.status, 400);
});

// ---------- cópia de segurança ----------

test("backup sem BACKUP_CHAVE: nenhuma cópia é gravada (falha fechada)", async () => {
  await alunoDeTeste(ctxAdmin());
  delete process.env.BACKUP_CHAVE;
  await backup();
  assert.equal(chaves(getStore({ name: "backups" }), "").length, 0);
});

test("backup com chave: cópia cifrada, abre só com a chave certa e detecta adulteração", async () => {
  await alunoDeTeste(ctxAdmin());
  await backup();
  const b = getStore({ name: "backups" });
  const [chave] = chaves(b, "");
  const bruto = conteudoBruto("backups", chave).toString();
  assert.equal(bruto.includes("Ana Teste Pessoal"), false);
  assert.equal(bruto.includes("RA1001"), false);
  const pacote = JSON.parse(bruto);
  assert.equal(pacote.formato, FORMATO);
  const estado = desempacotar(pacote, chaveDe(CHAVE_HEX));
  assert.equal(Object.keys(estado.alunos).length, 1);
  assert.throws(() => desempacotar(pacote, chaveDe("b".repeat(64))), "chave errada");
  // Adulteração real: inverte um byte do conteúdo cifrado. (A versão anterior trocava o 1º caractere
  // por "x"; quando ele já era "x", 1 vez em 64, nada mudava e o teste falhava de forma intermitente.)
  const bytes = Buffer.from(pacote.dados, "base64");
  bytes[0] ^= 0xff;
  const adulterado = { ...pacote, dados: bytes.toString("base64") };
  assert.notEqual(adulterado.dados, pacote.dados);
  assert.throws(() => desempacotar(adulterado, chaveDe(CHAVE_HEX)), "conteúdo adulterado");
});

test("retenção: mantém as 30 cópias cifradas mais recentes e não apaga cópias antigas sem cifra", async () => {
  const b = getStore({ name: "backups" });
  const estado = { cursos: {}, alunos: {}, matriculas: {}, log: {}, config: null };
  await b.setJSON("1999-12-31", { cursos: [], alunos: [], matriculas: [], config: null, gerado_em: "antigo" });
  for (let d = 1; d <= 31; d++) {
    const dia = `2000-01-${String(d).padStart(2, "0")}`;
    await b.setJSON(PREFIXO_CIFRADO + dia, empacotar(estado, chaveDe(CHAVE_HEX)));
  }
  await alunoDeTeste(ctxAdmin());
  await backup();
  const restantes = chaves(b, "").sort();
  assert.ok(restantes.includes("1999-12-31"), "cópia sem cifra preservada para verificação manual");
  assert.equal(restantes.includes(PREFIXO_CIFRADO + "2000-01-01"), false, "cópia cifrada antiga removida além das 30");
  assert.equal(chaves(b, PREFIXO_CIFRADO).length, 30);
});

test("restauração: grava em loja de teste, recusa a loja de produção e confere a integridade", async () => {
  await alunoDeTeste(ctxAdmin());
  await backup();
  const [chave] = chaves(getStore({ name: "backups" }), "");
  const estado = desempacotar(JSON.parse(conteudoBruto("backups", chave).toString()), chaveDe(CHAVE_HEX));
  const destino = getStore({ name: "sistema-teste" });
  await assert.rejects(() => restaurar(estado, sistema(), { nomeDestino: "sistema" }), /produção/);
  const contagem = await restaurar(estado, destino, { nomeDestino: "sistema-teste" });
  assert.equal(contagem.alunos, 1);
  assert.equal(chaves(destino, "alunos/").length, 1);
  const recuperado = JSON.parse(conteudoBruto("sistema-teste", "alunos/aluno1").toString());
  assert.equal(recuperado.nome, "Ana Teste Pessoal");
});

test("cópia antiga sem cifra continua legível para restauração", () => {
  const antiga = { gerado_em: "2026-11-01", cursos: [{ id: "c1", nome: "Antigo", nivel: "Curso livre" }], alunos: [], matriculas: [] };
  const estado = desempacotar(antiga, null);
  assert.equal(estado.legado, true);
  assert.equal(estado.cursos["cursos/c1"].nome, "Antigo");
});

test("GET de cópia: admin lê o conteúdo; secretaria não", async () => {
  await alunoDeTeste(ctxAdmin());
  await backup();
  const admin = await dados(req("/api/dados?acao=backup"), ctxAdmin());
  assert.equal(admin.status, 200);
  const corpo = await admin.json();
  assert.equal(Object.keys(corpo.backup.alunos).length, 1);
  assert.equal((await dados(req("/api/dados?acao=backup"), ctxSecretaria())).status, 403);
});

// ---------- leads e WhatsApp ----------

test("funil de leads: token compartilhado não dá mais acesso", async () => {
  process.env.LEADS_TOKEN = "token-antigo-do-funil";
  const r = await leads(req("/api/leads", { cabecalhos: { authorization: "Bearer token-antigo-do-funil" } }), {});
  assert.equal(r.status, 401);
});

test("funil de leads: secretaria lê; sem conta, 401", async () => {
  assert.equal((await leads(req("/api/leads"), ctxSecretaria())).status, 200);
  assert.equal((await leads(req("/api/leads"), {})).status, 401);
});

test("WhatsApp: sem token compartilhado; só admin ou proprietário", async () => {
  process.env.LEADS_TOKEN = "token-antigo";
  const semConta = await whatsapp(req("/api/whatsapp", { cabecalhos: { authorization: "Bearer token-antigo" } }), {});
  assert.equal(semConta.status, 401);
  const secretaria = await whatsapp(req("/api/whatsapp"), ctxSecretaria());
  assert.equal(secretaria.status, 401);
  const admin = await whatsapp(req("/api/whatsapp"), ctxAdmin());
  assert.equal(admin.status, 200);
});

// ---------- páginas e site ----------

test("interface: senha temporária e botão de apagar tudo foram removidos", () => {
  const sistemaHtml = readFileSync(new URL("../../static/sistema/index.html", import.meta.url), "utf8");
  const funilHtml = readFileSync(new URL("../../static/funil/index.html", import.meta.url), "utf8");
  for (const html of [sistemaHtml, funilHtml]) {
    assert.equal(html.includes("acesso-temp"), false);
    assert.equal(html.includes("LEADS_TOKEN"), false);
  }
  assert.equal(sistemaHtml.includes("btnReset"), false);
});

test("bot: nenhum link de checkout com TODO; curso sem link oferece lista de espera", () => {
  const widget = readFileSync(new URL("../../static/bot/widget.js", import.meta.url), "utf8");
  assert.equal(widget.includes("TODO"), false);
  assert.equal(widget.includes("lista de espera"), true);
});

test("camada isolada: a biblioteca recusa o admin mesmo com código válido emitido para ele", async () => {
  process.env.GESTAO_EXCLUSAO_TOTAL = "habilitada";
  const { executarExclusaoTotal, refAutorizacao, Erro } = await import("../../netlify/lib/exclusao-total.mjs");
  const { emitirCodigo, conferirCodigo } = await import("../../netlify/lib/portal-lib.mjs");
  await alunoDeTeste(ctxAdmin());
  const codigos = getStore({ name: "equipe" });
  const codigo = await emitirCodigo(codigos, refAutorizacao(ADMIN), AMBIENTE.PORTAL_SEGREDO);
  await assert.rejects(
    () => executarExclusaoTotal({
      identidade: { quem: ADMIN, perfis: ["admin"] }, confirmacao: "APAGAR TUDO", codigo, codigos, origem: "teste",
      backups: getStore({ name: "backups" }), dados: sistema(), segredo: AMBIENTE.PORTAL_SEGREDO, chaveBackup: CHAVE_HEX,
    }),
    (e) => e instanceof Erro && e.status === 403 && /sem permissão/.test(e.message)
  );
  assert.equal(chaves(sistema(), "alunos/").length, 1, "nada apagado");
  assert.equal(chaves(getStore({ name: "backups" }), "pre-exclusao/").length, 0, "nem cópia foi gerada");
});

test("falha inesperada na exclusão: a resposta não afirma que nada foi apagado", async () => {
  process.env.GESTAO_EXCLUSAO_TOTAL = "habilitada";
  await alunoDeTeste(ctxAdmin());
  await exclusao(req("/api/gestao/exclusao-total", { metodo: "POST", corpo: { acao: "solicitar" } }), ctxDono());
  const codigo = codigoDoEmail();
  const mapaSistema = getStore({ name: "sistema" })._mapa;
  const original = Map.prototype.delete;
  let r;
  try {
    Map.prototype.delete = function (k) {
      if (this === mapaSistema) throw new TypeError("rede");
      return original.call(this, k);
    };
    r = await exclusao(req("/api/gestao/exclusao-total", { metodo: "POST", corpo: { acao: "executar", confirmacao: "APAGAR TUDO", codigo } }), ctxDono());
  } finally {
    Map.prototype.delete = original;
  }
  const corpo = await r.json();
  assert.equal(r.status, 500);
  assert.equal(/Nada foi apagado/.test(corpo.erro), false);
  assert.match(corpo.erro, /backups\/pre-exclusao/);
  assert.match(corpo.erro, /confira o estado/);
});

// ---------- contenção de 07/12/2026 (2fa6e0f) incorporada ----------

test("contenção: sem BACKUP_ATIVO=sim a rotina não grava nada e a leitura responde 410", async () => {
  delete process.env.BACKUP_ATIVO;
  await alunoDeTeste(ctxAdmin());
  const r = await backup();
  assert.equal(r.status, 410);
  assert.equal(chaves(getStore({ name: "backups" }), "").length, 0);
  const adm = await dados(req("/api/dados?acao=backup"), ctxAdmin());
  assert.equal(adm.status, 410);
  const sec = await dados(req("/api/dados?acao=backup"), ctxSecretaria());
  assert.equal(sec.status, 403, "sem permissão continua 403, antes da contenção");
});

test("contenção: cópia antiga sem cifra nunca é devolvida pela API, nem sendo a mais recente", async () => {
  const b = getStore({ name: "backups" });
  await b.setJSON("2099-12-31", { cursos: [], alunos: [{ id: "x", nome: "Texto Claro" }], matriculas: [], config: null });
  const r = await dados(req("/api/dados?acao=backup"), ctxAdmin());
  assert.equal(r.status, 404, "só o prefixo cifrado é consultado");
  assert.equal((await r.text()).includes("Texto Claro"), false);
  assert.ok(conteudoBruto("backups", "2099-12-31"), "a cópia antiga continua intacta");
});

test("contenção: objeto fora do formato cifrado dentro do prefixo é recusado (409)", async () => {
  const b = getStore({ name: "backups" });
  await b.setJSON(PREFIXO_CIFRADO + "2099-12-31", { alunos: [{ nome: "Texto Claro" }] });
  const r = await dados(req("/api/dados?acao=backup"), ctxAdmin());
  assert.equal(r.status, 409);
  assert.equal((await r.text()).includes("Texto Claro"), false);
});

test("backup ativo: grava cifrado no prefixo, admin lê a cópia e a leitura fica no log", async () => {
  await alunoDeTeste(ctxAdmin());
  await backup();
  const b = getStore({ name: "backups" });
  assert.equal(chaves(b, "").every((k) => k.startsWith(PREFIXO_CIFRADO)), true);
  const r = await dados(req("/api/dados?acao=backup"), ctxAdmin());
  assert.equal(r.status, 200);
  const corpo = await r.json();
  assert.ok(corpo.chave.startsWith(PREFIXO_CIFRADO));
  assert.equal(Object.keys(corpo.backup.alunos).length, 1);
  const logs = chaves(sistema(), "log/").map((k) => JSON.parse(conteudoBruto("sistema", k)));
  assert.ok(logs.some((l) => l.op === "ler_backup"));
});

test("backup não sobrescreve: segunda cópia no mesmo dia ganha chave própria", async () => {
  await alunoDeTeste(ctxAdmin());
  await backup();
  await backup();
  assert.equal(chaves(getStore({ name: "backups" }), PREFIXO_CIFRADO).length, 2);
});
