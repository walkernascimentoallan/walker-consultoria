// Vínculo acadêmico de graduação com o portal.
// Regra: o aluno da Gestão só acessa o portal se TODAS as condições valem:
//   - cadastro com situação "Ativo";
//   - curso de nível Graduação ou Pós-graduação (cursos livres são liberados só por compra);
//   - pelo menos uma matrícula em situação "Cursando" ou "Progressão Parcial".
// Cadastro "Ativo" sozinho não dá acesso.
//
// Índice (loja "sistema", prefixo "indice/", derivado dos cadastros; pode ser reconstruído):
//   indice/aluno/<alunoId>   {hash, elegivel}
//   indice/hash/<hash>       {alunoIds}
//   indice/pronto            {em}    existe só depois da reconstrução inicial (migração)
// Enquanto indice/pronto não existir, a consulta faz a varredura completa, que é mais lenta mas correta.
import { chaveAluno, cpfValido, normEmail, soDigitos } from "./cert-lib.mjs";

export const NIVEIS_GRADUACAO = ["Graduação", "Pós-graduação"];
export const SITUACOES_ATIVAS = ["Cursando", "Progressão Parcial"];

// Identidade do aluno da Gestão (mesma regra do login): e-mail + CPF válidos.
export function hashDoAluno(aluno) {
  const email = normEmail(aluno.email);
  const cpf = soDigitos(aluno.cpf);
  return email && cpfValido(cpf) ? chaveAluno(email, cpf) : null;
}

// Regra pura, usada tanto pelo índice quanto pela varredura.
export function elegivel(aluno, curso, matriculasDoAluno) {
  return aluno.status === "Ativo"
    && Boolean(curso)
    && NIVEIS_GRADUACAO.includes(curso.nivel)
    && matriculasDoAluno.some((m) => SITUACOES_ATIVAS.includes(m.situacao));
}

async function matriculasDoAluno(s, alunoId) {
  const { blobs } = await s.list({ prefix: "matriculas/" });
  const todas = await Promise.all(blobs.map(async (b) => ({ id: b.key.slice("matriculas/".length), ...(await s.get(b.key, { type: "json" })) })));
  return todas.filter((m) => m && m.alunoId === alunoId);
}

// Versão do índice. 2 = inclui indice/matriculas/<alunoId> (lista de matrículas de disciplina do aluno),
// usado pelo Portal do Aluno para não ler todas as matrículas a cada acesso.
export const VERSAO_INDICE = 2;

// Altera a lista de alunos de um hash com controle de concorrência.
async function mudarLista(s, chave, fn) {
  for (let i = 0; i < 10; i++) {
    const atual = await s.getWithMetadata(chave, { type: "json" });
    const ids = (atual && atual.data && atual.data.alunoIds) || [];
    const novo = fn(ids);
    if (novo.length === 0) {
      if (atual) await s.delete(chave);
      return;
    }
    if (atual && novo.join("|") === ids.join("|")) return;
    const r = await s.setJSON(chave, { alunoIds: novo }, atual ? { onlyIfMatch: atual.etag } : { onlyIfNew: true });
    if (!r || r.modified !== false) return;
  }
  throw new Error("conflito ao atualizar o índice acadêmico");
}

// Recalcula o índice de um aluno a partir dos cadastros atuais. Chamada a cada gravação relevante.
export async function recalcularAluno(s, alunoId) {
  const aluno = await s.get(`alunos/${alunoId}`, { type: "json" });
  const anterior = await s.get(`indice/aluno/${alunoId}`, { type: "json" });
  if (!aluno) {
    if (anterior) {
      if (anterior.hash) await mudarLista(s, `indice/hash/${anterior.hash}`, (ids) => ids.filter((x) => x !== alunoId));
      await s.delete(`indice/aluno/${alunoId}`);
    }
    await s.delete(`indice/matriculas/${alunoId}`);
    return;
  }
  const hash = hashDoAluno(aluno);
  const curso = aluno.cursoId ? await s.get(`cursos/${aluno.cursoId}`, { type: "json" }) : null;
  const mats = await matriculasDoAluno(s, alunoId);
  const eleg = elegivel(aluno, curso, mats);

  if (anterior && anterior.hash && anterior.hash !== hash) {
    await mudarLista(s, `indice/hash/${anterior.hash}`, (ids) => ids.filter((x) => x !== alunoId));
  }
  if (hash) await mudarLista(s, `indice/hash/${hash}`, (ids) => (ids.includes(alunoId) ? ids : [...ids, alunoId]));
  await s.setJSON(`indice/aluno/${alunoId}`, { hash, elegivel: eleg });
  await s.setJSON(`indice/matriculas/${alunoId}`, { ids: mats.map((m) => m.id) });
}

export async function removerAluno(s, alunoId) {
  await recalcularAluno(s, alunoId);
}

// Reconstrói todo o índice a partir dos cadastros. Só deve rodar na migração, com autorização.
export async function reconstruirIndice(s) {
  const { blobs } = await s.list({ prefix: "indice/" });
  for (const b of blobs) await s.delete(b.key);
  const alunos = await s.list({ prefix: "alunos/" });
  for (const b of alunos.blobs) await recalcularAluno(s, b.key.slice("alunos/".length));
  return { alunos: alunos.blobs.length };
}

export const marcarIndicePronto = (s, agora = new Date().toISOString()) => s.setJSON("indice/pronto", { em: agora, versao: VERSAO_INDICE });

// Este hash tem vínculo de graduação ativo?
export async function temVinculoGraduacao(s, hash) {
  const pronto = await s.get("indice/pronto", { type: "json" });
  if (pronto) {
    const registro = await s.get(`indice/hash/${hash}`, { type: "json" });
    if (!registro) return false;
    for (const id of registro.alunoIds) {
      const e = await s.get(`indice/aluno/${id}`, { type: "json" });
      if (e && e.hash === hash && e.elegivel) return true;
    }
    return false;
  }
  // Sem índice pronto: varredura completa (correta, porém mais lenta)
  const { blobs } = await s.list({ prefix: "alunos/" });
  for (const b of blobs) {
    const aluno = await s.get(b.key, { type: "json" });
    if (!aluno || hashDoAluno(aluno) !== hash) continue;
    const curso = aluno.cursoId ? await s.get(`cursos/${aluno.cursoId}`, { type: "json" }) : null;
    const mats = await matriculasDoAluno(s, b.key.slice("alunos/".length));
    if (elegivel(aluno, curso, mats)) return true;
  }
  return false;
}
