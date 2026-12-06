// Prova que Deploy Preview e produção não compartilham lojas do Netlify Blobs.
// Armazenamento simulado; fetch bloqueado; nenhum acesso real.
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";

register("./helpers/blobs-hook.mjs", import.meta.url);
const { chamadas, conteudo } = await import("./helpers/blobs-stub.mjs");
const { nomeDaLoja, ambiente, loja } = await import("../netlify/lib/lojas.mjs");

const chamadasDeRede = [];
globalThis.fetch = async (url) => { chamadasDeRede.push(String(url)); throw new Error("rede bloqueada no teste"); };
afterEach(() => { assert.equal(chamadasDeRede.length, 0, "o teste tentou acessar a rede"); });

// Nomes de loja que existem em produção hoje (não podem ser usados em preview)
const PRODUCAO_NOMES = ["sistema", "backups", "limites", "emissoes", "leads", "wa_fila", "contador", "certificados"];
const ctx = (ambienteDeploy) => ({ deploy: { context: ambienteDeploy }, clientContext: { user: { app_metadata: { roles: ["admin"] } } } });
const PREVIEW = ctx("deploy-preview");
const PRODUCAO = ctx("production");
const limpar = () => { chamadas.length = 0; for (const k of Object.keys(conteudo)) delete conteudo[k]; };
const nomesUsados = () => chamadas.filter((c) => c.op === "getStore").map((c) => c.nome);
const acessouLoja = () => chamadas.some((c) => ["get", "set", "setJSON", "list", "delete"].includes(c.op));

// ---------- 1. Helper ----------
test("nomeDaLoja: produção mantém os nomes atuais", () => {
  for (const n of PRODUCAO_NOMES) assert.equal(nomeDaLoja(n, PRODUCAO), n);
});

test("nomeDaLoja: deploy-preview, branch-deploy e dev usam prefixo próprio", () => {
  for (const amb of ["deploy-preview", "branch-deploy", "dev"]) {
    for (const n of PRODUCAO_NOMES) assert.equal(nomeDaLoja(n, ctx(amb)), "preview-" + n, `${amb} ${n}`);
  }
});

test("nomeDaLoja: contexto não reconhecido (ex.: branch personalizado) falha fechado", () => {
  for (const amb of ["algum-outro", "feature/x", "", "PRODUCTION", "Production"]) {
    assert.throws(() => nomeDaLoja("sistema", ctx(amb)), /ambiente de deploy desconhecido/, amb);
  }
});

test("ambiente: sem context.deploy.context, lança erro (sem fallback)", () => {
  for (const c of [undefined, null, {}, { deploy: {} }, { deploy: { context: "" } }, { deploy: { context: 7 } }, { deploy: { context: null } }]) {
    assert.throws(() => ambiente(c), /ambiente de deploy desconhecido/);
    assert.throws(() => nomeDaLoja("sistema", c));
  }
});

test("ambiente: não usa context.context (propriedade não confirmada na raiz)", () => {
  assert.throws(() => ambiente({ context: "production" }), /ambiente de deploy desconhecido/);
  assert.throws(() => nomeDaLoja("sistema", { context: "deploy-preview" }));
});

test("loja: com contexto desconhecido não chama o Blobs", () => {
  limpar();
  assert.throws(() => loja("sistema", {}));
  assert.equal(chamadas.length, 0);
});

// ---------- 2. Funções em preview e em produção ----------
test("dados: branch-deploy também usa só lojas preview-*", async () => {
  const h = (await import("../netlify/functions/dados.mjs")).default;
  limpar(); await h(new Request("https://s.invalid/api/dados?col=alunos"), ctx("branch-deploy"));
  assert.ok(nomesUsados().length > 0);
  for (const n of nomesUsados()) assert.ok(n.startsWith("preview-"), n);
});

test("dados: contexto ausente ou só context.context retorna 500 e não toca lojas", async () => {
  const h = (await import("../netlify/functions/dados.mjs")).default;
  for (const c of [{ clientContext: ctx("production").clientContext }, { context: "production", clientContext: ctx("production").clientContext }]) {
    limpar();
    const r = await h(new Request("https://s.invalid/api/dados?col=alunos"), c);
    assert.equal(r.status, 500);
    assert.equal(nomesUsados().length, 0);
    assert.equal(acessouLoja(), false);
  }
});

test("dados: preview usa só lojas preview-*; produção usa os nomes atuais", async () => {
  const h = (await import("../netlify/functions/dados.mjs")).default;
  const req = () => new Request("https://s.invalid/api/dados?col=alunos", { headers: { origin: "https://walkerconsultoria.com.br" } });
  limpar(); await h(req(), PREVIEW);
  assert.ok(nomesUsados().length > 0);
  for (const n of nomesUsados()) assert.ok(n.startsWith("preview-"), n);
  limpar(); await h(req(), PRODUCAO);
  assert.deepEqual([...new Set(nomesUsados())], ["sistema"]);
});

test("leads: preview usa preview-leads; produção usa leads", async () => {
  const h = (await import("../netlify/functions/leads.mjs")).default;
  const req = () => new Request("https://s.invalid/api/leads");
  limpar(); await h(req(), PREVIEW);
  assert.deepEqual([...new Set(nomesUsados())], ["preview-leads"]);
  limpar(); await h(req(), PRODUCAO);
  assert.deepEqual([...new Set(nomesUsados())], ["leads"]);
});

test("whatsapp: preview usa preview-wa_fila e preview-leads", async () => {
  const h = (await import("../netlify/functions/whatsapp.mjs")).default;
  limpar(); await h(new Request("https://s.invalid/api/whatsapp"), PREVIEW);
  const usados = [...new Set(nomesUsados())].sort();
  assert.deepEqual(usados, ["preview-leads", "preview-wa_fila"]);
});

test("verificar: preview usa preview-emissoes e preview-limites", async () => {
  const h = (await import("../netlify/functions/verificar.mjs")).default;
  limpar(); await h(new Request("https://s.invalid/api/verificar?codigo=ABCDEFGH1234", { headers: { origin: "https://walkerconsultoria.com.br" } }), PREVIEW);
  const usados = [...new Set(nomesUsados())].sort();
  assert.deepEqual(usados, ["preview-emissoes", "preview-limites"]);
});

test("visitas: preview usa preview-contador e preview-limites; produção, os nomes atuais", async () => {
  const h = (await import("../netlify/functions/visitas.mjs")).default;
  const post = () => new Request("https://s.invalid/api/visitas?inc=1", { method: "POST" });
  limpar(); await h(post(), PREVIEW);
  assert.deepEqual([...new Set(nomesUsados())].sort(), ["preview-contador", "preview-limites"]);
  limpar(); await h(post(), PRODUCAO);
  assert.deepEqual([...new Set(nomesUsados())].sort(), ["contador", "limites"]);
});

test("backup: preview usa preview-sistema e preview-backups; produção, os nomes atuais", async () => {
  const h = (await import("../netlify/functions/backup.mjs")).default;
  limpar(); await h(new Request("https://s.invalid/x"), PREVIEW);
  assert.deepEqual([...new Set(nomesUsados())].sort(), ["preview-backups", "preview-sistema"]);
  limpar(); await h(new Request("https://s.invalid/x"), PRODUCAO);
  assert.deepEqual([...new Set(nomesUsados())].sort(), ["backups", "sistema"]);
});

test("certificado: preview usa preview-certificados, nunca a loja de produção", async () => {
  const h = (await import("../netlify/functions/certificado.mjs")).default;
  limpar();
  await h(new Request("https://s.invalid/api/certificado?n=1&c=ABCDEFGH"), PREVIEW);
  const usados = [...new Set(nomesUsados())];
  assert.ok(usados.includes("preview-certificados"));
  assert.equal(usados.includes("certificados"), false);
});

// ---------- 3. Sem fallback para produção ----------
test("sem contexto de deploy, dados responde 500 genérico e não toca nenhuma loja", async () => {
  const h = (await import("../netlify/functions/dados.mjs")).default;
  limpar();
  const r = await h(new Request("https://s.invalid/api/dados?col=alunos"), { clientContext: { user: { app_metadata: { roles: ["admin"] } } } });
  assert.equal(r.status, 500);
  assert.equal(nomesUsados().length, 0);
  assert.equal(acessouLoja(), false);
});

test("sem contexto de deploy, verificar não grava nem lê emissões", async () => {
  const h = (await import("../netlify/functions/verificar.mjs")).default;
  limpar();
  await assert.rejects(() => h(new Request("https://s.invalid/api/verificar?codigo=ABCDEFGH1234"), {}));
  assert.equal(acessouLoja(), false);
  assert.equal(nomesUsados().length, 0);
});

test("sem contexto de deploy, visitas não acessa contador nem limites", async () => {
  const h = (await import("../netlify/functions/visitas.mjs")).default;
  limpar();
  await assert.rejects(() => h(new Request("https://s.invalid/api/visitas?inc=1", { method: "POST" }), {}));
  assert.equal(nomesUsados().length, 0);
});

// ---------- 4. Verificação estática: nenhum acesso direto ao Blobs fora do helper ----------
const raiz = fileURLToPath(new URL("../netlify/", import.meta.url));
const arquivos = (dir) => readdirSync(dir).flatMap((n) => {
  const p = dir + n;
  if (statSync(p).isDirectory()) return arquivos(p + "/");
  return p.endsWith(".mjs") ? [p] : [];
});

test("estático: só lib/lojas.mjs importa @netlify/blobs ou chama getStore", () => {
  const fontes = arquivos(raiz).filter((p) => !p.endsWith("lib/lojas.mjs"));
  for (const p of fontes) {
    const txt = readFileSync(p, "utf8");
    assert.equal(/from\s+["']@netlify\/blobs["']/.test(txt), false, `${p} importa @netlify/blobs`);
    assert.equal(/\bgetStore\s*\(/.test(txt), false, `${p} chama getStore`);
    assert.equal(/getDeployStore/.test(txt), false, `${p} usa getDeployStore`);
  }
});

test("estático: nenhuma função usa getDeployStore", () => {
  for (const p of arquivos(raiz)) assert.equal(/getDeployStore/.test(readFileSync(p, "utf8")), false, p);
});
