// Provas do Portal do Aluno: banco de questões, sorteio, tentativas, tempo, salvamento e envio.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { AMBIENTE, mensagens, DIR_AVA } from "./ambiente.mjs";
import { limparLojas } from "./fake-blobs.mjs";

const { getStore } = await import("@netlify/blobs");
const { default: dados } = await import("../../netlify/functions/dados.mjs");
const { default: provasEp } = await import("../../netlify/functions/portal-provas.mjs");
const { default: questoesEp } = await import("../../netlify/functions/portal-admin-questoes.mjs");
const { armazenamento, criarSessao } = await import("../../netlify/lib/portal-lib.mjs");
const { chaveAluno } = await import("../../netlify/lib/cert-lib.mjs");
const { iniciar, enviar, responder } = await import("../../netlify/lib/portal-provas.mjs");
const { dadosAcademicos } = await import("../../netlify/lib/portal-academico.mjs");

const ORIGEM = "https://walkerconsultoria.com.br";
const ANA = { nome: "Ana Aluna Teste", email: "ana@exemplo.com", cpf: "52998224725" };
const BIA = { nome: "Bia Outra Aluna", email: "bia@exemplo.com", cpf: "11144477735" };

beforeEach(() => {
  limparLojas();
  mensagens.length = 0;
  process.env.PORTAL_SEGREDO = AMBIENTE.PORTAL_SEGREDO;
  process.env.PORTAL_ADMIN_SEGREDO = AMBIENTE.PORTAL_ADMIN_SEGREDO;
  process.env.CERT_SALT = AMBIENTE.CERT_SALT;
});

const contexto = (email, roles) => ({ clientContext: { user: { email, app_metadata: { roles } } } });
const admin = () => contexto("dono@walkerconsultoria.test", ["proprietario"]);
function req(caminho, { metodo = "GET", corpo, cookie, origem, cabecalhos = {} } = {}) {
  const h = new Headers({ "x-nf-client-connection-ip": "10.8.0.1", ...cabecalhos });
  if (corpo !== undefined) h.set("content-type", "application/json");
  if (cookie) h.set("cookie", cookie);
  if (origem) h.set("origin", origem);
  return new Request(`https://walkerconsultoria.com.br${caminho}`, { method: metodo, headers: h, body: corpo === undefined ? undefined : JSON.stringify(corpo) });
}
const operar = async (corpo) => {
  const r = await dados(req("/api/dados", { metodo: "POST", corpo }), admin());
  assert.equal(r.status, 200, await r.clone().text());
};

function questoes(n = { facil: 6, intermediaria: 6, dificil: 3 }) {
  const lista = [];
  for (const [nivel, qtd] of Object.entries(n)) {
    for (let i = 0; i < qtd; i++) {
      lista.push({ id: `${nivel}-${i}`, dificuldade: nivel, enunciado: `Questão ${nivel} número ${i}`,
        alternativas: [{ texto: "certa", correta: true }, { texto: "errada 1" }, { texto: "errada 2" }, { texto: "errada 3" }] });
    }
  }
  return lista;
}
const cadastrarBanco = (lista = questoes(), disciplina = "d1") => questoesEp(req(`/api/portal/admin/questoes?curso=curso1&disciplina=${disciplina}`, {
  metodo: "PUT", corpo: { questoes: lista }, cabecalhos: { authorization: `Bearer ${AMBIENTE.PORTAL_ADMIN_SEGREDO}` },
}));

async function cenario({ banco = true } = {}) {
  await operar({ op: "set", col: "cursos", id: "curso1", data: { nome: "Gestão Educacional", nivel: "Curso livre",
    disciplinas: [{ id: "d1", nome: "Planejamento", ch: 40 }, { id: "d2", nome: "Regulação", ch: 20 }] } });
  await operar({ op: "set", col: "alunos", id: "alunoana", data: { nome: ANA.nome, cursoId: "curso1", periodo: 1, status: "Ativo", email: ANA.email, cpf: ANA.cpf } });
  await operar({ op: "set", col: "alunos", id: "alunobia", data: { nome: BIA.nome, cursoId: "curso1", periodo: 1, status: "Ativo", email: BIA.email, cpf: BIA.cpf } });
  await operar({ op: "set", col: "matriculas", id: "mana1", data: { alunoId: "alunoana", disciplinaId: "d1", periodoLetivo: "2026.1", situacao: "Cursando" } });
  await operar({ op: "set", col: "matriculas", id: "mana2", data: { alunoId: "alunoana", disciplinaId: "d2", periodoLetivo: "2026.1", situacao: "Aprovado", nota: 9 } });
  await operar({ op: "set", col: "matriculas", id: "mbia1", data: { alunoId: "alunobia", disciplinaId: "d1", periodoLetivo: "2026.1", situacao: "Cursando" } });
  if (banco) assert.equal((await cadastrarBanco()).status, 200);
}
const cookieDe = async (p) => `portal_sessao=${await criarSessao(armazenamento(), chaveAluno(p.email, p.cpf), AMBIENTE.PORTAL_SEGREDO)}`;
const post = async (p, corpo, origem = ORIGEM) => provasEp(req("/api/portal/provas", { metodo: "POST", corpo, origem, cookie: await cookieDe(p) }));
const lista = async (p) => (await provasEp(req("/api/portal/provas", { cookie: await cookieDe(p) }))).json();
const comecar = async (p = ANA, alunoId = "alunoana") => (await post(p, { acao: "iniciar", matricula: alunoId, disciplina: "d1" })).json();

test("sincronia: a cópia do motor de prova bate com o registro e com o sga-ava", () => {
  const dir = new URL("../../netlify/lib/sga-ava/", import.meta.url);
  const origem = JSON.parse(readFileSync(new URL("ORIGEM.json", dir), "utf8"));
  const local = readFileSync(new URL("prova.mjs", dir));
  assert.equal(createHash("sha256").update(local).digest("hex"), origem.arquivos["prova.mjs"].sha256, "cópia editada à mão: rode scripts/sincronizar-sga-ava.mjs");
  if (DIR_AVA && existsSync(join(DIR_AVA, "src/prova.mjs"))) {
    assert.equal(readFileSync(join(DIR_AVA, "src/prova.mjs")).toString(), local.toString(), "o sga-ava mudou: rode scripts/sincronizar-sga-ava.mjs");
  }
});

test("admin: cadastro de questões exige a chave e valida cada questão", async () => {
  await cenario({ banco: false });
  const semChave = await questoesEp(req("/api/portal/admin/questoes?curso=curso1&disciplina=d1", { metodo: "PUT", corpo: { questoes: questoes() } }));
  assert.equal(semChave.status, 401);
  const ruim = questoes({ facil: 1 });
  ruim[0].alternativas.forEach((a) => (a.correta = true));
  assert.equal((await cadastrarBanco(ruim)).status, 422);
  assert.equal((await cadastrarBanco()).status, 200);
  const resumo = await (await questoesEp(req("/api/portal/admin/questoes?curso=curso1&disciplina=d1", { cabecalhos: { authorization: `Bearer ${AMBIENTE.PORTAL_ADMIN_SEGREDO}` } }))).json();
  assert.deepEqual(resumo.porNivel, { facil: 6, intermediaria: 6, dificil: 3 });
  assert.equal(resumo.pronta, true);
});

test("lista: só disciplinas em curso com banco pronto; aprovada não aparece", async () => {
  await cenario();
  const c = await lista(ANA);
  assert.equal(c.provas.length, 1);
  assert.equal(c.provas[0].disciplina, "d1");
  assert.equal(c.provas[0].questoes, 10);
  assert.equal(c.provas[0].tentativasMax, 3);
});

test("lista: sem banco suficiente a prova não aparece e não pode ser iniciada (409)", async () => {
  await cenario({ banco: false });
  await cadastrarBanco(questoes({ facil: 2, intermediaria: 2, dificil: 1 }));
  assert.equal((await lista(ANA)).provas.length, 0);
  assert.equal((await post(ANA, { acao: "iniciar", matricula: "alunoana", disciplina: "d1" })).status, 409);
});

test("iniciar: 10 questões 4-4-2, sem gabarito e sem dificuldade para o aluno", async () => {
  await cenario();
  const r = await comecar();
  assert.equal(r.ok, true);
  assert.equal(r.prova.questoes.length, 10);
  const texto = JSON.stringify(r);
  assert.equal(texto.includes("correta"), false);
  assert.equal(texto.includes("dificuldade"), false);
  assert.ok(Date.parse(r.prova.expiraEm) - Date.parse(r.prova.iniciadaEm) === 60 * 60000);
});

test("queda de conexão: iniciar de novo devolve a mesma prova com as respostas salvas", async () => {
  await cenario();
  const p1 = await comecar();
  const q = p1.prova.questoes[0];
  assert.equal((await post(ANA, { acao: "responder", matricula: "alunoana", disciplina: "d1", provaId: p1.prova.provaId, questao: q.id, resposta: q.alternativas[1].chave })).status, 200);
  const p2 = await comecar();
  assert.equal(p2.retomada, true);
  assert.equal(p2.prova.provaId, p1.prova.provaId);
  assert.deepEqual(p2.prova.respostas, { [q.id]: q.alternativas[1].chave });
  assert.equal((await lista(ANA)).provas[0].tentativasUsadas, 1, "retomar não gasta tentativa");
});

test("duplicidade: dois inícios simultâneos geram uma só tentativa", async () => {
  await cenario();
  const [a, b] = await Promise.all([comecar(), comecar()]);
  assert.equal(a.prova.provaId, b.prova.provaId);
  const { blobs } = await getStore({ name: "provas" }).list({ prefix: "tentativa/" });
  assert.equal(blobs.length, 1);
});

test("enviar: corrige pelo snapshot (tudo certo = 6) e é idempotente", async () => {
  await cenario();
  const p = await comecar();
  const s = getStore({ name: "provas" });
  const { blobs } = await s.list({ prefix: "tentativa/" });
  const snap = (await s.get(blobs[0].key, { type: "json" })).snapshot;
  for (const q of snap.questoes) {
    const certa = q.alternativas.find((a) => a.correta).chave;
    await post(ANA, { acao: "responder", matricula: "alunoana", disciplina: "d1", provaId: p.prova.provaId, questao: q.id, resposta: certa });
  }
  const r1 = await (await post(ANA, { acao: "enviar", matricula: "alunoana", disciplina: "d1", provaId: p.prova.provaId })).json();
  assert.deepEqual(r1.resultado, { acertos: 10, total: 10, nota: 6 });
  const r2 = await (await post(ANA, { acao: "enviar", matricula: "alunoana", disciplina: "d1", provaId: p.prova.provaId })).json();
  assert.equal(r2.enviadaEm, r1.enviadaEm, "reenvio não corrige de novo");
  const q = p.prova.questoes[0];
  const depois = await post(ANA, { acao: "responder", matricula: "alunoana", disciplina: "d1", provaId: p.prova.provaId, questao: q.id, resposta: q.alternativas[0].chave });
  assert.equal(depois.status, 409, "prova enviada não aceita resposta");
  assert.equal((await lista(ANA)).provas[0].melhorNota, 6);
});

test("tempo: depois do prazo a prova fecha com as respostas salvas e não aceita mais respostas", async () => {
  await cenario();
  assert.equal(await dadosAcademicos(getStore({ name: "sistema" }), "x"), null, "RA inválido não monta dados");
  const s = getStore({ name: "provas" });
  const ac = await dadosAcademicos(getStore({ name: "sistema" }), await raDe(ANA));
  const agora = Date.now();
  const p = await iniciar(s, ac, { matricula: "alunoana", disciplina: "d1" }, agora);
  const q = p.prova.questoes[0];
  await responder(s, ac, { matricula: "alunoana", disciplina: "d1", provaId: p.prova.provaId, questao: q.id, resposta: q.alternativas[0].chave }, agora + 1000);
  const tarde = await responder(s, ac, { matricula: "alunoana", disciplina: "d1", provaId: p.prova.provaId, questao: q.id, resposta: q.alternativas[1].chave }, agora + 61 * 60000);
  assert.equal(tarde.status, 409);
  assert.equal(tarde.resultado.total, 10);
  const r = await enviar(s, ac, { matricula: "alunoana", disciplina: "d1", provaId: p.prova.provaId }, agora + 62 * 60000);
  assert.equal(r.motivo, "tempo esgotado");
});

test("tentativas: no máximo 3; a quarta é recusada", async () => {
  await cenario();
  for (let i = 0; i < 3; i++) {
    const p = await comecar();
    assert.equal(p.ok, true, `tentativa ${i + 1}`);
    await post(ANA, { acao: "enviar", matricula: "alunoana", disciplina: "d1", provaId: p.prova.provaId });
  }
  const quarta = await post(ANA, { acao: "iniciar", matricula: "alunoana", disciplina: "d1" });
  assert.equal(quarta.status, 409);
});

test("isolamento: a aluna não inicia nem responde prova pela matrícula de outra pessoa", async () => {
  await cenario();
  assert.equal((await post(ANA, { acao: "iniciar", matricula: "alunobia", disciplina: "d1" })).status, 404);
  const pBia = await comecar(BIA, "alunobia");
  const q = pBia.prova.questoes[0];
  const r = await post(ANA, { acao: "responder", matricula: "alunobia", disciplina: "d1", provaId: pBia.prova.provaId, questao: q.id, resposta: q.alternativas[0].chave });
  assert.equal(r.status, 404);
});

test("regras: disciplina aprovada não tem prova (403); resposta fora das alternativas (400); origem de fora (403); sem sessão (401)", async () => {
  await cenario();
  assert.equal((await post(ANA, { acao: "iniciar", matricula: "alunoana", disciplina: "d2" })).status, 403);
  const p = await comecar();
  const q = p.prova.questoes[0];
  assert.equal((await post(ANA, { acao: "responder", matricula: "alunoana", disciplina: "d1", provaId: p.prova.provaId, questao: q.id, resposta: "Z" })).status, 400);
  assert.equal((await post(ANA, { acao: "iniciar", matricula: "alunoana", disciplina: "d1" }, "https://site-falso.example")).status, 403);
  assert.equal((await provasEp(req("/api/portal/provas"))).status, 401);
});

test("a prova não altera a nota final na Gestão", async () => {
  await cenario();
  const antes = await getStore({ name: "sistema" }).get("matriculas/mana1", { type: "json" });
  const p = await comecar();
  await post(ANA, { acao: "enviar", matricula: "alunoana", disciplina: "d1", provaId: p.prova.provaId });
  const depois = await getStore({ name: "sistema" }).get("matriculas/mana1", { type: "json" });
  assert.deepEqual(depois, antes);
});

async function raDe(p) {
  const { buscarRaDaIdentidade, lojaIdentidades } = await import("../../netlify/lib/ra.mjs");
  return buscarRaDaIdentidade(lojaIdentidades(), chaveAluno(p.email, p.cpf));
}
