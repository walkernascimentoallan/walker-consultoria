// Portal do Aluno: dados acadêmicos lidos da Gestão (disciplinas, notas, histórico, declaração, certificados).
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { AMBIENTE, mensagens } from "./ambiente.mjs";
import { limparLojas } from "./fake-blobs.mjs";

const { getStore } = await import("@netlify/blobs");
const { default: dados } = await import("../../netlify/functions/dados.mjs");
const { default: academico } = await import("../../netlify/functions/portal-academico.mjs");
const { default: verificar } = await import("../../netlify/functions/verificar.mjs");
const { armazenamento, criarSessao } = await import("../../netlify/lib/portal-lib.mjs");
const { chaveAluno, chaveCpf } = await import("../../netlify/lib/cert-lib.mjs");

const ORIGEM = "https://walkerconsultoria.com.br";
const ANA = { nome: "Ana Aluna Teste", email: "ana@exemplo.com", cpf: "52998224725" };
const BIA = { nome: "Bia Outra Aluna", email: "bia@exemplo.com", cpf: "11144477735" };
const SEM_CADASTRO = { email: "ninguem@exemplo.com", cpf: "12345678909" };

beforeEach(() => {
  limparLojas();
  mensagens.length = 0;
  process.env.PORTAL_SEGREDO = AMBIENTE.PORTAL_SEGREDO;
  process.env.CERT_SALT = AMBIENTE.CERT_SALT;
});

const sistema = () => getStore({ name: "sistema", consistency: "strong" });
const contexto = (email, roles) => ({ clientContext: { user: { email, app_metadata: { roles } } } });
const admin = () => contexto("dono@walkerconsultoria.test", ["proprietario"]);

function req(caminho, { metodo = "GET", corpo, cookie, origem, ip = "10.9.0.1" } = {}) {
  const h = new Headers({ "x-nf-client-connection-ip": ip });
  if (corpo !== undefined) h.set("content-type", "application/json");
  if (cookie) h.set("cookie", cookie);
  if (origem) h.set("origin", origem);
  return new Request(`https://walkerconsultoria.com.br${caminho}`, {
    method: metodo, headers: h, body: corpo === undefined ? undefined : JSON.stringify(corpo),
  });
}
const operar = async (corpo) => {
  const r = await dados(req("/api/dados", { metodo: "POST", corpo }), admin());
  assert.equal(r.status, 200, `gestão: ${await r.clone().text()}`);
  return r.json();
};

async function cenario() {
  await operar({ op: "set", col: "cursos", id: "curso1", data: {
    nome: "Gestão Educacional", nivel: "Curso livre",
    disciplinas: [{ id: "d1", nome: "Planejamento", ch: 40 }, { id: "d2", nome: "Regulação", ch: 20 }, { id: "d3", nome: "Avaliação", ch: 20 }],
  } });
  await operar({ op: "set", col: "alunos", id: "alunoana", data: { nome: ANA.nome, cursoId: "curso1", periodo: 1, status: "Ativo", email: ANA.email, cpf: ANA.cpf } });
  await operar({ op: "set", col: "alunos", id: "alunobia", data: { nome: BIA.nome, cursoId: "curso1", periodo: 1, status: "Trancado", email: BIA.email, cpf: BIA.cpf } });
  await operar({ op: "set", col: "matriculas", id: "mana1", data: { alunoId: "alunoana", disciplinaId: "d1", periodoLetivo: "2026.1", situacao: "Aprovado", nota: 8.5 } });
  await operar({ op: "set", col: "matriculas", id: "mana2", data: { alunoId: "alunoana", disciplinaId: "d2", periodoLetivo: "2026.1", situacao: "Cursando" } });
  await operar({ op: "set", col: "matriculas", id: "mbia1", data: { alunoId: "alunobia", disciplinaId: "d1", periodoLetivo: "2026.1", situacao: "Aprovado", nota: 9.9 } });
}

async function cookieDe(pessoa) {
  const valor = await criarSessao(armazenamento(), chaveAluno(pessoa.email, pessoa.cpf), AMBIENTE.PORTAL_SEGREDO);
  return `portal_sessao=${valor}`;
}
const ler = async (pessoa, sufixo = "") => academico(req(`/api/portal/academico${sufixo}`, { cookie: await cookieDe(pessoa) }));
const emitir = async (pessoa, corpo, { origem = ORIGEM } = {}) =>
  academico(req("/api/portal/academico", { metodo: "POST", corpo, origem, cookie: await cookieDe(pessoa) }));

test("acadêmico: sem sessão responde 401", async () => {
  await cenario();
  const r = await academico(req("/api/portal/academico"));
  assert.equal(r.status, 401);
});

test("acadêmico: dados da pessoa com RA, CPF e e-mail mascarados", async () => {
  await cenario();
  const r = await ler(ANA);
  assert.equal(r.status, 200);
  const c = await r.json();
  assert.match(c.ra, /^\d{8}$/);
  assert.equal(c.pessoa.nome, ANA.nome);
  assert.equal(c.pessoa.cpf, "***.***.***-25");
  assert.equal(c.pessoa.email, "an***@exemplo.com");
  const texto = JSON.stringify(c);
  assert.equal(texto.includes(ANA.cpf), false, "CPF completo não sai");
  assert.equal(texto.includes(ANA.email), false, "e-mail completo não sai");
});

test("acadêmico: disciplinas do curso com situação, nota e resumo", async () => {
  await cenario();
  const c = await (await ler(ANA)).json();
  assert.equal(c.matriculas.length, 1);
  const m = c.matriculas[0];
  assert.equal(m.curso.nome, "Gestão Educacional");
  const porNome = Object.fromEntries(m.disciplinas.map((d) => [d.nome, d]));
  assert.equal(porNome.Planejamento.situacao, "Aprovado");
  assert.equal(porNome.Planejamento.nota, 8.5);
  assert.equal(porNome["Regulação"].situacao, "Cursando");
  assert.equal(porNome["Regulação"].nota, null);
  assert.equal(porNome["Avaliação"].situacao, "Não iniciada");
  assert.deepEqual(m.resumo, { disciplinas: 3, concluidas: 1, cargaHorariaConcluida: 40, cargaHorariaTotal: 80, media: 8.5, progressaoParcial: 0 });
});

test("acadêmico: um aluno nunca vê dados de outro aluno do mesmo curso", async () => {
  await cenario();
  const texto = await (await ler(ANA)).text();
  assert.equal(texto.includes(BIA.nome), false);
  assert.equal(texto.includes("9.9"), false);
  const bia = await (await ler(BIA)).json();
  assert.equal(bia.pessoa.nome, BIA.nome);
  assert.equal(JSON.stringify(bia).includes(ANA.nome), false);
});

test("acadêmico: sessão sem RA (sem cadastro acadêmico) responde 404", async () => {
  await cenario();
  const r = await ler(SEM_CADASTRO);
  assert.equal(r.status, 404);
});

test("acadêmico: leitura não grava nada na Gestão", async () => {
  await cenario();
  const antes = [...sistema()._mapa.entries()].map(([k, v]) => k + String(v.dados || v)).sort().join("|");
  await ler(ANA);
  await ler(ANA, "?item=certificados");
  const depois = [...sistema()._mapa.entries()].map(([k, v]) => k + String(v.dados || v)).sort().join("|");
  assert.equal(depois, antes);
});

test("histórico: emitido com código verificável em /api/verificar, sem CPF nem e-mail no registro", async () => {
  await cenario();
  const r = await emitir(ANA, { documento: "historico", matricula: "alunoana" });
  assert.equal(r.status, 200);
  const doc = await r.json();
  assert.match(doc.codigo, /^[A-Z0-9]{12}$/);
  assert.equal(doc.matricula.disciplinas.length, 3);
  const v = await verificar(req(`/api/verificar?codigo=${doc.codigo}`));
  assert.equal(v.status, 200);
  const corpo = await v.json();
  assert.equal(corpo.valido, true);
  assert.equal(corpo.nome, ANA.nome);
  assert.equal(corpo.curso, "Gestão Educacional");
  const registro = JSON.stringify(await getStore({ name: "emissoes" }).get(doc.codigo, { type: "json" }));
  assert.equal(registro.includes(ANA.cpf), false);
  assert.equal(registro.includes(ANA.email), false);
});

test("declaração: só para matrícula ativa (trancada recebe 409)", async () => {
  await cenario();
  const ok = await emitir(ANA, { documento: "declaracao", matricula: "alunoana" });
  assert.equal(ok.status, 200);
  const doc = await ok.json();
  assert.equal(doc.matricula.situacao, "Ativo");
  assert.equal("disciplinas" in doc.matricula, false, "declaração não expõe notas");
  const bia = await emitir(BIA, { documento: "declaracao", matricula: "alunobia" });
  assert.equal(bia.status, 409);
});

test("documento: matrícula de outro aluno não é encontrada (404) e nada é registrado", async () => {
  await cenario();
  const r = await emitir(ANA, { documento: "historico", matricula: "alunobia" });
  assert.equal(r.status, 404);
  const { blobs } = await getStore({ name: "emissoes" }).list();
  assert.equal(blobs.length, 0);
});

test("documento: tipo inválido 400, origem de fora 403", async () => {
  await cenario();
  assert.equal((await emitir(ANA, { documento: "diploma", matricula: "alunoana" })).status, 400);
  assert.equal((await emitir(ANA, { documento: "historico", matricula: "alunoana" }, { origem: "https://site-falso.example" })).status, 403);
});

test("documento: limite de 20 emissões por hora por RA", async () => {
  await cenario();
  for (let i = 0; i < 20; i++) assert.equal((await emitir(ANA, { documento: "historico", matricula: "alunoana" })).status, 200);
  assert.equal((await emitir(ANA, { documento: "historico", matricula: "alunoana" })).status, 429);
});

test("certificados: lista só os emitidos para o CPF do próprio RA", async () => {
  await cenario();
  const certs = getStore({ name: "certificados", consistency: "strong" });
  await certs.setJSON(`emitidos/${chaveCpf(ANA.cpf)}/novo-marco`, { numero: "WCE-0001" });
  await certs.setJSON("cert/WCE-0001", { codigo: "ABC123", curso: "Novo Marco Regulatório na Prática", carga: 20, emitido_em: "2026-12-01" });
  await certs.setJSON(`emitidos/${chaveCpf(BIA.cpf)}/novo-marco`, { numero: "WCE-0002" });
  await certs.setJSON("cert/WCE-0002", { codigo: "XYZ999", curso: "Outro", emitido_em: "2026-12-02" });
  const c = await (await ler(ANA, "?item=certificados")).json();
  assert.equal(c.certificados.length, 1);
  assert.equal(c.certificados[0].numero, "WCE-0001");
  assert.equal(c.certificados[0].verificar, "/api/certificado?n=WCE-0001&c=ABC123");
  assert.equal(JSON.stringify(c).includes("WCE-0002"), false);
});

test("acadêmico: item desconhecido 400 e método não permitido 405", async () => {
  await cenario();
  assert.equal((await ler(ANA, "?item=senhas")).status, 400);
  assert.equal((await academico(req("/api/portal/academico", { metodo: "DELETE", cookie: await cookieDe(ANA) }))).status, 405);
});
