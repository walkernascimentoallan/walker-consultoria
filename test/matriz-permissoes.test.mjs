// Prova a matriz de permissões.
// Admin: tudo. Secretaria: só leitura de cursos, alunos e matrículas. Coordenação: sem acesso.
// Leads e WhatsApp: só admin pelo Identity. LEADS_TOKEN sozinho não autoriza nada.
// Valores fictícios. Armazenamento simulado; fetch bloqueado.
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";

register("./helpers/blobs-hook.mjs", import.meta.url);
const { chamadas, conteudo } = await import("./helpers/blobs-stub.mjs");

const chamadasDeRede = [];
globalThis.fetch = async (url) => { chamadasDeRede.push(String(url)); throw new Error("rede bloqueada no teste"); };
afterEach(() => { assert.equal(chamadasDeRede.length, 0, "o teste tentou acessar a rede"); });

const TOKEN = "segredo-leads-ficticio";
process.env.LEADS_TOKEN = TOKEN;
const ORIGEM = "https://walkerconsultoria.com.br";
const ctx = (roles) => ({ deploy: { context: "production" }, clientContext: roles === null ? {} : { user: { email: "u@exemplo.invalid", app_metadata: { roles } } } });
const limpar = () => { chamadas.length = 0; for (const k of Object.keys(conteudo)) delete conteudo[k]; };
const gravou = () => chamadas.some((c) => c.op === "setJSON" || c.op === "set" || c.op === "delete");
const comToken = { authorization: "Bearer " + TOKEN };

const dados = async () => (await import("../netlify/functions/dados.mjs")).default;
const leads = async () => (await import("../netlify/functions/leads.mjs")).default;
const verificar = async () => (await import("../netlify/functions/verificar.mjs")).default;
const whatsapp = async () => (await import("../netlify/functions/whatsapp.mjs")).default;
const post = (url, corpo, extra = {}) => new Request(url, { method: "POST", headers: { origin: ORIGEM, "content-type": "application/json", ...(extra.headers || {}) }, body: JSON.stringify(corpo) });
const get = (url, extra = {}) => new Request(url, { headers: { origin: ORIGEM, ...(extra.headers || {}) } });

// ---------- DADOS ----------
test("dados: admin lê e grava qualquer coleção, inclusive excluir curso e configuração", async () => {
  limpar(); const h = await dados();
  assert.equal((await h(get("https://s.invalid/api/dados?col=cursos"), ctx(["admin"]))).status, 200);
  assert.equal((await h(get("https://s.invalid/api/dados?col=config"), ctx(["admin"]))).status, 200);
  assert.equal((await h(post("https://s.invalid/api/dados", { op: "delete", col: "cursos", id: "curso1" }), ctx(["admin"]))).status, 200);
});

test("dados: secretaria lê cursos, alunos e matrículas", async () => {
  limpar(); const h = await dados();
  for (const col of ["cursos", "alunos", "matriculas"]) {
    assert.equal((await h(get(`https://s.invalid/api/dados?col=${col}`), ctx(["secretaria"]))).status, 200, col);
  }
});

test("dados: secretaria não lê configuração (403)", async () => {
  limpar(); const h = await dados();
  assert.equal((await h(get("https://s.invalid/api/dados?col=config"), ctx(["secretaria"]))).status, 403);
});

test("dados: secretaria não grava nada, inclusive criar aluno (403, sem escrita)", async () => {
  limpar(); const h = await dados();
  for (const corpo of [
    { op: "set", col: "alunos", id: "aluno1", data: { nome: "Aluno Fictício" } },
    { op: "update", col: "matriculas", id: "mat1", data: { situacao: "Cursando" } },
    { op: "delete", col: "alunos", id: "aluno1" },
    { op: "delete", col: "matriculas", id: "mat1" },
    { op: "set", col: "cursos", id: "curso1", data: { nome: "Curso Fictício" } },
    { op: "update", col: "config", data: { maxProgressao: 5 } },
  ]) {
    assert.equal((await h(post("https://s.invalid/api/dados", corpo), ctx(["secretaria"]))).status, 403, JSON.stringify(corpo));
  }
  assert.equal(gravou(), false);
});

test("dados: secretaria não acessa backup (admin apenas)", async () => {
  limpar(); const h = await dados();
  assert.equal((await h(get("https://s.invalid/api/dados?acao=backup"), ctx(["secretaria"]))).status, 403);
});

test("dados: coordenação retirada: sem leitura nem gravação (403)", async () => {
  limpar(); const h = await dados();
  assert.equal((await h(get("https://s.invalid/api/dados?col=alunos"), ctx(["coordenacao"]))).status, 403);
  assert.equal((await h(post("https://s.invalid/api/dados", { op: "set", col: "alunos", id: "aluno1", data: {} }), ctx(["coordenacao"]))).status, 403);
  assert.equal(gravou(), false);
});

test("dados: sem login (401) e login sem perfil (403) continuam bloqueados", async () => {
  limpar(); const h = await dados();
  assert.equal((await h(get("https://s.invalid/api/dados?col=alunos"), ctx(null))).status, 401);
  assert.equal((await h(get("https://s.invalid/api/dados?col=alunos"), ctx([]))).status, 403);
});

test("dados: LEADS_TOKEN não autoriza leitura nem gravação de dados acadêmicos (401)", async () => {
  limpar(); const h = await dados();
  assert.equal((await h(get("https://s.invalid/api/dados?col=alunos", { headers: comToken }), ctx(null))).status, 401);
  assert.equal((await h(post("https://s.invalid/api/dados", { op: "set", col: "alunos", id: "aluno1", data: {} }, { headers: comToken }), ctx(null))).status, 401);
  assert.equal(gravou(), false);
});

// ---------- VERIFICAR (registro de emissão) ----------
test("verificar: coordenação não registra emissão (401)", async () => {
  limpar(); const h = await verificar();
  assert.equal((await h(post("https://s.invalid/api/verificar", { codigo: "ABCDEFGH1234" }), ctx(["coordenacao"]))).status, 401);
  assert.equal(gravou(), false);
});

test("verificar: secretaria e admin passam da autorização", async () => {
  for (const roles of [["secretaria"], ["admin"]]) {
    limpar(); const h = await verificar();
    const r = await h(post("https://s.invalid/api/verificar", { codigo: "ABCDEFGH1234" }), ctx(roles));
    assert.notEqual(r.status, 401, roles.join());
    assert.notEqual(r.status, 403, roles.join());
  }
});

// ---------- LEADS ----------
test("leads: admin lê e altera", async () => {
  limpar(); const h = await leads();
  assert.equal((await h(get("https://s.invalid/api/leads"), ctx(["admin"]))).status, 200);
});

test("leads: secretaria e coordenação não (401)", async () => {
  limpar(); const h = await leads();
  assert.equal((await h(get("https://s.invalid/api/leads"), ctx(["secretaria"]))).status, 401);
  assert.equal((await h(get("https://s.invalid/api/leads"), ctx(["coordenacao"]))).status, 401);
  assert.equal((await h(post("https://s.invalid/api/leads", { id: "l1", etapa: "novo" }), ctx(["secretaria"]))).status, 401);
  assert.equal(gravou(), false);
});

test("leads: LEADS_TOKEN sozinho não autoriza leitura nem alteração (401)", async () => {
  limpar(); const h = await leads();
  assert.equal((await h(get("https://s.invalid/api/leads", { headers: comToken }), ctx(null))).status, 401);
  assert.equal((await h(post("https://s.invalid/api/leads", { id: "l1", etapa: "novo" }, { headers: comToken }), ctx(null))).status, 401);
  assert.equal(gravou(), false);
});

// ---------- WHATSAPP ----------
test("whatsapp: admin pelo Identity acessa; secretaria e coordenação não (401)", async () => {
  limpar(); const h = await whatsapp();
  assert.equal((await h(get("https://s.invalid/api/whatsapp"), ctx(["admin"]))).status, 200);
  assert.equal((await h(get("https://s.invalid/api/whatsapp"), ctx(["secretaria"]))).status, 401);
  assert.equal((await h(get("https://s.invalid/api/whatsapp"), ctx(["coordenacao"]))).status, 401);
});

test("whatsapp: LEADS_TOKEN sozinho não autoriza envio nem consulta (401)", async () => {
  limpar(); const h = await whatsapp();
  assert.equal((await h(get("https://s.invalid/api/whatsapp", { headers: comToken }), ctx(null))).status, 401);
  assert.equal((await h(post("https://s.invalid/api/whatsapp", { acao: "enviar", lote: 5 }, { headers: comToken }), ctx(null))).status, 401);
  assert.equal(chamadasDeRede.length, 0);
});
