// Provas do Portal do Aluno.
// Regras de sorteio e correção: netlify/lib/sga-ava/prova.mjs (cópia sincronizada do sga-ava, fonte única).
// Este módulo cuida só da operação: banco de questões, tentativas, tempo, salvamento e envio.
//
// Loja "provas":
//   banco/<cursoId>/<disciplinaId>/<questaoId>        questão (com gabarito; nunca vai ao aluno)
//   config/<cursoId>/<disciplinaId>                   { tentativas, minutos, composicao, notaMaxima }
//   tentativa/<ra>/<alunoId>/<disciplinaId>/<n>       snapshot, respostas, prazo, estado, resultado
//   aberta/<ra>/<alunoId>/<disciplinaId>              { n } da tentativa em andamento
//
// A nota da prova (0 a 6) fica registrada aqui, com a melhor tentativa. A nota final da disciplina
// continua sendo lançada na Gestão (prova 6 + simulação 4): o portal não sobrescreve a Gestão.
import { getStore } from "@netlify/blobs";
import { COMPOSICAO_PADRAO, NIVEIS_DIFICULDADE, corrigirProva, sortearProva, validarBanco } from "./sga-ava/prova.mjs";

export const lojaProvas = () => getStore({ name: "provas", consistency: "strong" });
export const PADRAO = { tentativas: 3, minutos: 60, composicao: COMPOSICAO_PADRAO, notaMaxima: 6 };
export const SITUACOES_COM_PROVA = ["Cursando", "Progressão Parcial"];
const ID_RE = /^[a-z0-9-]{1,60}$/i;

export const idValido = (v) => typeof v === "string" && ID_RE.test(v);

export async function configDa(s, cursoId, disciplinaId) {
  const c = (await s.get(`config/${cursoId}/${disciplinaId}`, { type: "json" })) || {};
  return {
    tentativas: Number.isInteger(c.tentativas) && c.tentativas >= 1 && c.tentativas <= 10 ? c.tentativas : PADRAO.tentativas,
    minutos: Number.isInteger(c.minutos) && c.minutos >= 5 && c.minutos <= 240 ? c.minutos : PADRAO.minutos,
    composicao: c.composicao && typeof c.composicao === "object" ? c.composicao : PADRAO.composicao,
    notaMaxima: typeof c.notaMaxima === "number" && c.notaMaxima > 0 && c.notaMaxima <= 10 ? c.notaMaxima : PADRAO.notaMaxima,
  };
}

export async function bancoDa(s, cursoId, disciplinaId) {
  const prefixo = `banco/${cursoId}/${disciplinaId}/`;
  const { blobs } = await s.list({ prefix: prefixo });
  const lista = await Promise.all(blobs.map(async (b) => ({ id: b.key.slice(prefixo.length), ...(await s.get(b.key, { type: "json" })) })));
  return lista.filter((q) => q && q.enunciado);
}

// Valida e grava uma questão (uso administrativo).
export function validarQuestao(q) {
  const erros = [];
  if (!q || typeof q !== "object") return ["questão inválida"];
  if (!idValido(q.id)) erros.push("id inválido (letras, números e hífen)");
  if (!q.enunciado || String(q.enunciado).trim().length < 5) erros.push("enunciado muito curto");
  if (!NIVEIS_DIFICULDADE.includes(q.dificuldade)) erros.push(`dificuldade deve ser ${NIVEIS_DIFICULDADE.join(", ")}`);
  if (!Array.isArray(q.alternativas) || q.alternativas.length < 2 || q.alternativas.length > 6) erros.push("de 2 a 6 alternativas");
  else {
    if (q.alternativas.filter((a) => a && a.correta === true).length !== 1) erros.push("exatamente uma alternativa correta");
    if (q.alternativas.some((a) => !a || !String(a.texto || "").trim())) erros.push("alternativa sem texto");
  }
  return erros;
}

const chaveBase = (ra, alunoId, disciplinaId) => `${ra}/${alunoId}/${disciplinaId}`;

async function tentativasDe(s, ra, alunoId, disciplinaId) {
  const prefixo = `tentativa/${chaveBase(ra, alunoId, disciplinaId)}/`;
  const { blobs } = await s.list({ prefix: prefixo });
  const lista = await Promise.all(blobs.map(async (b) => ({ n: Number(b.key.slice(prefixo.length)), ...(await s.get(b.key, { type: "json" })) })));
  return lista.sort((a, b) => a.n - b.n);
}

const visaoAluno = (t) => ({
  provaId: t.snapshot.provaId,
  n: t.n,
  estado: t.estado,
  iniciadaEm: t.iniciadaEm,
  expiraEm: t.expiraEm,
  respostas: t.respostas,
  questoes: t.paraAluno.questoes,
});

// Fecha a tentativa se o prazo passou (o tempo é sempre o do servidor).
async function fecharSeVenceu(s, chave, t, agora) {
  if (t.estado === "aberta" && Date.parse(t.expiraEm) <= agora) return finalizar(s, chave, t, agora, "tempo esgotado");
  return t;
}

async function finalizar(s, chave, t, agora, motivo) {
  const resultado = corrigirProva(t.snapshot, t.respostas, t.notaMaxima);
  const fechada = { ...t, estado: "enviada", enviadaEm: new Date(agora).toISOString(), motivo, resultado };
  await s.setJSON(chave, fechada);
  const [ra, alunoId, disciplinaId] = chave.split("/").slice(1, 4);
  await s.delete(`aberta/${chaveBase(ra, alunoId, disciplinaId)}`);
  return fechada;
}

// Lista as provas disponíveis para as matrículas ativas do aluno (dados vindos da Gestão).
export async function provasDisponiveis(s, academico, agora = Date.now()) {
  const lista = [];
  for (const m of academico.matriculas) {
    if (m.situacao !== "Ativo") continue;
    for (const d of m.disciplinas) {
      if (!SITUACOES_COM_PROVA.includes(d.situacao)) continue;
      const banco = await bancoDa(s, m.curso.id, d.id);
      const cfg = await configDa(s, m.curso.id, d.id);
      if (validarBanco(banco, cfg.composicao).length) continue;
      const ts = await tentativasDe(s, academico.ra, m.id, d.id);
      const enviadas = ts.filter((t) => t.estado === "enviada");
      const aberta = ts.find((t) => t.estado === "aberta" && Date.parse(t.expiraEm) > agora);
      lista.push({
        matricula: m.id, disciplina: d.id, nome: d.nome, curso: m.curso.nome,
        minutos: cfg.minutos, questoes: Object.values(cfg.composicao).reduce((a, b) => a + b, 0),
        tentativasMax: cfg.tentativas, tentativasUsadas: enviadas.length + (aberta ? 1 : 0),
        emAndamento: aberta ? aberta.snapshot.provaId : null,
        melhorNota: enviadas.length ? Math.max(...enviadas.map((t) => t.resultado.nota)) : null,
        notaMaxima: cfg.notaMaxima,
      });
    }
  }
  return lista;
}

function localizar(academico, matriculaId, disciplinaId) {
  const m = academico.matriculas.find((x) => x.id === matriculaId);
  if (!m) return { erro: "matrícula não encontrada", status: 404 };
  if (m.situacao !== "Ativo") return { erro: "matrícula não está ativa", status: 403 };
  const d = m.disciplinas.find((x) => x.id === disciplinaId);
  if (!d) return { erro: "disciplina não encontrada", status: 404 };
  if (!SITUACOES_COM_PROVA.includes(d.situacao)) return { erro: "prova disponível só para disciplina em curso", status: 403 };
  return { m, d };
}

// Inicia uma tentativa ou devolve a que está em andamento (retomada após queda de conexão).
export async function iniciar(s, academico, { matricula, disciplina }, agora = Date.now()) {
  if (!idValido(matricula) || !idValido(disciplina)) return { erro: "dados inválidos", status: 400 };
  const alvo = localizar(academico, matricula, disciplina);
  if (alvo.erro) return alvo;
  const base = chaveBase(academico.ra, matricula, disciplina);
  const ponteiro = await s.get(`aberta/${base}`, { type: "json" });
  if (ponteiro) {
    const chave = `tentativa/${base}/${ponteiro.n}`;
    const t = await fecharSeVenceu(s, chave, { n: ponteiro.n, ...(await s.get(chave, { type: "json" })) }, agora);
    if (t.estado === "aberta") return { ok: true, retomada: true, prova: visaoAluno(t) };
  }
  const cfg = await configDa(s, alvo.m.curso.id, disciplina);
  const banco = await bancoDa(s, alvo.m.curso.id, disciplina);
  const problemas = validarBanco(banco, cfg.composicao);
  if (problemas.length) return { erro: "prova ainda não disponível para esta disciplina", status: 409 };
  const ts = await tentativasDe(s, academico.ra, matricula, disciplina);
  if (ts.length >= cfg.tentativas) return { erro: "tentativas esgotadas", status: 409 };
  const n = ts.length + 1;
  const { snapshot, paraAluno } = sortearProva(banco, cfg.composicao);
  const t = {
    snapshot, paraAluno, respostas: {}, estado: "aberta", notaMaxima: cfg.notaMaxima,
    iniciadaEm: new Date(agora).toISOString(), expiraEm: new Date(agora + cfg.minutos * 60000).toISOString(),
  };
  // onlyIfNew: dois cliques simultâneos não criam duas tentativas com o mesmo número
  const gravou = await s.setJSON(`tentativa/${base}/${n}`, t, { onlyIfNew: true });
  if (gravou && gravou.modified === false) return iniciar(s, academico, { matricula, disciplina }, agora);
  await s.setJSON(`aberta/${base}`, { n });
  return { ok: true, retomada: false, prova: visaoAluno({ n, ...t }) };
}

async function tentativaAberta(s, academico, matricula, disciplina, provaId) {
  if (!idValido(matricula) || !idValido(disciplina)) return { erro: "dados inválidos", status: 400 };
  const base = chaveBase(academico.ra, matricula, disciplina);
  const ts = await tentativasDe(s, academico.ra, matricula, disciplina);
  const t = ts.find((x) => x.snapshot && x.snapshot.provaId === provaId);
  if (!t) return { erro: "prova não encontrada", status: 404 };
  return { chave: `tentativa/${base}/${t.n}`, t };
}

// Salva uma resposta (salvamento automático a cada clique).
export async function responder(s, academico, { matricula, disciplina, provaId, questao, resposta }, agora = Date.now()) {
  const achada = await tentativaAberta(s, academico, matricula, disciplina, provaId);
  if (achada.erro) return achada;
  const t = await fecharSeVenceu(s, achada.chave, achada.t, agora);
  if (t.estado !== "aberta") return { erro: "prova encerrada", status: 409, resultado: t.resultado };
  const q = t.snapshot.questoes.find((x) => x.id === questao);
  if (!q || !q.alternativas.some((a) => a.chave === resposta)) return { erro: "resposta inválida", status: 400 };
  const atualizada = { ...t, respostas: { ...t.respostas, [questao]: resposta } };
  await s.setJSON(achada.chave, atualizada);
  return { ok: true, respondidas: Object.keys(atualizada.respostas).length, total: t.snapshot.questoes.length };
}

// Envia e corrige. Idempotente: reenviar devolve o mesmo resultado, sem nova correção.
export async function enviar(s, academico, { matricula, disciplina, provaId }, agora = Date.now()) {
  const achada = await tentativaAberta(s, academico, matricula, disciplina, provaId);
  if (achada.erro) return achada;
  let t = await fecharSeVenceu(s, achada.chave, achada.t, agora);
  if (t.estado === "aberta") t = await finalizar(s, achada.chave, t, agora, "enviada pelo aluno");
  return { ok: true, resultado: t.resultado, motivo: t.motivo, enviadaEm: t.enviadaEm };
}
