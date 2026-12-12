// Comunicados, suporte ao aluno, alertas por e-mail e indicadores de uso.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { AMBIENTE, mensagens } from "./ambiente.mjs";
import { limparLojas } from "./fake-blobs.mjs";

const { getStore } = await import("@netlify/blobs");
const { default: dados } = await import("../../netlify/functions/dados.mjs");
const { default: comunicacao } = await import("../../netlify/functions/portal-comunicacao.mjs");
const { default: painel } = await import("../../netlify/functions/gestao-portal.mjs");
const { default: webhook } = await import("../../netlify/functions/kiwify-webhook.mjs");
const { armazenamento, criarSessao } = await import("../../netlify/lib/portal-lib.mjs");
const { chaveAluno } = await import("../../netlify/lib/cert-lib.mjs");

const ORIGEM = "https://walkerconsultoria.com.br";
const ANA = { nome: "Ana Aluna Teste", email: "ana@exemplo.com", cpf: "52998224725" };
const BIA = { nome: "Bia Outra Aluna", email: "bia@exemplo.com", cpf: "11144477735" };

beforeEach(() => {
  limparLojas();
  mensagens.length = 0;
  Object.assign(process.env, AMBIENTE);
  delete process.env.SUPORTE_EMAIL;
  delete process.env.ALERTA_EMAIL;
});

const equipe = (roles) => ({ clientContext: { user: { email: "sec@walkerconsultoria.test", app_metadata: { roles } } } });
function req(caminho, { metodo = "GET", corpo, cookie, origem } = {}) {
  const h = new Headers({ "x-nf-client-connection-ip": "10.6.0.1" });
  if (corpo !== undefined) h.set("content-type", "application/json");
  if (cookie) h.set("cookie", cookie);
  if (origem) h.set("origin", origem);
  return new Request(`${ORIGEM}${caminho}`, { method: metodo, headers: h, body: corpo === undefined ? undefined : (typeof corpo === "string" ? corpo : JSON.stringify(corpo)) });
}
const operar = async (corpo) => {
  const r = await dados(req("/api/dados", { metodo: "POST", corpo, origem: ORIGEM }), equipe(["proprietario"]));
  assert.equal(r.status, 200, await r.clone().text());
};
async function cenario() {
  await operar({ op: "set", col: "cursos", id: "curso1", data: { nome: "Gestão Educacional", nivel: "Curso livre", disciplinas: [{ id: "d1", nome: "Planejamento", ch: 40 }] } });
  await operar({ op: "set", col: "cursos", id: "curso2", data: { nome: "Outro Curso", nivel: "Curso livre", disciplinas: [{ id: "d2", nome: "Introdução", ch: 10 }] } });
  await operar({ op: "set", col: "alunos", id: "alunoana", data: { nome: ANA.nome, cursoId: "curso1", periodo: 1, status: "Ativo", email: ANA.email, cpf: ANA.cpf } });
  await operar({ op: "set", col: "alunos", id: "alunobia", data: { nome: BIA.nome, cursoId: "curso2", periodo: 1, status: "Ativo", email: BIA.email, cpf: BIA.cpf } });
}
const cookieDe = async (p) => `portal_sessao=${await criarSessao(armazenamento(), chaveAluno(p.email, p.cpf), AMBIENTE.PORTAL_SEGREDO)}`;
const daEquipe = (corpo, roles = ["secretaria"]) => painel(req("/api/gestao/portal", { metodo: "POST", corpo, origem: ORIGEM }), equipe(roles));
const lerAluno = async (p, item) => (await comunicacao(req(`/api/portal/comunicacao?item=${item}`, { cookie: await cookieDe(p) }))).json();
const chamar = async (p, corpo, origem = ORIGEM) => comunicacao(req("/api/portal/comunicacao", { metodo: "POST", corpo, origem, cookie: await cookieDe(p) }));

test("comunicados: a equipe publica; cada aluno vê os gerais e os do próprio curso", async () => {
  await cenario();
  assert.equal((await daEquipe({ acao: "publicar-comunicado", titulo: "Recesso", texto: "Recesso de fim de ano.", publico: "todos" })).status, 200);
  assert.equal((await daEquipe({ acao: "publicar-comunicado", titulo: "Aula extra", texto: "Aula extra de Planejamento.", publico: "gestao:curso1" })).status, 200);
  const ana = await lerAluno(ANA, "comunicados");
  assert.deepEqual(ana.comunicados.map((c) => c.titulo).sort(), ["Aula extra", "Recesso"]);
  assert.equal("autor" in ana.comunicados[0], false, "e-mail de quem publicou não vai ao aluno");
  const bia = await lerAluno(BIA, "comunicados");
  assert.deepEqual(bia.comunicados.map((c) => c.titulo), ["Recesso"]);
});

test("comunicados: validação, permissão e sessão", async () => {
  await cenario();
  assert.equal((await daEquipe({ acao: "publicar-comunicado", titulo: "x", texto: "y", publico: "todos" })).status, 422);
  assert.equal((await daEquipe({ acao: "publicar-comunicado", titulo: "Título ok", texto: "Texto ok aqui", publico: "../etc" })).status, 422);
  assert.equal((await daEquipe({ acao: "publicar-comunicado", titulo: "Título ok", texto: "Texto ok aqui", publico: "todos" }, [])).status, 403);
  assert.equal((await comunicacao(req("/api/portal/comunicacao?item=comunicados"))).status, 401);
});

test("suporte: aluno abre chamado, equipe responde, aluno vê a resposta; outro aluno não vê", async () => {
  await cenario();
  const r = await chamar(ANA, { acao: "suporte", assunto: "Certificado", mensagem: "Não encontro o meu certificado." });
  assert.equal(r.status, 200);
  const lista = await (await painel(req("/api/gestao/portal?item=suporte"), equipe(["secretaria"]))).json();
  assert.equal(lista.chamados.length, 1);
  assert.equal(lista.chamados[0].nome, ANA.nome);
  assert.equal(JSON.stringify(lista).includes(ANA.cpf), false);
  assert.equal(JSON.stringify(lista).includes(ANA.email), false);
  assert.equal((await daEquipe({ acao: "responder-suporte", id: lista.chamados[0].id, resposta: "Já está na aba Certificados." })).status, 200);
  const meus = await lerAluno(ANA, "suporte");
  assert.equal(meus.chamados[0].estado, "respondido");
  assert.equal(meus.chamados[0].resposta, "Já está na aba Certificados.");
  assert.equal("respondidoPor" in meus.chamados[0], false);
  assert.equal((await lerAluno(BIA, "suporte")).chamados.length, 0);
});

test("suporte: validação, origem, limite de 5 por hora e aviso por e-mail só com SUPORTE_EMAIL", async () => {
  await cenario();
  assert.equal((await chamar(ANA, { acao: "suporte", assunto: "a", mensagem: "curta" })).status, 422);
  assert.equal((await chamar(ANA, { acao: "suporte", assunto: "Assunto", mensagem: "Mensagem longa o bastante." }, "https://site-falso.example")).status, 403);
  await chamar(ANA, { acao: "suporte", assunto: "Primeiro", mensagem: "Mensagem longa o bastante." });
  assert.equal(mensagens.length, 0, "sem SUPORTE_EMAIL nenhum e-mail sai");
  process.env.SUPORTE_EMAIL = "secretaria@walkerconsultoria.test";
  await chamar(ANA, { acao: "suporte", assunto: "Segundo", mensagem: "Mensagem longa o bastante." });
  assert.equal(mensagens.length, 1);
  assert.equal(mensagens[0].para, "secretaria@walkerconsultoria.test");
  assert.equal(mensagens[0].texto.includes(ANA.cpf), false);
  for (let i = 0; i < 3; i++) await chamar(ANA, { acao: "suporte", assunto: `Outro ${i}`, mensagem: "Mensagem longa o bastante." });
  assert.equal((await chamar(ANA, { acao: "suporte", assunto: "Sexto", mensagem: "Mensagem longa o bastante." })).status, 429);
  assert.equal((await daEquipe({ acao: "responder-suporte", id: "../x", resposta: "oi" })).status, 400);
});

test("alerta: falha no processamento manda e-mail só com ALERTA_EMAIL e sem dados pessoais", async () => {
  const bruto = JSON.stringify({ order_id: "PED-AL", order_status: "paid", webhook_event_type: "order_approved",
    Customer: { email: ANA.email, CPF: ANA.cpf, full_name: ANA.nome }, Product: { product_name: "Novo Marco Regulatório na Prática", product_id: "p" } });
  const sig = createHmac("sha1", AMBIENTE.KIWIFY_TOKEN).update(bruto).digest("hex");
  process.env.AVA_SEGREDO = "errado";
  await webhook(req(`/api/kiwify?signature=${sig}`, { metodo: "POST", corpo: bruto }));
  assert.equal(mensagens.length, 0);
  process.env.ALERTA_EMAIL = "equipe@walkerconsultoria.test";
  await webhook(req(`/api/kiwify?signature=${sig}`, { metodo: "POST", corpo: bruto }));
  assert.equal(mensagens.length, 1);
  assert.match(mensagens[0].texto, /PED-AL/);
  assert.equal(mensagens[0].texto.includes(ANA.email) || mensagens[0].texto.includes(ANA.cpf), false);
});

test("indicadores de uso: contagens dos últimos 30 dias, sem dados pessoais", async () => {
  await cenario();
  await cookieDe(ANA); await cookieDe(BIA);
  await chamar(ANA, { acao: "suporte", assunto: "Dúvida", mensagem: "Mensagem longa o bastante." });
  const r = await (await painel(req("/api/gestao/portal?item=uso"), equipe(["secretaria"]))).json();
  assert.equal(r.dias, 30);
  assert.equal(r.sessoesCriadas >= 2, true);
  assert.equal(r.chamadosAbertos, 1);
  assert.equal(r.provasEnviadas, 0);
  assert.equal(JSON.stringify(r).includes(ANA.email), false);
});
