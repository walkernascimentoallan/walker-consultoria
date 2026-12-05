// Migração dos RAs da Gestão. Regras:
//  - um RA válido já existente é preservado; nunca é trocado;
//  - aluno sem RA recebe um novo, pela mesma sequência do servidor;
//  - o mesmo RA em dois cadastros da Gestão é normal quando é da MESMA pessoa (mesma identidade,
//    um cadastro por curso). Conflito é RA usado por identidades diferentes;
//  - conflito não é corrigido automaticamente: fica no relatório para decisão humana.
// Com aplicar=false, nada é gravado. O relatório nunca contém CPF nem e-mail.
import { chaveAluno, cpfValido, normEmail, soDigitos } from "./cert-lib.mjs";
import { atribuirRa, diagnosticarVinculo, vincularRaExistente, RA_RE } from "./ra.mjs";

export async function migrarRas({ identidades, alunos, aplicar = false }) {
  const relatorio = { total: alunos.length, mantidos: 0, vinculados: 0, emitidos: 0, conflitos: [] };
  const gravar = []; // {alunoId, ra}: RAs novos a registrar na Gestão
  const hashDoRa = new Map(); // RA já visto na Gestão -> hash da identidade dele

  for (const aluno of alunos) {
    const email = aluno.email ? normEmail(aluno.email) : null;
    const cpf = soDigitos(aluno.cpf);
    const hash = email && cpfValido(cpf) ? chaveAluno(email, cpf) : null;
    const cpfIndice = hash ? cpf : null;

    if (aluno.ra && RA_RE.test(aluno.ra)) {
      if (hashDoRa.has(aluno.ra)) {
        // Mesmo RA em outro cadastro: só é conflito se for outra pessoa
        if (hash && hashDoRa.get(aluno.ra) === hash) {
          relatorio.mantidos += 1;
          if (aplicar) await vincularRaExistente(identidades, { ra: aluno.ra, hash, email, cpf: cpfIndice, origem: "gestao", alunoId: aluno.id });
          continue;
        }
        relatorio.conflitos.push({ alunoId: aluno.id, motivo: "ra-duplicado-na-gestao" });
        continue;
      }
      hashDoRa.set(aluno.ra, hash);
      const diagnostico = await diagnosticarVinculo(identidades, { ra: aluno.ra, hash });
      if (!diagnostico.ok) {
        relatorio.conflitos.push({ alunoId: aluno.id, motivo: diagnostico.motivo });
        continue;
      }
      if (aplicar) {
        await vincularRaExistente(identidades, { ra: aluno.ra, hash, email, cpf: cpfIndice, origem: "gestao", alunoId: aluno.id });
      }
      if (diagnostico.acao === "ja-vinculado") relatorio.mantidos += 1;
      else relatorio.vinculados += 1;
      continue;
    }

    // Sem RA válido: emite um novo (ou reaproveita o da mesma identidade). Só grava quando aplicar=true.
    if (aplicar) {
      const ra = await atribuirRa(identidades, { hash, email, cpf: cpfIndice, origem: "gestao", alunoId: aluno.id });
      gravar.push({ alunoId: aluno.id, ra });
      hashDoRa.set(ra, hash);
    }
    relatorio.emitidos += 1;
  }

  return { relatorio, gravar };
}

// Conta (e, se aplicar, preenche) o RA nas matrículas que ainda não o têm.
// Gestão: matrícula herda o RA do aluno. Portal: matrícula herda o RA da identidade.
export async function preencherRaNasMatriculas({ identidades, sistema, portal, aplicar = false }) {
  const relatorio = { gestao: { semRa: 0, preenchidas: 0 }, portal: { semRa: 0, preenchidas: 0 } };

  const { blobs: mats } = await sistema.list({ prefix: "matriculas/" });
  for (const b of mats) {
    const m = await sistema.get(b.key, { type: "json" });
    if (!m || m.ra) continue;
    relatorio.gestao.semRa += 1;
    const aluno = await sistema.get(`alunos/${m.alunoId}`, { type: "json" });
    if (!aluno || !aluno.ra) continue;
    if (aplicar) await sistema.setJSON(b.key, { ...m, ra: aluno.ra });
    relatorio.gestao.preenchidas += 1;
  }

  const { blobs: pmats } = await portal.list({ prefix: "matriculas/" });
  for (const b of pmats) {
    const partes = b.key.split("/");
    if (partes.length !== 3) continue;
    const m = await portal.get(b.key, { type: "json" });
    if (!m || m.ra) continue;
    relatorio.portal.semRa += 1;
    const id = await identidades.get(`id/${partes[1]}`, { type: "json" });
    if (!id || !id.ra) continue;
    if (aplicar) await portal.setJSON(b.key, { ...m, ra: id.ra });
    relatorio.portal.preenchidas += 1;
  }
  return relatorio;
}

// Cria o registro de pessoa (pessoas/<RA>) para matrículas antigas que ainda não o têm,
// e aponta a matrícula para a pessoa. Com aplicar=false, só conta.
export async function preencherPessoas({ sistema, aplicar = false }) {
  const relatorio = { semPessoa: 0, criadas: 0 };
  const { blobs } = await sistema.list({ prefix: "alunos/" });
  for (const b of blobs) {
    const a = await sistema.get(b.key, { type: "json" });
    if (!a || a.pessoaId || !a.ra) continue;
    relatorio.semPessoa += 1;
    const chave = `pessoas/${a.ra}`;
    if (aplicar) {
      if (!(await sistema.get(chave, { type: "json" }))) {
        await sistema.setJSON(chave, {
          ra: a.ra, nome: a.nome || "", email: normEmail(a.email), cpf: soDigitos(a.cpf),
          criado_em: new Date().toISOString(), atualizado_em: new Date().toISOString(),
        });
        relatorio.criadas += 1;
      }
      await sistema.setJSON(b.key, { ...a, pessoaId: a.ra });
    }
  }
  return relatorio;
}
