// Desempenho da área acadêmica: com o índice da Gestão (versão 2), o portal lê só os registros do aluno.
// O resultado tem de ser idêntico ao da leitura completa, e entradas desatualizadas do índice são descartadas.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { AMBIENTE } from "./ambiente.mjs";
import { limparLojas } from "./fake-blobs.mjs";

const { getStore } = await import("@netlify/blobs");
const { default: dados } = await import("../../netlify/functions/dados.mjs");
const { dadosAcademicos } = await import("../../netlify/lib/portal-academico.mjs");
const { reconstruirIndice, marcarIndicePronto } = await import("../../netlify/lib/vinculo-academico.mjs");
const { chaveAluno } = await import("../../netlify/lib/cert-lib.mjs");
const { buscarRaDaIdentidade, lojaIdentidades } = await import("../../netlify/lib/ra.mjs");

const ORIGEM = "https://walkerconsultoria.com.br";
const ANA = { nome: "Ana Aluna Teste", email: "ana@exemplo.com", cpf: "52998224725" };
beforeEach(() => { limparLojas(); Object.assign(process.env, AMBIENTE); });

const sistema = () => getStore({ name: "sistema", consistency: "strong" });
const admin = { clientContext: { user: { email: "dono@walkerconsultoria.test", app_metadata: { roles: ["proprietario"] } } } };
const operar = async (corpo) => {
  const r = await dados(new Request(`${ORIGEM}/api/dados`, { method: "POST", headers: { "content-type": "application/json", origin: ORIGEM, "x-nf-client-connection-ip": "10.5.0.1" }, body: JSON.stringify(corpo) }), admin);
  assert.equal(r.status, 200, await r.clone().text());
};

async function cenario(outros = 60) {
  await operar({ op: "set", col: "cursos", id: "curso1", data: { nome: "Gestão Educacional", nivel: "Curso livre",
    disciplinas: [{ id: "d1", nome: "Planejamento", ch: 40 }, { id: "d2", nome: "Regulação", ch: 20 }] } });
  await operar({ op: "set", col: "alunos", id: "alunoana", data: { nome: ANA.nome, cursoId: "curso1", periodo: 1, status: "Ativo", email: ANA.email, cpf: ANA.cpf } });
  await operar({ op: "set", col: "matriculas", id: "mana1", data: { alunoId: "alunoana", disciplinaId: "d1", periodoLetivo: "2026.1", situacao: "Aprovado", nota: 8 } });
  await operar({ op: "set", col: "matriculas", id: "mana2", data: { alunoId: "alunoana", disciplinaId: "d2", periodoLetivo: "2026.1", situacao: "Cursando" } });
  // Volume: outros alunos gravados direto na loja (como se já existissem)
  const s = sistema();
  for (let i = 0; i < outros; i++) {
    const ra = String(90000000 + i);
    await s.setJSON(`alunos/x${i}`, { nome: `Outro ${i}`, ra, pessoaId: ra, cursoId: "curso1", status: "Ativo", email: `o${i}@exemplo.com`, cpf: "11144477735" });
    await s.setJSON(`matriculas/mx${i}`, { alunoId: `x${i}`, ra, disciplinaId: "d1", periodoLetivo: "2026.1", situacao: "Cursando" });
  }
  const hash = chaveAluno(ANA.email, ANA.cpf);
  return { hash, ra: await buscarRaDaIdentidade(lojaIdentidades(), hash) };
}

function contarLeituras(s) {
  let n = 0; const orig = s.get.bind(s);
  s.get = async (...a) => { n += 1; return orig(...a); };
  return () => n;
}

test("com índice pronto: mesmo resultado da leitura completa, com poucas leituras", async () => {
  const { hash, ra } = await cenario();
  const completo = await dadosAcademicos(sistema(), ra, null);
  await reconstruirIndice(sistema());
  await marcarIndicePronto(sistema());
  const s = sistema();
  const leituras = contarLeituras(s);
  const rapido = await dadosAcademicos(s, ra, hash);
  assert.deepEqual(rapido, completo);
  assert.ok(leituras() <= 12, `leituras: ${leituras()} (sem índice seriam mais de 120)`);
});

test("índice acompanha a Gestão: matrícula nova e matrícula excluída aparecem certas sem reconstruir", async () => {
  const { hash, ra } = await cenario(5);
  await reconstruirIndice(sistema());
  await marcarIndicePronto(sistema());
  await operar({ op: "delete", col: "matriculas", id: "mana2" });
  await operar({ op: "set", col: "matriculas", id: "mana3", data: { alunoId: "alunoana", disciplinaId: "d2", periodoLetivo: "2026.2", situacao: "Aprovado", nota: 9 } });
  const d = await dadosAcademicos(sistema(), ra, hash);
  const reg = d.matriculas[0].disciplinas.find((x) => x.id === "d2");
  assert.equal(reg.periodoLetivo, "2026.2");
  assert.equal(reg.nota, 9);
  assert.deepEqual(d, await dadosAcademicos(sistema(), ra, null));
});

test("entrada desatualizada no índice (matrícula de outro aluno) é descartada", async () => {
  const { hash, ra } = await cenario(3);
  await reconstruirIndice(sistema());
  await marcarIndicePronto(sistema());
  await sistema().setJSON("indice/matriculas/alunoana", { ids: ["mana1", "mana2", "mx0", "inexistente"] });
  const d = await dadosAcademicos(sistema(), ra, hash);
  assert.deepEqual(d, await dadosAcademicos(sistema(), ra, null));
  assert.equal(JSON.stringify(d).includes("Outro 0"), false);
});

test("índice antigo (sem versão 2) ou sem hash: leitura completa, resultado correto", async () => {
  const { hash, ra } = await cenario(3);
  await sistema().setJSON("indice/pronto", { em: "2026-12-01T00:00:00Z" });
  const d = await dadosAcademicos(sistema(), ra, hash);
  assert.equal(d.matriculas[0].disciplinas.find((x) => x.id === "d1").nota, 8);
  assert.deepEqual(await dadosAcademicos(sistema(), ra, null), d);
});
