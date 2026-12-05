// Entrega: proteção de CPF e e-mail, pessoas sem matrícula, edição explícita do nome e auditoria.
// Dados fictícios, lojas em memória isoladas. Rodar: node --test tests/http/entrega-privacidade.test.mjs
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { AMBIENTE, mensagens } from "./ambiente.mjs";
import { limparLojas } from "./fake-blobs.mjs";

const { getStore } = await import("@netlify/blobs");
const { default: dados } = await import("../../netlify/functions/dados.mjs");
const { montarEstado, restaurar, gravarCopia, desempacotar, chaveDe } = await import("../../netlify/lib/backup-lib.mjs");
const { mascaraCpf, mascaraEmail } = await import("../../netlify/lib/privacidade.mjs");

const ORIGEM = "https://walkerconsultoria.com.br";
const CHAVE_BACKUP = "ab".repeat(32);
const PESSOA = { nome: "Pessoa Fictícia Dois", email: "pessoa.dois@exemplo.com", cpf: "52998224725" };
const RAW_CPF = PESSOA.cpf;

beforeEach(() => {
  limparLojas();
  mensagens.length = 0;
  Object.assign(process.env, AMBIENTE, { BACKUP_CHAVE: CHAVE_BACKUP });
});

const sistema = () => getStore({ name: "sistema", consistency: "strong" });
const ctx = (roles, email = "equipe@walkerconsultoria.test") => ({ clientContext: { user: { email, app_metadata: { roles } } } });
const DONO = ctx(["proprietario"]);
const SECRETARIA = ctx(["secretaria"]);
const COORDENACAO = ctx(["coordenacao"]);
const SEM_PAPEL = ctx([]);
const IP = { "x-nf-client-connection-ip": "10.8.0.1" };

const operar = (corpo, c = DONO) => dados(new Request(`${ORIGEM}/api/dados`, {
  method: "POST", headers: { "content-type": "application/json", origin: ORIGEM, ...IP }, body: JSON.stringify(corpo),
}), c);
const ler = (col, { completo = false, c = DONO } = {}) => dados(new Request(`${ORIGEM}/api/dados?col=${col}${completo ? "&completo=1" : ""}`, { headers: IP }), c);
const lerDocs = async (col, opts) => (await (await ler(col, opts)).json()).docs;

async function curso(id) {
  const r = await operar({ op: "set", col: "cursos", id, data: { nome: `Curso ${id}`, nivel: "Graduação", disciplinas: [] } });
  assert.equal(r.status, 200);
}
const matricula = (id, cursoId, extra = {}, c = DONO) => operar({ op: "set", col: "alunos", id, data: {
  nome: PESSOA.nome, cpf: PESSOA.cpf, email: PESSOA.email, cursoId, periodo: 1, status: "Ativo", ...extra,
} }, c);
const raDe = async (id) => (await sistema().get(`alunos/${id}`, { type: "json" })).ra;
// Todo o conteúdo de logs gravados, para verificar que não há dados pessoais
async function textoDosLogs() {
  const { blobs } = await sistema().list({ prefix: "log/" });
  const partes = [];
  for (const b of blobs) partes.push(JSON.stringify(await sistema().get(b.key, { type: "json" })));
  return partes.join("\n");
}

// ---------- 1. Proteção de CPF e e-mail ----------

test("listagem sai com CPF e e-mail mascarados para quem não tem dados completos", async () => {
  await curso("tstcursoa");
  await matricula("tstmata1", "tstcursoa");
  for (const c of [SECRETARIA, COORDENACAO]) {
    const alunos = await lerDocs("alunos", { c });
    const pessoas = await lerDocs("pessoas", { c });
    const corpo = JSON.stringify([alunos, pessoas]);
    assert.ok(!corpo.includes(RAW_CPF), "CPF completo não aparece na resposta");
    assert.ok(!corpo.includes(PESSOA.email), "e-mail completo não aparece na resposta");
    assert.equal(alunos[0].data.cpf, mascaraCpf(RAW_CPF));
    assert.equal(alunos[0].data.email, mascaraEmail(PESSOA.email));
  }
});

test("usuário sem permissão não obtém os dados completos pela API (403, sem vazar valor)", async () => {
  await curso("tstcursoa");
  await matricula("tstmata1", "tstcursoa");
  const r = await ler("alunos", { completo: true, c: COORDENACAO });
  assert.equal(r.status, 403);
  assert.ok(!(await r.text()).includes(RAW_CPF));
  const r2 = await ler("pessoas", { completo: true, c: COORDENACAO });
  assert.equal(r2.status, 403);
  const r3 = await ler("alunos", { completo: true, c: SEM_PAPEL });
  assert.equal(r3.status, 403);
});

test("secretaria e proprietário obtêm os dados completos só quando pedem, com registro na auditoria", async () => {
  await curso("tstcursoa");
  await matricula("tstmata1", "tstcursoa");
  const sec = await lerDocs("alunos", { completo: true, c: SECRETARIA });
  assert.equal(sec[0].data.cpf, RAW_CPF);
  assert.equal(sec[0].data.email, PESSOA.email);
  const dono = await lerDocs("pessoas", { completo: true, c: DONO });
  assert.equal(dono[0].data.cpf, RAW_CPF);
  const log = await textoDosLogs();
  assert.match(log, /ler_completo/);
  assert.ok(!log.includes(RAW_CPF) && !log.includes(PESSOA.email), "auditoria sem dados pessoais");
});

test("sem papel nenhum, não há leitura alguma", async () => {
  const r = await ler("alunos", { c: SEM_PAPEL });
  assert.equal(r.status, 403);
});

test("mensagens de erro não expõem CPF nem e-mail", async () => {
  await curso("tstcursoa"); await curso("tstcursob");
  await matricula("tstmata1", "tstcursoa");
  const dup = await matricula("tstmata2", "tstcursoa", {}, DONO);
  assert.ok(!(await dup.text()).includes(RAW_CPF));
  const outroEmail = await matricula("tstmatb1", "tstcursob", { email: "outro@exemplo.com" });
  const t = await outroEmail.text();
  assert.ok(!t.includes(RAW_CPF) && !t.includes("outro@exemplo.com"));
  const alterar = await operar({ op: "update", col: "alunos", id: "tstmata1", data: { cpf: "11144477735" } });
  const t2 = await alterar.text();
  assert.equal(alterar.status, 409);
  assert.ok(!t2.includes(RAW_CPF) && !t2.includes("11144477735"));
});

test("valor mascarado devolvido pela listagem não altera identidade ao salvar outro campo", async () => {
  await curso("tstcursoa");
  await matricula("tstmata1", "tstcursoa");
  const ra0 = await raDe("tstmata1");
  const listado = (await lerDocs("alunos", { c: SECRETARIA }))[0].data;
  const r = await operar({ op: "update", col: "alunos", id: "tstmata1", data: { periodo: 3, cpf: listado.cpf, email: listado.email } });
  assert.equal(r.status, 200, await r.clone().text());
  const pessoa = await sistema().get(`pessoas/${ra0}`, { type: "json" });
  assert.equal(pessoa.cpf, RAW_CPF);
  assert.equal(pessoa.email, PESSOA.email);
  assert.equal((await sistema().get("alunos/tstmata1", { type: "json" })).periodo, 3);
});

test("CPF diferente enviado por matrícula continua recusado (procedimento de alteração)", async () => {
  await curso("tstcursoa");
  await matricula("tstmata1", "tstcursoa");
  const r = await operar({ op: "update", col: "alunos", id: "tstmata1", data: { cpf: "11144477735" } });
  assert.equal(r.status, 409);
});

test("CPF e e-mail não aparecem em logs após operações da Gestão", async () => {
  await curso("tstcursoa"); await curso("tstcursob");
  await matricula("tstmata1", "tstcursoa");
  await matricula("tstmatb1", "tstcursob");
  await operar({ op: "editar", col: "pessoas", id: await raDe("tstmata1"), data: { nome: "Pessoa Fictícia Renomeada" } });
  const log = await textoDosLogs();
  assert.ok(!log.includes(RAW_CPF) && !log.includes(PESSOA.email) && !log.includes("Fictícia Dois"));
});

// ---------- 2. Pessoas sem matrícula ----------

test("pessoa sem matrícula continua visível e com o mesmo RA", async () => {
  await curso("tstcursoa");
  await matricula("tstmata1", "tstcursoa");
  const ra0 = await raDe("tstmata1");
  await operar({ op: "delete", col: "alunos", id: "tstmata1" });
  assert.equal((await lerDocs("alunos")).length, 0, "sem matrícula");
  const pessoas = await lerDocs("pessoas");
  assert.equal(pessoas.length, 1, "pessoa continua listada");
  assert.equal(pessoas[0].id, ra0);
  assert.equal(pessoas[0].data.nome, PESSOA.nome);
  await matricula("tstmata2", "tstcursoa");
  assert.equal(await raDe("tstmata2"), ra0, "RA preservado");
});

test("pessoa com várias matrículas aparece uma única vez em pessoas", async () => {
  await curso("tstcursoa"); await curso("tstcursob");
  await matricula("tstmata1", "tstcursoa");
  await matricula("tstmatb1", "tstcursob");
  const pessoas = await lerDocs("pessoas");
  assert.equal(pessoas.length, 1);
  assert.equal((await lerDocs("alunos")).length, 2);
});

test("excluir a última matrícula não exclui a pessoa", async () => {
  await curso("tstcursoa");
  await matricula("tstmata1", "tstcursoa");
  await operar({ op: "delete", col: "alunos", id: "tstmata1" });
  assert.equal((await sistema().list({ prefix: "pessoas/" })).blobs.length, 1);
});

test("pessoa não pode ser excluída nem gravada pela API genérica", async () => {
  await curso("tstcursoa");
  await matricula("tstmata1", "tstcursoa");
  const ra0 = await raDe("tstmata1");
  const del = await operar({ op: "delete", col: "pessoas", id: ra0 });
  assert.equal(del.status, 400);
  const set = await operar({ op: "set", col: "pessoas", id: ra0, data: { nome: "X", cpf: "11144477735" } });
  assert.equal(set.status, 400);
  assert.ok((await sistema().get(`pessoas/${ra0}`, { type: "json" })), "pessoa mantida");
});

test("backup e restauração preservam pessoas sem matrícula, com o mesmo RA", async () => {
  await curso("tstcursoa");
  await matricula("tstmata1", "tstcursoa");
  const ra0 = await raDe("tstmata1");
  await operar({ op: "delete", col: "alunos", id: "tstmata1" });
  // Cópia cifrada e leitura de volta
  const registro = getStore({ name: "backups", consistency: "strong" });
  await gravarCopia(sistema(), registro, chaveDe(CHAVE_BACKUP), "cópia-teste");
  const pacote = await registro.get("cópia-teste", { type: "json" });
  const estado = desempacotar(pacote, chaveDe(CHAVE_BACKUP));
  assert.ok(estado.pessoas[`pessoas/${ra0}`], "pessoa na cópia");
  // Restaura em loja isolada
  const destino = getStore({ name: "teste-restauracao-entrega", consistency: "strong" });
  await restaurar(estado, destino, { nomeDestino: "teste-restauracao-entrega" });
  const restaurada = await destino.get(`pessoas/${ra0}`, { type: "json" });
  assert.equal(restaurada.ra, ra0);
  assert.equal(restaurada.nome, PESSOA.nome);
});

// ---------- 3. Nome: criação de matrícula e edição explícita ----------

test("nova matrícula não altera nome, CPF nem e-mail já registrados", async () => {
  await curso("tstcursoa"); await curso("tstcursob");
  await matricula("tstmata1", "tstcursoa");
  const ra0 = await raDe("tstmata1");
  // Nome diferente digitado na matrícula nova: aceito, mas o cadastro da pessoa não muda
  const r = await matricula("tstmatb1", "tstcursob", { nome: "Nome Digitado Outro" });
  assert.equal(r.status, 200);
  // E-mail diferente com o mesmo CPF: recusado (o CPF já está ligado a outro e-mail)
  const outro = await matricula("tstmatc1", "tstcursob", { email: "digitado@exemplo.com" });
  assert.equal(outro.status, 409);
  assert.equal((await sistema().get("alunos/tstmatc1", { type: "json" })), null);
  const body = await r.json();
  assert.equal(body.pessoaExistente, true, "retorno indica pessoa já existente");
  const pessoa = await sistema().get(`pessoas/${ra0}`, { type: "json" });
  assert.equal(pessoa.nome, PESSOA.nome);
  assert.equal(pessoa.email, PESSOA.email);
  assert.equal(pessoa.cpf, RAW_CPF);
  assert.equal((await sistema().get("alunos/tstmatb1", { type: "json" })).nome, PESSOA.nome);
});

test("edição explícita do nome atualiza a pessoa e todas as matrículas, com auditoria sem o valor", async () => {
  await curso("tstcursoa"); await curso("tstcursob");
  await matricula("tstmata1", "tstcursoa");
  await matricula("tstmatb1", "tstcursob");
  const ra0 = await raDe("tstmata1");
  const r = await operar({ op: "editar", col: "pessoas", id: ra0, data: { nome: "Pessoa Fictícia Renomeada" } });
  assert.equal(r.status, 200, await r.clone().text());
  assert.equal((await r.json()).campos[0], "nome");
  assert.equal((await sistema().get(`pessoas/${ra0}`, { type: "json" })).nome, "Pessoa Fictícia Renomeada");
  assert.equal((await sistema().get("alunos/tstmata1", { type: "json" })).nome, "Pessoa Fictícia Renomeada");
  assert.equal((await sistema().get("alunos/tstmatb1", { type: "json" })).nome, "Pessoa Fictícia Renomeada");
  const { blobs } = await sistema().list({ prefix: "log/" });
  const entradas = await Promise.all(blobs.map((b) => sistema().get(b.key, { type: "json" })));
  const edicao = entradas.find((e) => e.op === "editar");
  assert.ok(edicao && edicao.campos.join() === "nome" && edicao.id === ra0, "auditoria registra o campo, não o valor");
  assert.ok(!JSON.stringify(edicao).includes("Renomeada"));
});

test("edição do nome não altera CPF nem e-mail, e tentar mudá-los pela edição é recusado", async () => {
  await curso("tstcursoa");
  await matricula("tstmata1", "tstcursoa");
  const ra0 = await raDe("tstmata1");
  const cpf = await operar({ op: "editar", col: "pessoas", id: ra0, data: { nome: PESSOA.nome, cpf: "11144477735" } });
  assert.equal(cpf.status, 409);
  const email = await operar({ op: "editar", col: "pessoas", id: ra0, data: { nome: PESSOA.nome, email: "novo@exemplo.com" } });
  assert.equal(email.status, 409);
  const ok = await operar({ op: "editar", col: "pessoas", id: ra0, data: { nome: "Outro Nome Válido", cpf: mascaraCpf(RAW_CPF), email: mascaraEmail(PESSOA.email) } });
  assert.equal(ok.status, 200);
  const pessoa = await sistema().get(`pessoas/${ra0}`, { type: "json" });
  assert.equal(pessoa.cpf, RAW_CPF);
  assert.equal(pessoa.email, PESSOA.email);
});

test("editar nome exige RA válido e pessoa existente", async () => {
  const r = await operar({ op: "editar", col: "pessoas", id: "tstnaoexiste", data: { nome: "Nome Válido" } });
  assert.equal(r.status, 400);
  const r2 = await operar({ op: "editar", col: "pessoas", id: "99999999", data: { nome: "Nome Válido" } });
  assert.equal(r2.status, 404);
});

test("exclusão de matrícula não exclui a pessoa nem altera as demais matrículas", async () => {
  await curso("tstcursoa"); await curso("tstcursob");
  await matricula("tstmata1", "tstcursoa");
  await matricula("tstmatb1", "tstcursob");
  const antes = await sistema().get("alunos/tstmatb1", { type: "json" });
  await operar({ op: "delete", col: "alunos", id: "tstmata1" });
  assert.equal((await sistema().list({ prefix: "pessoas/" })).blobs.length, 1);
  assert.deepEqual(await sistema().get("alunos/tstmatb1", { type: "json" }), antes);
});

test("edição do nome também atualiza a matrícula do portal ligada ao mesmo RA", async () => {
  await curso("tstcursoa");
  await matricula("tstmata1", "tstcursoa");
  const ra0 = await raDe("tstmata1");
  const portal = getStore({ name: "portal", consistency: "strong" });
  await portal.setJSON("matriculas/abc123/tstcursoa", { ra: ra0, nome: PESSOA.nome, situacao: "ativa" });
  await portal.setJSON("matriculas/abc123/outro", { ra: "00000999", nome: "Outra Pessoa", situacao: "ativa" });
  await operar({ op: "editar", col: "pessoas", id: ra0, data: { nome: "Pessoa Fictícia Portal" } });
  assert.equal((await portal.get("matriculas/abc123/tstcursoa", { type: "json" })).nome, "Pessoa Fictícia Portal");
  assert.equal((await portal.get("matriculas/abc123/outro", { type: "json" })).nome, "Outra Pessoa", "outra pessoa não muda");
});
