// Pessoa com vários cursos: um RA, várias matrículas, histórico próprio por matrícula,
// isolamento de dados, cópia de segurança, alteração cadastral e migração das pessoas.
// Rodar com: node --test tests/http/pessoas.test.mjs
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { AMBIENTE, mensagens } from "./ambiente.mjs";
import { limparLojas } from "./fake-blobs.mjs";

const { getStore } = await import("@netlify/blobs");
const { chaveAluno } = await import("../../netlify/lib/cert-lib.mjs");
const ra = await import("../../netlify/lib/ra.mjs");
const vinc = await import("../../netlify/lib/vinculo-academico.mjs");
const { montarEstado, restaurar } = await import("../../netlify/lib/backup-lib.mjs");
const { COLECOES_APAGAVEIS } = await import("../../netlify/lib/exclusao-total.mjs");
const { preencherPessoas } = await import("../../netlify/lib/migracao-ra.mjs");
const { default: dados } = await import("../../netlify/functions/dados.mjs");
const { default: webhook } = await import("../../netlify/functions/kiwify-webhook.mjs");
const { default: codigo } = await import("../../netlify/functions/portal-codigo.mjs");
const { default: entrar } = await import("../../netlify/functions/portal-entrar.mjs");
const { default: sessao } = await import("../../netlify/functions/portal-sessao.mjs");
const { default: alterarEp } = await import("../../netlify/functions/admin-alterar-identidade.mjs");

const ORIGEM = "https://walkerconsultoria.com.br";
const ANA = { nome: "Ana Aluna", email: "ana@exemplo.com", cpf: "52998224725" };
const BIA = { nome: "Bia Aluna", email: "bia@exemplo.com", cpf: "11144477735" };
const NOVO_EMAIL = "ana.nova@exemplo.com";

beforeEach(() => {
  limparLojas();
  mensagens.length = 0;
  process.env.PORTAL_SEGREDO = AMBIENTE.PORTAL_SEGREDO;
  process.env.KIWIFY_TOKEN = AMBIENTE.KIWIFY_TOKEN;
  process.env.CERT_SALT = AMBIENTE.CERT_SALT;
});

const sistema = () => getStore({ name: "sistema", consistency: "strong" });
const identidades = () => ra.lojaIdentidades();
const portal = () => getStore({ name: "portal", consistency: "strong" });

function req(caminho, { metodo = "GET", corpo, cookie, origem, ip = "10.3.0.1" } = {}) {
  const h = new Headers({ "x-nf-client-connection-ip": ip });
  if (corpo !== undefined) h.set("content-type", "application/json");
  if (cookie) h.set("cookie", cookie);
  if (origem) h.set("origin", origem);
  const body = corpo === undefined ? undefined : typeof corpo === "string" ? corpo : JSON.stringify(corpo);
  return new Request(`https://walkerconsultoria.com.br${caminho}`, { method: metodo, headers: h, body });
}
const contexto = (email, roles) => ({ clientContext: { user: { email, app_metadata: { roles } } } });
const admin = () => contexto("dono@walkerconsultoria.test", ["proprietario"]);
const operar = (corpo, ctx = admin()) => dados(req("/api/dados", { metodo: "POST", corpo }), ctx);

async function curso(id, nivel = "Graduação") {
  const r = await operar({ op: "set", col: "cursos", id, data: {
    nome: `Curso ${id}`, nivel, disciplinas: [{ id: `d-${id}`, nome: "Disciplina", ch: 10 }],
  } });
  assert.equal(r.status, 200);
}
// Matrícula de curso. Devolve a resposta para os testes que esperam erro.
const matriculaCurso = (id, pessoa, cursoId, extra = {}) => operar({ op: "set", col: "alunos", id, data: {
  nome: pessoa.nome, matricula: `M-${id}`, cursoId, periodo: 1, status: "Ativo",
  email: pessoa.email, cpf: pessoa.cpf, ...extra,
} });
async function aluno(id, pessoa, cursoId, extra) {
  const r = await matriculaCurso(id, pessoa, cursoId, extra);
  assert.equal(r.status, 200, `matrícula: ${await r.clone().text()}`);
}
// Matrícula em disciplina (notas): exigida, junto com a matrícula de curso Ativo, para o acesso de graduação
const cursando = (id, alunoId, cursoId) => operar({ op: "set", col: "matriculas", id, data: {
  alunoId, disciplinaId: `d-${cursoId}`, periodoLetivo: "2026.1", situacao: "Cursando",
} });
const hashDe = (p) => chaveAluno(p.email, p.cpf);
const raDeMatricula = async (id) => (await sistema().get(`alunos/${id}`, { type: "json" })).ra;
const historicoDe = async (id) => (await sistema().get(`alunos/${id}`, { type: "json" })).historico;

async function comprar(pessoa, pedido) {
  const corpo = JSON.stringify({
    order_id: pedido, order_status: "paid", webhook_event_type: "order_approved",
    Customer: { email: pessoa.email, CPF: pessoa.cpf, full_name: pessoa.nome },
    Product: { product_name: "Novo Marco Regulatório na Prática", product_id: "p" },
  });
  const sig = createHmac("sha1", AMBIENTE.KIWIFY_TOKEN).update(corpo).digest("hex");
  const r = await webhook(req(`/api/kiwify?signature=${sig}`, { metodo: "POST", corpo, ip: "10.3.0.9" }));
  assert.equal(r.status, 200);
}
const ultimoCodigo = (i = mensagens.length - 1) => mensagens[i].texto.match(/é (\d{6})\./)[1];
async function entrarCom(identificador, hash) {
  await portal().delete(`codigos-pedidos/${hash}`);
  const antes = mensagens.length;
  await codigo(req("/api/portal/codigo", { metodo: "POST", corpo: { identificador }, origem: ORIGEM }));
  if (mensagens.length === antes) return null;
  const r = await entrar(req("/api/portal/entrar", { metodo: "POST", corpo: { identificador, codigo: ultimoCodigo() }, origem: ORIGEM }));
  return r.status === 200 ? (r.headers.get("set-cookie") || "").split(";")[0] : null;
}

// ---------- uma pessoa, um RA, várias matrículas ----------

test("uma pessoa em três cursos: um único RA, uma pessoa, três matrículas", async () => {
  await curso("tstcursoa"); await curso("tstcursob"); await curso("tstcursoc");
  await aluno("tstmata", ANA, "tstcursoa");
  await aluno("tstmatb", ANA, "tstcursob");
  await aluno("tstmatc", ANA, "tstcursoc");
  const ras = [await raDeMatricula("tstmata"), await raDeMatricula("tstmatb"), await raDeMatricula("tstmatc")];
  assert.equal(new Set(ras).size, 1, "um único RA");
  assert.match(ras[0], /^\d{8}$/);
  const { blobs } = await sistema().list({ prefix: "pessoas/" });
  assert.equal(blobs.length, 1, "uma pessoa");
  assert.equal(blobs[0].key, `pessoas/${ras[0]}`);
  assert.equal((await identidades().get(`id/${hashDe(ANA)}`, { type: "json" })).ra, ras[0]);
});

test("a mesma pessoa não pode ter duas matrículas no mesmo curso", async () => {
  await curso("tstcursod");
  await aluno("tstmatd", ANA, "tstcursod");
  const r = await matriculaCurso("tstmate", ANA, "tstcursod");
  assert.equal(r.status, 409);
});

test("histórico é próprio de cada matrícula: mudar uma não altera a outra", async () => {
  await curso("tstcursoe"); await curso("tstcursof");
  await aluno("tstmate1", ANA, "tstcursoe");
  await aluno("tstmatf1", ANA, "tstcursof");
  const antesB = await historicoDe("tstmatf1");
  await operar({ op: "update", col: "alunos", id: "tstmate1", data: { status: "Trancado" } });
  const histA = await historicoDe("tstmate1");
  assert.ok(histA.some((e) => e.campo === "status" && e.de === "Ativo" && e.para === "Trancado"));
  assert.deepEqual(await historicoDe("tstmatf1"), antesB, "histórico da outra matrícula intacto");
  assert.equal((await sistema().get("alunos/tstmatf1", { type: "json" })).status, "Ativo");
});

test("remover uma matrícula mantém a outra e a pessoa com o mesmo RA", async () => {
  await curso("tstcursog"); await curso("tstcursoh");
  await aluno("tstmatg1", ANA, "tstcursog");
  await aluno("tstmath1", ANA, "tstcursoh");
  const raAna = await raDeMatricula("tstmatg1");
  await operar({ op: "delete", col: "alunos", id: "tstmatg1" });
  assert.equal(await sistema().get("alunos/tstmath1", { type: "json" }).then((x) => x.ra), raAna);
  assert.ok(await sistema().get(`pessoas/${raAna}`, { type: "json" }), "pessoa permanece");
});

test("nome corrigido em uma matrícula vale para a pessoa e para todas as matrículas dela", async () => {
  await curso("tstcursoi"); await curso("tstcursoj");
  await aluno("tstmati1", ANA, "tstcursoi");
  await aluno("tstmatj1", ANA, "tstcursoj");
  const raAna = await raDeMatricula("tstmati1");
  // Edição explícita da pessoa (não pela matrícula): propaga às matrículas dela
  const r = await operar({ op: "editar", col: "pessoas", id: raAna, data: { nome: "Ana Corrigida" } });
  assert.equal(r.status, 200, await r.clone().text());
  assert.equal((await sistema().get(`pessoas/${raAna}`, { type: "json" })).nome, "Ana Corrigida");
  assert.equal((await sistema().get("alunos/tstmatj1", { type: "json" })).nome, "Ana Corrigida");
  assert.equal((await sistema().get("alunos/tstmati1", { type: "json" })).nome, "Ana Corrigida");
});

test("e-mail e CPF não mudam por cadastro de matrícula (exige procedimento de alteração)", async () => {
  await curso("tstcursok");
  await aluno("tstmatk1", ANA, "tstcursok");
  const r = await operar({ op: "update", col: "alunos", id: "tstmatk1", data: { email: NOVO_EMAIL } });
  assert.equal(r.status, 409);
  assert.match(await r.text(), /alteração cadastral/);
  assert.equal((await sistema().get("alunos/tstmatk1", { type: "json" })).email, ANA.email);
});

test("CPF já ligado a outro e-mail não cria segunda pessoa", async () => {
  await curso("tstcursol");
  await aluno("tstmatl1", ANA, "tstcursol");
  const r = await matriculaCurso("tstmatl2", { ...ANA, email: "outra@exemplo.com" }, "tstcursol");
  assert.equal(r.status, 409);
  const { blobs } = await sistema().list({ prefix: "pessoas/" });
  assert.equal(blobs.length, 1);
});

// ---------- acesso e isolamento ----------

test("graduação com duas matrículas: basta uma ativa; sem nenhuma ativa, o acesso acaba", async () => {
  await curso("tstcursom"); await curso("tstcursn");
  await aluno("tstmatm1", ANA, "tstcursom");
  await aluno("tstmatn1", ANA, "tstcursn");
  await cursando("tstdisc1", "tstmatm1", "tstcursom");
  await cursando("tstdisc2", "tstmatn1", "tstcursn");
  await operar({ op: "update", col: "alunos", id: "tstmatm1", data: { status: "Trancado" } });
  assert.ok(await entrarCom(ANA.email, hashDe(ANA)), "uma matrícula ativa libera");
  await operar({ op: "update", col: "alunos", id: "tstmatn1", data: { status: "Desligado" } });
  assert.equal(await entrarCom(ANA.email, hashDe(ANA)), null, "nenhuma matrícula ativa");
});

test("isolamento: a sessão de uma pessoa não mostra os dados de outra", async () => {
  await curso("tstcurso1");
  await aluno("tstmatp1", ANA, "tstcurso1");
  await aluno("tstmatq1", BIA, "tstcurso1");
  const raBia = await raDeMatricula("tstmatq1");
  const cookie = await entrarCom(ANA.email, hashDe(ANA));
  const corpo = await (await sessao(req("/api/portal/sessao", { cookie }))).json();
  assert.notEqual(corpo.ra, raBia);
  assert.equal(JSON.stringify(corpo).includes(BIA.email), false);
  assert.equal(JSON.stringify(corpo).includes(BIA.cpf), false);
});

test("compra no portal e vínculo de graduação usam o mesmo RA da pessoa", async () => {
  await curso("tstcursor");
  await aluno("tstmatr1", ANA, "tstcursor");
  await cursando("tstdisc3", "tstmatr1", "tstcursor");
  await comprar(ANA, "PED-P1");
  const raAna = await raDeMatricula("tstmatr1");
  assert.equal((await portal().get(`matriculas/${hashDe(ANA)}/novo-marco`, { type: "json" })).ra, raAna);
  const cookie = await entrarCom(ANA.email, hashDe(ANA));
  const s = await (await sessao(req("/api/portal/sessao", { cookie }))).json();
  assert.equal(s.ra, raAna);
  assert.deepEqual(s.acessos.cursosLivres, ["novo-marco"]);
  assert.equal(s.acessos.graduacao, true);
});

// ---------- cópia de segurança e exclusão ----------

test("cópia de segurança inclui as pessoas; restauração as devolve e reconstrói o índice", async () => {
  await curso("tstcurso2");
  await aluno("tstmats1", ANA, "tstcurso2");
  const estado = await montarEstado(sistema());
  assert.ok(Object.keys(estado.pessoas).length >= 1, "pessoas na cópia");
  const destino = getStore({ name: "teste-restauracao", consistency: "strong" });
  const contagem = await restaurar(estado, destino, { nomeDestino: "teste-restauracao" });
  assert.ok(contagem.pessoas >= 1 || Object.keys(estado.pessoas).length >= 1);
  const { blobs } = await destino.list({ prefix: "pessoas/" });
  assert.equal(blobs.length, Object.keys(estado.pessoas).length);
  assert.equal(await destino.get("indice/pronto", { type: "json" }) !== null, true);
});

test("exclusão total apaga pessoas e índice, além de alunos, matrículas e cursos", () => {
  for (const c of ["cursos", "pessoas", "alunos", "matriculas", "indice"]) assert.ok(COLECOES_APAGAVEIS.includes(c), c);
});

// ---------- alteração cadastral e migração ----------

test("alteração cadastral atualiza a pessoa e todas as matrículas dela", async () => {
  await curso("tstcursos"); await curso("tstcursot");
  await aluno("tstmats2", ANA, "tstcursos");
  await aluno("tstmatt2", ANA, "tstcursot");
  const raAna = await raDeMatricula("tstmats2");
  const alterar = (corpo) => alterarEp(req("/api/admin/alterar-identidade", { metodo: "POST", corpo }), admin());
  assert.equal((await alterar({ ra: raAna, novoEmail: NOVO_EMAIL, novoCpf: ANA.cpf, etapa: "planejar" })).status, 200);
  const [codAtual, codNovo] = [0, 1].map((i) => ultimoCodigo(mensagens.length - 2 + i));
  assert.equal((await alterar({ ra: raAna, novoEmail: NOVO_EMAIL, novoCpf: ANA.cpf, etapa: "aplicar", codigoAtual: codAtual, codigoNovo: codNovo })).status, 200);
  assert.equal((await sistema().get(`pessoas/${raAna}`, { type: "json" })).email, NOVO_EMAIL);
  assert.equal((await sistema().get("alunos/tstmatt2", { type: "json" })).email, NOVO_EMAIL);
  assert.equal((await sistema().get("alunos/tstmats2", { type: "json" })).ra, raAna, "RA mantido");
});

test("migração das pessoas: simulação não grava; aplicação cria a pessoa de matrícula antiga", async () => {
  await sistema().setJSON("alunos/tstantigo", { nome: BIA.nome, matricula: "A1", cursoId: "x", periodo: 1, status: "Ativo", email: BIA.email, cpf: BIA.cpf, ra: "00000123" });
  const simulacao = await preencherPessoas({ sistema: sistema(), aplicar: false });
  assert.equal(simulacao.semPessoa, 1);
  assert.equal(await sistema().get("pessoas/00000123", { type: "json" }), null);
  const aplicado = await preencherPessoas({ sistema: sistema(), aplicar: true });
  assert.equal(aplicado.criadas, 1);
  assert.equal((await sistema().get("pessoas/00000123", { type: "json" })).email, BIA.email);
  assert.equal((await sistema().get("alunos/tstantigo", { type: "json" })).pessoaId, "00000123");
});

// ---------- tela da Gestão: matrícula sem código informado ----------

test("cadastro sem código de matrícula: o servidor gera (1º curso = RA; demais = RA-2, RA-3)", async () => {
  await curso("tstcursou"); await curso("tstcursov"); await curso("tstcursow");
  for (const [id, c] of [["tstmatu1", "tstcursou"], ["tstmatv1", "tstcursov"], ["tstmatw1", "tstcursow"]]) {
    const r = await operar({ op: "set", col: "alunos", id, data: { nome: ANA.nome, cursoId: c, periodo: 1, status: "Ativo", email: ANA.email, cpf: ANA.cpf } });
    assert.equal(r.status, 200, await r.clone().text());
  }
  const ra0 = await raDeMatricula("tstmatu1");
  const codigos = ["tstmatu1", "tstmatv1", "tstmatw1"].map(async (id) => (await sistema().get(`alunos/${id}`, { type: "json" })).matricula);
  const [c1, c2, c3] = await Promise.all(codigos);
  assert.equal(c1, ra0);
  assert.equal(c2, `${ra0}-2`);
  assert.equal(c3, `${ra0}-3`);
  assert.equal(new Set([c1, c2, c3]).size, 3, "códigos distintos");
});

test("tela: a nova matrícula de uma pessoa já cadastrada nunca gera outro RA", async () => {
  await curso("tstcursox"); await curso("tstcursoy");
  await operar({ op: "set", col: "alunos", id: "tstmatx1", data: { nome: BIA.nome, cursoId: "tstcursox", periodo: 1, status: "Ativo", email: BIA.email, cpf: BIA.cpf } });
  const raBia = await raDeMatricula("tstmatx1");
  await operar({ op: "set", col: "alunos", id: "tstmaty1", data: { nome: BIA.nome, cursoId: "tstcursoy", periodo: 1, status: "Ativo", email: BIA.email, cpf: BIA.cpf } });
  assert.equal(await raDeMatricula("tstmaty1"), raBia);
  const { blobs } = await sistema().list({ prefix: "pessoas/" });
  assert.equal(blobs.filter((b) => b.key.endsWith(raBia)).length, 1);
});
