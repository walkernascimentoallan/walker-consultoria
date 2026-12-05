// Validação funcional da tela de Gestão (commit 89945a9): pessoa única, várias matrículas.
// Dados fictícios, lojas em memória (isoladas). Rodar: node --test tests/http/gestao-tela.test.mjs
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { AMBIENTE, mensagens } from "./ambiente.mjs";
import { limparLojas } from "./fake-blobs.mjs";

const { getStore } = await import("@netlify/blobs");
const { default: dados } = await import("../../netlify/functions/dados.mjs");

const ORIGEM = "https://walkerconsultoria.com.br";
const RA_RE = /^\d{8}$/;
const PESSOA = { nome: "Pessoa Fictícia Um", email: "pessoa.ficticia@exemplo.com", cpf: "52998224725" };

beforeEach(() => {
  limparLojas();
  mensagens.length = 0;
  process.env.PORTAL_SEGREDO = AMBIENTE.PORTAL_SEGREDO;
  process.env.CERT_SALT = AMBIENTE.CERT_SALT;
});

const sistema = () => getStore({ name: "sistema", consistency: "strong" });
const admin = () => ({ clientContext: { user: { email: "dono@walkerconsultoria.test", app_metadata: { roles: ["proprietario"] } } } });
const operar = (corpo) => {
  const h = new Headers({ "content-type": "application/json", "x-nf-client-connection-ip": "10.9.0.1", origin: ORIGEM });
  return dados(new Request(`${ORIGEM}/api/dados`, { method: "POST", headers: h, body: JSON.stringify(corpo) }), admin());
};
// "Atualizar a página": nova leitura direta do servidor, sem nenhum estado do navegador
const ler = async (col) => {
  const r = await dados(new Request(`${ORIGEM}/api/dados?col=${col}`, { headers: { "x-nf-client-connection-ip": "10.9.0.2" } }), admin());
  assert.equal(r.status, 200);
  return (await r.json()).docs;
};
const erroDe = async (r) => (await r.json()).erro;

async function curso(id) {
  const r = await operar({ op: "set", col: "cursos", id, data: { nome: `Curso ${id}`, nivel: "Graduação", disciplinas: [] } });
  assert.equal(r.status, 200);
}
// Mesmo payload que a tela envia (nome, CPF, e-mail, curso, período). Sem RA e sem código de matrícula.
const novaMatricula = (id, cursoId, extra = {}) => operar({ op: "set", col: "alunos", id, data: {
  nome: PESSOA.nome, cpf: PESSOA.cpf, email: PESSOA.email, cursoId, periodo: 1, status: "Ativo", ...extra,
} });

test("1-2. Pessoa criada: o servidor gera um único RA", async () => {
  await curso("tstcursoa");
  const r = await novaMatricula("tstmata1", "tstcursoa");
  assert.equal(r.status, 200);
  const alunos = await ler("alunos");
  const a = alunos.find((x) => x.id === "tstmata1").data;
  assert.match(a.ra, RA_RE, "RA com 8 dígitos");
  assert.equal(a.pessoaId, a.ra);
  const pessoas = await sistema().list({ prefix: "pessoas/" });
  assert.equal(pessoas.blobs.length, 1, "uma única pessoa");
});

test("3. Primeira matrícula usa o próprio RA como código", async () => {
  await curso("tstcursoa");
  await novaMatricula("tstmata1", "tstcursoa");
  const a = (await ler("alunos")).find((x) => x.id === "tstmata1").data;
  assert.equal(a.matricula, a.ra);
});

test("4-6. Segunda matrícula em outro curso: mesmo RA, código diferente, sem nova pessoa", async () => {
  await curso("tstcursoa"); await curso("tstcursob");
  await novaMatricula("tstmata1", "tstcursoa");
  const r = await novaMatricula("tstmatb1", "tstcursob");
  assert.equal(r.status, 200, await r.clone().text());
  const alunos = await ler("alunos");
  const m1 = alunos.find((x) => x.id === "tstmata1").data;
  const m2 = alunos.find((x) => x.id === "tstmatb1").data;
  assert.equal(m1.ra, m2.ra, "RA igual");
  assert.equal(m2.matricula, `${m1.ra}-2`);
  assert.notEqual(m1.matricula, m2.matricula, "códigos diferentes");
  assert.equal((await sistema().list({ prefix: "pessoas/" })).blobs.length, 1, "continua uma pessoa");
});

test("7. Tela agrupa por pessoa: uma pessoa e duas matrículas", async () => {
  await curso("tstcursoa"); await curso("tstcursob");
  await novaMatricula("tstmata1", "tstcursoa");
  await novaMatricula("tstmatb1", "tstcursob");
  const alunos = (await ler("alunos")).map((d) => d.data);
  const grupos = new Map();
  for (const a of alunos) {
    const k = a.pessoaId || a.ra || a.id;
    grupos.set(k, (grupos.get(k) || 0) + 1);
  }
  assert.equal(grupos.size, 1, "uma pessoa");
  assert.deepEqual([...grupos.values()], [2], "duas matrículas");
});

test("8. Mesma pessoa, mesmo curso: bloqueado (inclusive com CPF formatado)", async () => {
  await curso("tstcursoa");
  await novaMatricula("tstmata1", "tstcursoa");
  const r1 = await novaMatricula("tstmata2", "tstcursoa");
  assert.equal(r1.status, 409);
  assert.equal(await erroDe(r1), "Esta pessoa já tem matrícula neste curso.");
  const r2 = await novaMatricula("tstmata3", "tstcursoa", { cpf: "529.982.247-25" });
  assert.equal(r2.status, 409);
  assert.equal((await ler("alunos")).length, 1, "nenhuma matrícula extra gravada");
});

test("8b. Mesmo CPF com outro e-mail: recusado sem criar segunda pessoa", async () => {
  await curso("tstcursoa"); await curso("tstcursob");
  await novaMatricula("tstmata1", "tstcursoa");
  const r = await novaMatricula("tstmatb1", "tstcursob", { email: "outro.email@exemplo.com" });
  assert.equal(r.status, 409);
  assert.equal((await sistema().list({ prefix: "pessoas/" })).blobs.length, 1);
});

test("9. Excluir uma matrícula não altera a outra (RA, código, histórico, pessoa)", async () => {
  await curso("tstcursoa"); await curso("tstcursob");
  await novaMatricula("tstmata1", "tstcursoa");
  await novaMatricula("tstmatb1", "tstcursob");
  const antes = (await ler("alunos")).find((x) => x.id === "tstmatb1").data;
  const del = await operar({ op: "delete", col: "alunos", id: "tstmata1" });
  assert.equal(del.status, 200);
  const alunos = await ler("alunos");
  assert.equal(alunos.length, 1);
  const depois = alunos[0].data;
  assert.equal(depois.ra, antes.ra);
  assert.equal(depois.matricula, antes.matricula);
  assert.deepEqual(depois.historico, antes.historico);
  assert.equal((await sistema().list({ prefix: "pessoas/" })).blobs.length, 1, "pessoa mantida");
});

test("9b. Alterar período de uma matrícula não altera a outra", async () => {
  await curso("tstcursoa"); await curso("tstcursob");
  await novaMatricula("tstmata1", "tstcursoa");
  await novaMatricula("tstmatb1", "tstcursob");
  const a1 = (await ler("alunos")).find((x) => x.id === "tstmata1").data;
  const r = await operar({ op: "update", col: "alunos", id: "tstmatb1", data: { periodo: 4 } });
  assert.equal(r.status, 200, await r.clone().text());
  const alunos = await ler("alunos");
  assert.equal(alunos.find((x) => x.id === "tstmatb1").data.periodo, 4);
  const a1Depois = alunos.find((x) => x.id === "tstmata1").data;
  assert.equal(a1Depois.periodo, 1);
  assert.deepEqual(a1Depois.historico, a1.historico);
});

test("10. Após nova leitura (equivale a atualizar a página), os dados são os mesmos", async () => {
  await curso("tstcursoa"); await curso("tstcursob");
  await novaMatricula("tstmata1", "tstcursoa");
  await novaMatricula("tstmatb1", "tstcursob");
  const primeira = await ler("alunos");
  const segunda = await ler("alunos");
  assert.deepEqual(segunda, primeira);
});

test("Pessoa sem matrícula: após excluir todas, o registro da pessoa permanece e o RA é reaproveitado", async () => {
  await curso("tstcursoa");
  await novaMatricula("tstmata1", "tstcursoa");
  const ra0 = (await ler("alunos"))[0].data.ra;
  await operar({ op: "delete", col: "alunos", id: "tstmata1" });
  assert.equal((await ler("alunos")).length, 0);
  const pessoas = await sistema().list({ prefix: "pessoas/" });
  assert.equal(pessoas.blobs.length, 1, "pessoa órfã fica guardada");
  await novaMatricula("tstmata2", "tstcursoa");
  assert.equal((await ler("alunos"))[0].data.ra, ra0, "mesmo RA ao voltar");
});

test("Geração de RA e código exclusivamente no servidor: RA enviado pelo navegador é ignorado", async () => {
  await curso("tstcursoa");
  const r = await novaMatricula("tstmata1", "tstcursoa", { ra: "99999999", matricula: "99999999" });
  assert.equal(r.status, 200);
  const a = (await ler("alunos"))[0].data;
  assert.notEqual(a.ra, "99999999");
  assert.notEqual(a.matricula, "99999999");
  assert.match(a.ra, RA_RE);
});

test("Mensagens de erro não expõem CPF nem e-mail", async () => {
  await curso("tstcursoa");
  await novaMatricula("tstmata1", "tstcursoa");
  const r = await novaMatricula("tstmata2", "tstcursoa");
  const texto = await r.text();
  assert.ok(!texto.includes(PESSOA.cpf) && !texto.includes(PESSOA.email));
});
