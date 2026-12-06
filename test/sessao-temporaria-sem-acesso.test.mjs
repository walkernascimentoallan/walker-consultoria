// Prova que a sessão temporária (cookie válido) não concede perfil nem acesso a dados.
// Valores fictícios. O armazenamento é stub; nenhuma chamada real acontece.
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";

register("./helpers/blobs-hook.mjs", import.meta.url);
const { chamadas, conteudo } = await import("./helpers/blobs-stub.mjs");
const { cookieNovo } = await import("../netlify/lib/acesso-temp.mjs");
// Bloqueio de rede: qualquer fetch no teste falha e fica registrado
const chamadasDeRede = [];
globalThis.fetch = async (url) => { chamadasDeRede.push(String(url)); throw new Error("rede bloqueada no teste"); };
afterEach(() => { assert.equal(chamadasDeRede.length, 0, "o teste tentou acessar a rede"); });


process.env.ACESSO_TEMPORARIO = "senha-ficticia-acesso-temp";
process.env.LEADS_TOKEN = "segredo-leads-ficticio";

const ORIGEM = "https://walkerconsultoria.com.br";
// Cookie válido, gerado da mesma forma que o login temporário faz
const cookie = cookieNovo().split(";")[0];
const comCookie = (url, opcoes = {}) =>
  new Request(url, { ...opcoes, headers: { origin: ORIGEM, cookie, "content-type": "application/json", ...(opcoes.headers || {}) } });
const ctx = { deploy: { context: "production" } }; // sem clientContext: sem login Identity

const limpar = () => { chamadas.length = 0; for (const k of Object.keys(conteudo)) delete conteudo[k]; };
// Acesso a dados = qualquer leitura/escrita em loja (getStore sozinho só cria o cliente)
const acessouDados = () => chamadas.some((c) => c.op !== "getStore");

test("dados: sessão temporária válida não lê nem grava (401, sem acesso a store)", async () => {
  limpar();
  const m = await import("../netlify/functions/dados.mjs");
  const r = await m.default(comCookie("https://site.invalid/api/dados?col=alunos"), ctx);
  assert.equal(r.status, 401);
  assert.equal(acessouDados(), false);
  const w = await m.default(comCookie("https://site.invalid/api/dados", { method: "POST", body: JSON.stringify({ op: "salvar", col: "alunos", id: "x", dados: {} }) }), ctx);
  assert.equal(w.status, 401);
  assert.equal(acessouDados(), false);
});

test("verificar: sessão temporária válida não grava emissão (401, nada gravado)", async () => {
  limpar();
  const m = await import("../netlify/functions/verificar.mjs");
  const r = await m.default(comCookie("https://site.invalid/api/verificar", { method: "POST", body: JSON.stringify({ codigo: "ABCDEFGH1234", nome: "x" }) }), ctx);
  assert.equal(r.status, 401);
  assert.equal(chamadas.some((c) => c.op === "setJSON" || c.op === "set"), false);
});

test("leads: sessão temporária válida não lê nem altera leads (401)", async () => {
  limpar();
  const m = await import("../netlify/functions/leads.mjs");
  const r = await m.default(comCookie("https://site.invalid/api/leads"), ctx);
  assert.equal(r.status, 401);
  const w = await m.default(comCookie("https://site.invalid/api/leads", { method: "POST", body: JSON.stringify({ id: "l1", etapa: "novo" }) }), ctx);
  assert.equal(w.status, 401);
  assert.equal(acessouDados(), false);
});

test("leads: LEADS_TOKEN sozinho não autoriza acesso (401)", async () => {
  limpar();
  const m = await import("../netlify/functions/leads.mjs");
  const r = await m.default(new Request("https://site.invalid/api/leads", { headers: { authorization: "Bearer segredo-leads-ficticio" } }), { deploy: { context: "production" } });
  assert.equal(r.status, 401);
});
