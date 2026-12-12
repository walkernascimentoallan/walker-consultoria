// Motor de provas do SGA + AVA.
// Regras:
// - O sorteio acontece no servidor; o aluno recebe as questões sem o gabarito.
// - Prova de 10 questões: 4 fáceis, 4 intermediárias e 2 difíceis
//   (decisão de 12/12/2026), configurável por curso.
// - Questões e alternativas embaralhadas para cada aluno.
// - A prova sorteada fica congelada (snapshot): a correção usa a cópia
//   guardada, mesmo que o banco de questões mude depois.
// - Aleatoriedade criptográfica (crypto), nunca Math.random.

import { randomInt, randomUUID } from "node:crypto";

export const COMPOSICAO_PADRAO = { facil: 4, intermediaria: 4, dificil: 2 };
export const NIVEIS_DIFICULDADE = Object.keys(COMPOSICAO_PADRAO);

function embaralhar(lista) {
  const a = [...lista];
  for (let i = a.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// Confere se o banco tem questões suficientes para a composição.
export function validarBanco(banco, composicao = COMPOSICAO_PADRAO) {
  const erros = [];
  for (const [nivel, qtd] of Object.entries(composicao)) {
    if (!NIVEIS_DIFICULDADE.includes(nivel)) { erros.push(`Nível desconhecido: ${nivel}.`); continue; }
    const disponiveis = banco.filter((q) => q.dificuldade === nivel).length;
    if (disponiveis < qtd) erros.push(`Faltam questões ${nivel}: há ${disponiveis}, precisa de ${qtd}.`);
  }
  for (const q of banco) {
    if (!Array.isArray(q.alternativas) || q.alternativas.length < 2) erros.push(`Questão ${q.id}: precisa de ao menos 2 alternativas.`);
    else if (!q.alternativas.some((a) => a.correta)) erros.push(`Questão ${q.id}: sem alternativa correta.`);
    else if (q.alternativas.filter((a) => a.correta).length > 1) erros.push(`Questão ${q.id}: mais de uma alternativa correta.`);
  }
  return erros;
}

// Sorteia a prova de um aluno. Devolve:
// - snapshot: cópia completa, com gabarito, para guardar no servidor;
// - paraAluno: questões e alternativas sem indicação da correta.
export function sortearProva(banco, composicao = COMPOSICAO_PADRAO) {
  const erros = validarBanco(banco, composicao);
  if (erros.length) throw new Error(erros.join(" "));
  const escolhidas = [];
  for (const [nivel, qtd] of Object.entries(composicao)) {
    escolhidas.push(...embaralhar(banco.filter((q) => q.dificuldade === nivel)).slice(0, qtd));
  }
  const questoes = embaralhar(escolhidas).map((q) => ({
    id: q.id,
    enunciado: q.enunciado,
    dificuldade: q.dificuldade,
    alternativas: embaralhar(q.alternativas).map((a, i) => ({ chave: String.fromCharCode(65 + i), texto: a.texto, correta: Boolean(a.correta) })),
  }));
  const snapshot = { provaId: randomUUID(), questoes, criadaEm: new Date().toISOString() };
  const paraAluno = {
    provaId: snapshot.provaId,
    questoes: questoes.map((q) => ({ id: q.id, enunciado: q.enunciado, alternativas: q.alternativas.map(({ chave, texto }) => ({ chave, texto })) })),
  };
  return { snapshot, paraAluno };
}

// Corrige no servidor a partir do snapshot. respostas: { [questaoId]: "A" }.
// Nota proporcional ao teto da prova (padrão 6 pontos).
export function corrigirProva(snapshot, respostas = {}, notaMaxima = 6) {
  let acertos = 0;
  for (const q of snapshot.questoes) {
    const correta = q.alternativas.find((a) => a.correta);
    if (respostas[q.id] === correta.chave) acertos += 1;
  }
  const total = snapshot.questoes.length;
  const nota = Math.round((acertos / total) * notaMaxima * 10) / 10;
  return { acertos, total, nota };
}
