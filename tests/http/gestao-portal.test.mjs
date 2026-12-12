// Painel da Gestão sobre o Portal do Aluno: matrículas por compra, eventos, falhas e reenvio ao AVA.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { AMBIENTE, mensagens, carregarAva } from "./ambiente.mjs";
import { limparLojas } from "./fake-blobs.mjs";

const { getStore } = await import("@netlify/blobs");
const { default: webhook } = await import("../../netlify/functions/kiwify-webhook.mjs");
const { default: painel } = await import("../../netlify/functions/gestao-portal.mjs");
const { chaveAluno } = await import("../../netlify/lib/cert-lib.mjs");

const ORIGEM = "https://walkerconsultoria.com.br";
const ANA = { email: "ana@exemplo.com", cpf: "52998224725", nome: "Ana Compradora" };
const BIA = { email: "bia@exemplo.com", cpf: "11144477735", nome: "Bia Compradora" };

beforeEach(() => {
  limparLojas();
  mensagens.length = 0;
  Object.assign(process.env, AMBIENTE);
});

const contexto = (roles) => ({ clientContext: { user: { email: "equipe@walkerconsultoria.test", app_metadata: { roles } } } });
function req(caminho, { metodo = "GET", corpo, origem } = {}) {
  const h = new Headers();
  if (corpo !== undefined) h.set("content-type", "application/json");
  if (origem) h.set("origin", origem);
  return new Request(`https://walkerconsultoria.com.br${caminho}`, { method: metodo, headers: h, body: corpo === undefined ? undefined : (typeof corpo === "string" ? corpo : JSON.stringify(corpo)) });
}
const ler = async (item, roles = ["secretaria"], extra = "") => painel(req(`/api/gestao/portal?item=${item}${extra}`), contexto(roles));

async function aviso(pessoa, pedido, { tipo = "order_approved", status = "paid" } = {}) {
  const bruto = JSON.stringify({
    order_id: pedido, order_status: status, webhook_event_type: tipo,
    Customer: { email: pessoa.email, CPF: pessoa.cpf, full_name: pessoa.nome },
    Product: { product_name: "Novo Marco Regulatório na Prática", product_id: "p-nm" },
  });
  const sig = createHmac("sha1", AMBIENTE.KIWIFY_TOKEN).update(bruto).digest("hex");
  return webhook(req(`/api/kiwify?signature=${sig}`, { metodo: "POST", corpo: bruto }));
}

test("painel: sem conta 401; conta sem perfil 403; secretaria lê", async () => {
  assert.equal((await painel(req("/api/gestao/portal?item=resumo"), {})).status, 401);
  assert.equal((await ler("resumo", [])).status, 403);
  assert.equal((await ler("resumo")).status, 200);
});

test("matrículas por compra: situação, RA, pedido e nome, sem e-mail nem CPF", async () => {
  await aviso(ANA, "PED-1");
  await aviso(BIA, "PED-2");
  await aviso(BIA, "PED-2", { tipo: "order_refunded", status: "refunded" });
  const c = await (await ler("matriculas")).json();
  assert.equal(c.matriculas.length, 2);
  const porNome = Object.fromEntries(c.matriculas.map((m) => [m.nome, m]));
  assert.equal(porNome[ANA.nome].situacao, "ativa");
  assert.equal(porNome[BIA.nome].situacao, "bloqueada_reembolso");
  assert.match(porNome[ANA.nome].ra, /^\d{8}$/);
  assert.equal(porNome[ANA.nome].titulo, "Novo Marco Regulatório na Prática");
  const texto = JSON.stringify(c);
  for (const p of [ANA, BIA]) {
    assert.equal(texto.includes(p.email), false);
    assert.equal(texto.includes(p.cpf), false);
  }
  const so = await (await ler("matriculas", ["secretaria"], "&situacao=ativa")).json();
  assert.equal(so.matriculas.length, 1);
});

test("resumo e eventos: contagens por situação e últimos eventos da Kiwify", async () => {
  const pausa = () => new Promise((r) => setTimeout(r, 5));
  await aviso(ANA, "PED-1"); await pausa();
  await aviso(BIA, "PED-2"); await pausa();
  await aviso(BIA, "PED-2", { tipo: "chargeback", status: "chargedback" });
  const r = await (await ler("resumo")).json();
  assert.equal(r.matriculas, 2);
  assert.deepEqual(r.porSituacao, { ativa: 1, bloqueada_chargeback: 1 });
  assert.equal(r.eventos30dias, 3);
  assert.equal(r.falhasPendentes, 0);
  const e = await (await ler("eventos")).json();
  assert.equal(e.eventos.length, 3);
  assert.equal(e.eventos[0].acao, "bloquear_chargeback", "mais recente primeiro");
  assert.equal(JSON.stringify(e).includes(BIA.email), false);
});

test("falha no AVA: registrada sem dados pessoais e resolvida quando o reenvio da Kiwify dá certo", async () => {
  process.env.AVA_SEGREDO = "segredo-errado";
  assert.equal((await aviso(ANA, "PED-9")).status, 500);
  let f = await (await ler("falhas")).json();
  assert.equal(f.falhas.length, 1);
  assert.equal(f.falhas[0].resolvida, false);
  assert.equal(f.falhas[0].pedido, "PED-9");
  assert.equal(JSON.stringify(f).includes(ANA.email), false);
  assert.equal((await (await ler("resumo")).json()).falhasPendentes, 1);
  process.env.AVA_SEGREDO = AMBIENTE.AVA_SEGREDO;
  assert.equal((await aviso(ANA, "PED-9")).status, 200, "a Kiwify reenvia o mesmo aviso");
  f = await (await ler("falhas")).json();
  assert.equal(f.falhas[0].resolvida, true);
  assert.equal((await (await ler("resumo")).json()).falhasPendentes, 0);
});

test("reenvio ao AVA: só admin, com origem do site; reenvia o estado atual sem alterar a matrícula", async () => {
  await aviso(ANA, "PED-1");
  const id = `${chaveAluno(ANA.email, ANA.cpf)}/novo-marco`;
  const portal = getStore({ name: "portal", consistency: "strong" });
  const antes = await portal.get(`matriculas/${id}`, { type: "json" });
  const post = (roles, corpo, origem = ORIGEM) => painel(req("/api/gestao/portal", { metodo: "POST", corpo, origem }), contexto(roles));
  assert.equal((await post(["secretaria"], { acao: "reenviar-ava", id })).status, 403);
  assert.equal((await post(["admin"], { acao: "reenviar-ava", id }, "https://site-falso.example")).status, 403);
  assert.equal((await post(["admin"], { acao: "reenviar-ava", id: "x/../../y" })).status, 400);
  const ok = await post(["admin"], { acao: "reenviar-ava", id });
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).situacao, "ativa");
  assert.deepEqual(await portal.get(`matriculas/${id}`, { type: "json" }), antes);
  process.env.AVA_SEGREDO = "segredo-errado";
  assert.equal((await post(["admin"], { acao: "reenviar-ava", id })).status, 502);
  await carregarAva();
});

test("painel: item desconhecido 400 e método não permitido 405", async () => {
  assert.equal((await ler("senhas")).status, 400);
  assert.equal((await painel(req("/api/gestao/portal", { metodo: "DELETE" }), contexto(["admin"]))).status, 405);
});
