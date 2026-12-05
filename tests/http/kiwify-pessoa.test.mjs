// Compra da Kiwify e cadastro central: a pessoa (pessoas/<RA>) não é alterada por evento de compra.
// Rodar: node --test tests/http/kiwify-pessoa.test.mjs   (dados fictícios, lojas em memória)
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { AMBIENTE, mensagens } from "./ambiente.mjs";
import { limparLojas } from "./fake-blobs.mjs";

const { getStore } = await import("@netlify/blobs");
const { default: webhook } = await import("../../netlify/functions/kiwify-webhook.mjs");
const { default: dados } = await import("../../netlify/functions/dados.mjs");
const { proximoEstado } = await import("../../netlify/lib/portal-lib.mjs");

const ORIGEM = "https://walkerconsultoria.com.br";
const PRODUTO = "Novo Marco Regulatório na Prática";
const PESSOA = { nome: "Pessoa Fictícia Três", email: "pessoa.tres@exemplo.com", cpf: "52998224725" };
const IP = { "x-nf-client-connection-ip": "10.6.0.1" };

beforeEach(() => {
  limparLojas();
  mensagens.length = 0;
  Object.assign(process.env, AMBIENTE);
});

const sistema = () => getStore({ name: "sistema", consistency: "strong" });
const portal = () => getStore({ name: "portal", consistency: "strong" });
const ctx = { clientContext: { user: { email: "dono@walkerconsultoria.test", app_metadata: { roles: ["proprietario"] } } } };
const operar = (corpo) => dados(new Request(`${ORIGEM}/api/dados`, {
  method: "POST", headers: { "content-type": "application/json", origin: ORIGEM, ...IP }, body: JSON.stringify(corpo),
}), ctx);

function aviso({ nome, email = PESSOA.email, cpf = PESSOA.cpf, pedido, evento = "order_approved", status = "paid" }) {
  return JSON.stringify({
    order_id: pedido, order_status: status, webhook_event_type: evento,
    Customer: { email, CPF: cpf, full_name: nome },
    Product: { product_name: PRODUTO, product_id: "p" },
  });
}
async function enviar(corpo) {
  const sig = createHmac("sha1", AMBIENTE.KIWIFY_TOKEN).update(corpo).digest("hex");
  const r = await webhook(new Request(`${ORIGEM}/api/kiwify?signature=${sig}`, {
    method: "POST", headers: { "content-type": "application/json", ...IP }, body: corpo,
  }));
  assert.equal(r.status, 200, await r.clone().text());
}
const matriculasPortal = async () => {
  const { blobs } = await portal().list({ prefix: "matriculas/" });
  return Promise.all(blobs.map((b) => portal().get(b.key, { type: "json" })));
};
const pessoaDe = async (ra) => sistema().get(`pessoas/${ra}`, { type: "json" });
async function criarPessoaNaGestao() {
  const r = await operar({ op: "set", col: "cursos", id: "tstcursoa", data: { nome: "Curso A", nivel: "Graduação", disciplinas: [] } });
  assert.equal(r.status, 200);
  const m = await operar({ op: "set", col: "alunos", id: "tstmata1", data: { nome: PESSOA.nome, cpf: PESSOA.cpf, email: PESSOA.email, cursoId: "tstcursoa", periodo: 1, status: "Ativo" } });
  assert.equal(m.status, 200, await m.clone().text());
  return (await sistema().get("alunos/tstmata1", { type: "json" })).ra;
}

test("compra aprovada de pessoa já cadastrada não altera nome, CPF nem e-mail", async () => {
  const ra = await criarPessoaNaGestao();
  const antes = await pessoaDe(ra);
  await enviar(aviso({ nome: "Nome Diferente Da Kiwify", pedido: "pedido-1" }));
  assert.deepEqual(await pessoaDe(ra), antes);
  const [m] = await matriculasPortal();
  assert.equal(m.ra, ra);
  assert.equal(m.nome, PESSOA.nome, "matrícula do portal segue o nome cadastral");
});

test("compras seguintes com outro nome também não alteram o cadastro", async () => {
  const ra = await criarPessoaNaGestao();
  await enviar(aviso({ nome: "Primeiro Nome Kiwify", pedido: "pedido-1" }));
  await enviar(aviso({ nome: "Segundo Nome Kiwify", pedido: "pedido-2" }));
  assert.equal((await pessoaDe(ra)).nome, PESSOA.nome);
  const [m] = await matriculasPortal();
  assert.equal(m.nome, PESSOA.nome);
});

test("atualização de nome vinda da Kiwify não altera o cadastro", async () => {
  const ra = await criarPessoaNaGestao();
  await enviar(aviso({ nome: PESSOA.nome, pedido: "pedido-1" }));
  await enviar(aviso({ nome: "Nome Atualizado Na Kiwify", pedido: "pedido-1", evento: "order_updated", status: "paid" }));
  assert.equal((await pessoaDe(ra)).nome, PESSOA.nome);
});

test("primeira compra de pessoa nova cria a pessoa com o RA e os dados da compra", async () => {
  await enviar(aviso({ nome: "Pessoa Vinda Da Compra", pedido: "pedido-1" }));
  const { blobs } = await sistema().list({ prefix: "pessoas/" });
  assert.equal(blobs.length, 1);
  const p = await pessoaDe(blobs[0].key.slice("pessoas/".length));
  assert.equal(p.nome, "Pessoa Vinda Da Compra");
  assert.equal(p.email, PESSOA.email);
  assert.equal(p.cpf, PESSOA.cpf);
  assert.equal(p.origem, "compra");
  assert.match(p.ra, /^\d{8}$/);
});

test("compra repetida (reenvio da Kiwify) não cria nem altera pessoa", async () => {
  await enviar(aviso({ nome: "Pessoa Vinda Da Compra", pedido: "pedido-1" }));
  const { blobs } = await sistema().list({ prefix: "pessoas/" });
  const antes = await sistema().get(blobs[0].key, { type: "json" });
  await enviar(aviso({ nome: "Pessoa Vinda Da Compra", pedido: "pedido-1" }));
  assert.deepEqual(await sistema().get(blobs[0].key, { type: "json" }), antes);
  assert.equal((await sistema().list({ prefix: "pessoas/" })).blobs.length, 1);
});

test("reembolso de pessoa cadastrada não altera o cadastro", async () => {
  const ra = await criarPessoaNaGestao();
  const antes = await pessoaDe(ra);
  await enviar(aviso({ nome: PESSOA.nome, pedido: "pedido-1" }));
  await enviar(aviso({ nome: "Outro Nome", pedido: "pedido-1", evento: "order_refunded", status: "refunded" }));
  assert.deepEqual(await pessoaDe(ra), antes);
});

test("regra pura: o nome já gravado na matrícula não é trocado pela compra", () => {
  const atual = { nome: "Nome Cadastral", situacao: "ativa", pedido: "p1", historico: [] };
  const novo = proximoEstado(atual, { acao: "ativar", pedido: "p2", nome: "Nome Da Kiwify", agora: "t" });
  assert.equal(novo.nome, "Nome Cadastral");
  const atualizado = proximoEstado(atual, { acao: "atualizar", pedido: "p1", nome: "Outro", agora: "t" });
  assert.equal(atualizado, atual);
});
