// Migração dos RAs da Gestão. Regras:
//  - um RA válido já existente é preservado; nunca é trocado;
//  - aluno sem RA recebe um novo, pela mesma sequência do servidor;
//  - conflito (RA duplicado, RA de outra identidade, identidade com outro RA) não é corrigido automaticamente:
//    fica no relatório para decisão humana.
// Com aplicar=false, nada é gravado. O relatório nunca contém CPF nem e-mail.
import { chaveAluno, cpfValido, normEmail, soDigitos } from "./cert-lib.mjs";
import { atribuirRa, diagnosticarVinculo, vincularRaExistente, RA_RE } from "./ra.mjs";

export async function migrarRas({ identidades, alunos, aplicar = false }) {
  const relatorio = { total: alunos.length, mantidos: 0, vinculados: 0, emitidos: 0, conflitos: [] };
  const gravar = []; // {alunoId, ra}: RAs novos a registrar na Gestão
  const usados = new Set();

  for (const aluno of alunos) {
    const email = aluno.email ? normEmail(aluno.email) : null;
    const hash = email && cpfValido(soDigitos(aluno.cpf)) ? chaveAluno(email, aluno.cpf) : null;

    if (aluno.ra && RA_RE.test(aluno.ra)) {
      if (usados.has(aluno.ra)) {
        relatorio.conflitos.push({ alunoId: aluno.id, motivo: "ra-duplicado-na-gestao" });
        continue;
      }
      usados.add(aluno.ra);
      const diagnostico = await diagnosticarVinculo(identidades, { ra: aluno.ra, hash });
      if (!diagnostico.ok) {
        relatorio.conflitos.push({ alunoId: aluno.id, motivo: diagnostico.motivo });
        continue;
      }
      if (aplicar) {
        await vincularRaExistente(identidades, { ra: aluno.ra, hash, email, origem: "gestao", alunoId: aluno.id });
      }
      if (diagnostico.acao === "ja-vinculado") relatorio.mantidos += 1;
      else relatorio.vinculados += 1;
      continue;
    }

    // Sem RA válido: emite um novo. Só grava quando aplicar=true.
    if (aplicar) {
      const ra = await atribuirRa(identidades, { hash, email, origem: "gestao", alunoId: aluno.id });
      gravar.push({ alunoId: aluno.id, ra });
    }
    relatorio.emitidos += 1;
  }

  return { relatorio, gravar };
}
