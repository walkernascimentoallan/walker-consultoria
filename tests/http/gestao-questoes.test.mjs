// Banco de questões pelo painel da Gestão (conta individual), com a mesma validação da rota de administração.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { AMBIENTE } from "./ambiente.mjs";
import { limparLojas } from "./fake-blobs.mjs";

const { default: painel } = await import("../../netlify/functions/gestao-portal.mjs");
const ORIGEM = "https://walkerconsultoria.com.br";
beforeEach(() => { limparLojas(); Object.assign(process.env, AMBIENTE); });

const equipe = (roles) => ({ clientContext: { user: { email: "prof@walkerconsultoria.test", app_metadata: { roles } } } });
const post = (corpo, roles = ["coordenacao"], origem = ORIGEM) => painel(new Request(`${ORIGEM}/api/gestao/portal`, {
  method: "POST", headers: { "content-type": "application/json", origin: origem }, body: JSON.stringify(corpo) }), equipe(roles));
const ler = (roles = ["secretaria"], qs = "&curso=curso1&disciplina=d1") => painel(new Request(`${ORIGEM}/api/gestao/portal?item=questoes${qs}`), equipe(roles));
const questao = (id, dificuldade) => ({ id, dificuldade, enunciado: `Enunciado da questão ${id}`, alternativas: [{ texto: "certa", correta: true }, { texto: "errada" }, { texto: "outra" }] });

test("questões: coordenação cadastra; a lista mostra a contagem por nível e se a prova está pronta", async () => {
  const niveis = { facil: 4, intermediaria: 4, dificil: 2 };
  for (const [n, qtd] of Object.entries(niveis)) for (let i = 0; i < qtd; i++) {
    assert.equal((await post({ acao: "gravar-questao", curso: "curso1", disciplina: "d1", questao: questao(`${n}-${i}`, n) })).status, 200);
  }
  const r = await (await ler()).json();
  assert.deepEqual(r.porNivel, niveis);
  assert.equal(r.pronta, true);
  assert.equal(r.questoes.length, 10);
});

test("questões: validação (uma correta, dificuldade válida), permissão, origem e parâmetros", async () => {
  const ruim = questao("q1", "facil");
  ruim.alternativas[1].correta = true;
  assert.equal((await post({ acao: "gravar-questao", curso: "curso1", disciplina: "d1", questao: ruim })).status, 422);
  assert.equal((await post({ acao: "gravar-questao", curso: "curso1", disciplina: "d1", questao: questao("q2", "impossivel") })).status, 422);
  assert.equal((await post({ acao: "gravar-questao", curso: "curso1", disciplina: "d1", questao: questao("q3", "facil") }, [])).status, 403);
  assert.equal((await post({ acao: "gravar-questao", curso: "curso1", disciplina: "d1", questao: questao("q4", "facil") }, ["coordenacao"], "https://site-falso.example")).status, 403);
  assert.equal((await post({ acao: "gravar-questao", curso: "../x", disciplina: "d1", questao: questao("q5", "facil") })).status, 400);
  assert.equal((await ler(["secretaria"], "&curso=curso1")).status, 400);
  const r = await (await ler()).json();
  assert.equal(r.questoes.length, 0);
  assert.equal(r.pronta, false);
});
