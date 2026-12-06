// Prova que erros não expõem dados pessoais, segredos ou payloads em logs, respostas ou filas.
// Valores fictícios. O armazenamento e o fetch são stubs; nenhuma chamada real acontece.
import { test } from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";

register("./helpers/blobs-hook.mjs", import.meta.url);
const { chamadas, conteudo, falhas } = await import("./helpers/blobs-stub.mjs");
const { protegerErros, nomeDoErro } = await import("../netlify/lib/erros.mjs");
const { CORS_SITE } = await import("../netlify/lib/seguranca.mjs");

// Dados fictícios que nunca podem aparecer em saída de erro
const EMAIL = "pessoa.teste@exemplo.invalid";
const NOME = "Fulano Teste Fictício";
const TEL = "5531999990000";
const CPF = "123.456.789-09";
const TOKEN_META = "EAAB_TOKEN_FICTICIO_9f8e7d";
const IP = "203.0.113.7";
const PROIBIDOS = [EMAIL, NOME, TEL, CPF, TOKEN_META, IP, "chave-brevo-ficticia", "segredo-leads-ficticio"];

const fetchPadrao = async () => new Response("{}", { status: 200 });
let fetchAtual = fetchPadrao;
const chamadasExternas = [];
globalThis.fetch = (url, opcoes) => { chamadasExternas.push(String(url)); return fetchAtual(url, opcoes); };

process.env.LEADS_TOKEN = "segredo-leads-ficticio";
process.env.WHATSAPP_TOKEN = TOKEN_META;
process.env.WHATSAPP_PHONE_ID = "1234567890";
process.env.BREVO_API_KEY = "chave-brevo-ficticia";
process.env.BREVO_LIST_ID = "7";
process.env.ACESSO_TEMPORARIO = "senha-ficticia-acesso-temp";

const PRODUCAO = { deploy: { context: "production" } };
const ADMIN = { deploy: { context: "production" }, clientContext: { user: { email: "adm@exemplo.invalid", app_metadata: { roles: ["admin"] } } } };

// Captura console.log durante a execução
async function capturar(fn) {
  const linhas = [];
  const original = console.log;
  console.log = (...a) => linhas.push(a.map((x) => (x instanceof Error ? x.name : String(x))).join(" "));
  try { return { valor: await fn(), logs: linhas.join("\n") }; } finally { console.log = original; }
}

function limpar() {
  chamadas.length = 0; chamadasExternas.length = 0;
  for (const k of Object.keys(conteudo)) delete conteudo[k];
  for (const k of Object.keys(falhas)) delete falhas[k];
  fetchAtual = fetchPadrao;
}

const PROIBIDOS_NA_FILA = PROIBIDOS.filter((p) => p !== NOME && p !== TEL);
const semPIIFila = (texto, origem) => {
  for (const p of PROIBIDOS_NA_FILA) assert.equal(String(texto).includes(p), false, `${origem} expôs ${p}`);
};
const semPII = (texto, origem) => {
  for (const p of PROIBIDOS) assert.equal(String(texto).includes(p), false, `${origem} expôs ${p}`);
};

// ---------- WHATSAPP ----------
const importar = {
  whatsapp: () => import("../netlify/functions/whatsapp.mjs"),
  lead: () => import("../netlify/functions/lead.mjs"),
  dados: () => import("../netlify/functions/dados.mjs"),
  "acesso-temp": () => import("../netlify/functions/acesso-temp.mjs"),
};

function filaComUmPendente() {
  conteudo.wa_fila = { item1: { id: "item1", leadId: "l1", telefone: TEL, nome: NOME, modelo: "modelo_teste", status: "pendente" } };
}
const reqEnviar = () => new Request("https://site.invalid/api/whatsapp", {
  method: "POST",
  headers: { authorization: "Bearer segredo-leads-ficticio", "content-type": "application/json" },
  body: JSON.stringify({ acao: "enviar", lote: 5 }),
});
const itemGravado = () => chamadas.filter((c) => c.nome === "wa_fila" && c.op === "setJSON" && c.chave === "item1").pop();

test("whatsapp: erro da Meta (com telefone, e-mail e token) não vai para a fila nem para a resposta", async () => {
  limpar(); filaComUmPendente();
  fetchAtual = async () => new Response(JSON.stringify({ error: {
    message: `Número ${TEL} inválido para ${EMAIL} com token ${TOKEN_META}`, code: 131026 } }), { status: 400 });
  const m = await importar.whatsapp();
  const { valor, logs } = await capturar(() => m.default(reqEnviar(), PRODUCAO));
  const corpo = await valor.text();
  assert.equal(itemGravado().valor.erro, "api_400_131026");
  semPIIFila(JSON.stringify(itemGravado().valor), "fila");
  semPII(corpo, "resposta"); semPII(logs, "log");
});

test("whatsapp: falha de rede com mensagem contendo dados não vai para a fila", async () => {
  limpar(); filaComUmPendente();
  fetchAtual = async () => { throw new Error(`connect ECONNREFUSED ${TEL} token=${TOKEN_META}`); };
  const m = await importar.whatsapp();
  const { valor, logs } = await capturar(() => m.default(reqEnviar(), PRODUCAO));
  assert.equal(itemGravado().valor.erro, "falha_de_envio");
  semPIIFila(JSON.stringify(itemGravado().valor), "fila");
  semPII(await valor.text(), "resposta"); semPII(logs, "log");
  assert.match(logs, /whatsapp: falha de envio Error/);
});

test("whatsapp: resposta não-JSON com nome do aluno (erro de parse) não vai para a fila", async () => {
  limpar(); filaComUmPendente();
  fetchAtual = async () => new Response(`<html>${NOME} ${EMAIL}</html>`, { status: 200 });
  const m = await importar.whatsapp();
  const { valor, logs } = await capturar(() => m.default(reqEnviar(), PRODUCAO));
  assert.equal(itemGravado().valor.erro, "falha_de_envio");
  semPIIFila(JSON.stringify(itemGravado().valor), "fila");
  semPII(await valor.text(), "resposta"); semPII(logs, "log");
});

test("whatsapp: falha inesperada no armazenamento devolve erro genérico, sem dados no log", async () => {
  limpar(); filaComUmPendente();
  falhas["wa_fila.setJSON"] = new Error(`gravação recusada para ${EMAIL} ${CPF}`);
  const m = await importar.whatsapp();
  const { valor, logs } = await capturar(() => m.default(reqEnviar(), PRODUCAO));
  assert.equal(valor.status, 500);
  assert.equal(await valor.text(), JSON.stringify({ erro: "falha interna" }));
  semPII(logs, "log"); assert.match(logs, /whatsapp: falha inesperada \(Error\)/);
});

// ---------- LEAD ----------
const reqLead = () => new Request("https://site.invalid/api/lead", {
  method: "POST",
  headers: { "content-type": "application/json", "content-length": "200" },
  body: JSON.stringify({ email: EMAIL, nome: NOME, whatsapp: TEL, consentimento: true, origem: "teste" }),
});

test("lead: resposta de erro do Brevo com dados não aparece na resposta", async () => {
  limpar();
  fetchAtual = async () => new Response(JSON.stringify({ message: `contato ${EMAIL} inválido ${CPF}` }), { status: 400 });
  const m = await importar.lead();
  const { valor, logs } = await capturar(() => m.default(reqLead(), PRODUCAO));
  const corpo = await valor.text();
  assert.equal(valor.status, 502);
  assert.equal(corpo, JSON.stringify({ erro: "falha ao salvar no Brevo", status: 400 }));
  semPII(corpo, "resposta"); semPII(logs, "log");
});

test("lead: falha de rede no Brevo devolve erro genérico e log só com o nome", async () => {
  limpar();
  fetchAtual = async () => { throw new Error(`timeout para ${EMAIL} key=${"chave-brevo-ficticia"}`); };
  const m = await importar.lead();
  const { valor, logs } = await capturar(() => m.default(reqLead(), PRODUCAO));
  assert.equal(valor.status, 500);
  semPII(await valor.text(), "resposta"); semPII(logs, "log");
  assert.match(logs, /lead: falha inesperada \(Error\)/);
});

test("lead: falha ao gravar no funil registra só o nome do erro e segue para o Brevo", async () => {
  limpar();
  fetchAtual = async () => new Response("{}", { status: 201 });
  falhas["leads.setJSON"] = new Error(`gravação de ${NOME} ${EMAIL} recusada`);
  const m = await importar.lead();
  const { valor, logs } = await capturar(() => m.default(reqLead(), PRODUCAO));
  assert.equal(valor.status, 200);
  semPII(logs, "log");
  assert.match(logs, /lead: falha ao gravar no funil Error/);
  assert.ok(chamadasExternas.some((u) => u.includes("api.brevo.com")), "Brevo deve ser chamado");
});

// ---------- DADOS ----------
const reqDadosPost = () => new Request("https://site.invalid/api/dados", {
  method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({ op: "set", col: "alunos", id: "aluno1", data: { nome: NOME, email: EMAIL, cpf: CPF } }),
});

test("dados: erro de leitura com trecho do conteúdo (JSON) não vai para resposta nem log", async () => {
  limpar();
  falhas["sistema.get"] = new SyntaxError(`Unexpected token in JSON: {"email":"${EMAIL}","cpf":"${CPF}"`);
  const m = await importar.dados();
  const { valor, logs } = await capturar(() => m.default(reqDadosPost(), ADMIN));
  const corpo = await valor.text();
  assert.equal(valor.status, 500);
  assert.equal(corpo, JSON.stringify({ erro: "falha ao gravar" }));
  semPII(corpo, "resposta"); semPII(logs, "log");
  assert.match(logs, /dados: falha SyntaxError/);
});

test("dados: falha na leitura por GET devolve erro genérico", async () => {
  limpar();
  falhas["sistema.list"] = new Error(`listagem falhou para ${EMAIL}`);
  const m = await importar.dados();
  const req = new Request("https://site.invalid/api/dados?col=alunos", { method: "GET" });
  const { valor, logs } = await capturar(() => m.default(req, ADMIN));
  assert.equal(valor.status, 500);
  assert.equal(await valor.text(), JSON.stringify({ erro: "falha interna" }));
  semPII(logs, "log");
});

test("dados: validação devolve mensagem fixa, sem o dado enviado", async () => {
  limpar();
  const req = new Request("https://site.invalid/api/dados", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ op: "set", col: "alunos", id: "aluno1", data: { nome: "x", email: EMAIL } }),
  });
  const m = await importar.dados();
  const { valor, logs } = await capturar(() => m.default(req, ADMIN));
  const corpo = await valor.text();
  semPII(corpo, "resposta"); semPII(logs, "log");
});

// ---------- ACESSO-TEMP ----------
test("acesso-temp: falha no limite por IP devolve erro genérico sem o IP", async () => {
  limpar();
  falhas["limites.get"] = new Error(`limite do IP ${IP} falhou`);
  const m = await importar["acesso-temp"]();
  const req = new Request("https://site.invalid/api/acesso-temp", {
    method: "POST", headers: { "content-type": "application/json", "x-nf-client-connection-ip": IP },
    body: JSON.stringify({ senha: "tentativa-qualquer" }),
  });
  const { valor, logs } = await capturar(() => m.default(req, PRODUCAO));
  assert.equal(valor.status, 500);
  const corpo = await valor.text();
  assert.equal(corpo, JSON.stringify({ erro: "falha interna" }));
  semPII(corpo, "resposta"); semPII(logs, "log");
});

test("acesso-temp: senha errada não ecoa a senha nem o segredo", async () => {
  limpar();
  const m = await importar["acesso-temp"]();
  const req = new Request("https://site.invalid/api/acesso-temp", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ senha: "tentativa-com-dado-" + EMAIL }),
  });
  const { valor, logs } = await capturar(() => m.default(req, PRODUCAO));
  const corpo = await valor.text();
  assert.equal(valor.status, 401);
  assert.equal(corpo.includes("senha-ficticia-acesso-temp"), false);
  assert.equal(corpo.includes(EMAIL), false);
  assert.equal(logs.includes(EMAIL), false);
});

// ---------- WRAPPER GENÉRICO ----------
test("protegerErros: erro inesperado vira resposta fixa e log só com o nome", async () => {
  const f = protegerErros("teste", async () => { throw new TypeError(`algo com ${EMAIL} e ${CPF}`); });
  const { valor, logs } = await capturar(() => f(new Request("https://site.invalid/x"), {}));
  assert.equal(valor.status, 500);
  assert.equal(await valor.text(), JSON.stringify({ erro: "falha interna" }));
  assert.equal(logs, "teste: falha inesperada (TypeError)");
});

test("protegerErros: sem nome de erro, registra 'erro'", async () => {
  const f = protegerErros("teste", async () => { throw { mensagem: EMAIL }; });
  const { logs } = await capturar(() => f(new Request("https://site.invalid/x"), {}));
  assert.equal(logs, "teste: falha inesperada (erro)");
  semPII(logs, "log");
});

test("protegerErros: não altera respostas normais", async () => {
  const f = protegerErros("teste", async () => new Response("ok", { status: 201 }));
  const r = await f(new Request("https://site.invalid/x"), {});
  assert.equal(r.status, 201);
  assert.equal(await r.text(), "ok");
});

// ---------- CABEÇALHOS CORS NA FALHA INTERNA ----------
const ORIGEM_DO_SITE = CORS_SITE["access-control-allow-origin"];
const erroComNome = (nome, mensagem = "falha") => { const e = new Error(mensagem); e.name = nome; return e; };
const NOME_ENVENENADO = `Erro ${EMAIL} ${CPF} ${TOKEN_META}`;

function semCorsLiberal(resposta) {
  const origem = resposta.headers.get("access-control-allow-origin");
  assert.notEqual(origem, "*", "nunca '*'");
  assert.ok(origem === null || origem === ORIGEM_DO_SITE, `origem inesperada: ${origem}`);
}

test("CORS: falha interna de lead responde só com a origem do site", async () => {
  limpar();
  fetchAtual = async () => { throw new Error("timeout"); };
  const m = await importar.lead();
  const { valor } = await capturar(() => m.default(reqLead(), PRODUCAO));
  assert.equal(valor.status, 500);
  assert.equal(valor.headers.get("access-control-allow-origin"), ORIGEM_DO_SITE);
  assert.equal(valor.headers.get("access-control-allow-headers"), CORS_SITE["access-control-allow-headers"]);
  assert.equal(valor.headers.get("cache-control"), "no-store");
  semCorsLiberal(valor);
});

test("CORS: falha interna de dados responde só com a origem do site", async () => {
  limpar();
  falhas["sistema.list"] = new Error("leitura falhou");
  const m = await importar.dados();
  const { valor } = await capturar(() => m.default(new Request("https://site.invalid/api/dados?col=alunos"), ADMIN));
  assert.equal(valor.status, 500);
  assert.equal(valor.headers.get("access-control-allow-origin"), ORIGEM_DO_SITE);
  semCorsLiberal(valor);
});

test("CORS: falha interna de acesso-temp responde só com a origem do site", async () => {
  limpar();
  falhas["limites.get"] = new Error("limite falhou");
  const m = await importar["acesso-temp"]();
  const req = new Request("https://site.invalid/api/acesso-temp", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ senha: "x" }),
  });
  const { valor } = await capturar(() => m.default(req, PRODUCAO));
  assert.equal(valor.status, 500);
  assert.equal(valor.headers.get("access-control-allow-origin"), ORIGEM_DO_SITE);
  semCorsLiberal(valor);
});

test("CORS: falha interna de whatsapp responde com a origem do site e os métodos do próprio endpoint", async () => {
  limpar(); filaComUmPendente();
  falhas["wa_fila.setJSON"] = new Error("gravação recusada");
  const m = await importar.whatsapp();
  const { valor } = await capturar(() => m.default(reqEnviar(), PRODUCAO));
  assert.equal(valor.status, 500);
  assert.equal(valor.headers.get("access-control-allow-origin"), ORIGEM_DO_SITE);
  assert.equal(valor.headers.get("access-control-allow-methods"), "GET, POST, OPTIONS");
  semCorsLiberal(valor);
});

test("CORS: o wrapper não libera cabeçalho nenhum quando a função não informa cabeçalhos", async () => {
  const f = protegerErros("teste", async () => { throw new Error("x"); });
  const r = await f(new Request("https://site.invalid/x"), {});
  assert.equal(r.status, 500);
  assert.equal(r.headers.get("access-control-allow-origin"), null);
});

// ---------- NOME DE ERRO CONTROLADO ----------
test("nomeDoErro: aceita só nomes da lista fixa; o resto vira 'erro'", () => {
  assert.equal(nomeDoErro(new TypeError("x")), "TypeError");
  assert.equal(nomeDoErro(erroComNome(NOME_ENVENENADO)), "erro");
  assert.equal(nomeDoErro(erroComNome("MeuErro")), "erro");
  assert.equal(nomeDoErro({ name: EMAIL }), "erro");
  assert.equal(nomeDoErro(null), "erro");
  assert.equal(nomeDoErro(undefined), "erro");
  assert.equal(nomeDoErro("texto solto"), "erro");
});

test("nome de erro com e-mail, CPF ou token não vai para o log (wrapper)", async () => {
  const f = protegerErros("teste", async () => { throw erroComNome(NOME_ENVENENADO); });
  const { valor, logs } = await capturar(() => f(new Request("https://site.invalid/x"), {}));
  assert.equal(valor.status, 500);
  assert.equal(logs, "teste: falha inesperada (erro)");
  semPII(logs, "log");
  semPII(await valor.text(), "resposta");
});

test("nome de erro envenenado não vai para o log de lead", async () => {
  limpar();
  falhas["leads.setJSON"] = erroComNome(NOME_ENVENENADO);
  fetchAtual = async () => new Response("{}", { status: 201 });
  const m = await importar.lead();
  const { valor, logs } = await capturar(() => m.default(reqLead(), PRODUCAO));
  assert.equal(valor.status, 200);
  assert.match(logs, /lead: falha ao gravar no funil erro/);
  semPII(logs, "log");
});

test("nome de erro envenenado não vai para o log de dados", async () => {
  limpar();
  falhas["sistema.list"] = erroComNome(NOME_ENVENENADO);
  const m = await importar.dados();
  const { valor, logs } = await capturar(() => m.default(new Request("https://site.invalid/api/dados?col=alunos"), ADMIN));
  assert.equal(valor.status, 500);
  semPII(logs, "log");
  semPII(await valor.text(), "resposta");
});

test("nome de erro envenenado não vai para o log de whatsapp", async () => {
  limpar(); filaComUmPendente();
  fetchAtual = async () => { throw erroComNome(NOME_ENVENENADO); };
  const m = await importar.whatsapp();
  const { valor, logs } = await capturar(() => m.default(reqEnviar(), PRODUCAO));
  assert.equal(valor.status, 200);
  assert.match(logs, /whatsapp: falha de envio erro/);
  semPII(logs, "log");
  semPIIFila(JSON.stringify(itemGravado().valor), "fila");
});

test("nome de erro envenenado não vai para o log de dados no caminho de gravação (POST)", async () => {
  limpar();
  falhas["sistema.get"] = erroComNome(NOME_ENVENENADO);
  const m = await importar.dados();
  const { valor, logs } = await capturar(() => m.default(reqDadosPost(), ADMIN));
  assert.equal(valor.status, 500);
  assert.equal(await valor.text(), JSON.stringify({ erro: "falha ao gravar" }));
  assert.match(logs, /dados: falha erro/);
  semPII(logs, "log");
});

test("nomeDoErro: getter de name que lança exceção com dados não quebra e não vai para o log", async () => {
  const objeto = {
    get name() { throw new Error(`vazou ${EMAIL} ${CPF} ${TOKEN_META}`); },
  };
  assert.equal(nomeDoErro(objeto), "erro");
  const f = protegerErros("teste", async () => { throw objeto; });
  const { valor, logs } = await capturar(() => f(new Request("https://site.invalid/x"), {}));
  assert.equal(valor.status, 500);
  assert.equal(await valor.text(), JSON.stringify({ erro: "falha interna" }));
  assert.equal(logs, "teste: falha inesperada (erro)");
  semPII(logs, "log");
});
