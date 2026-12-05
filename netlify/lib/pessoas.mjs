// Pessoa e matrículas na Gestão Acadêmica.
// Modelo (loja "sistema"):
//   pessoas/<RA>   {ra, nome, email, cpf, criado_em, atualizado_em}
//                  uma pessoa = um RA, para sempre, independentemente do número de cursos.
//   alunos/<id>    uma MATRÍCULA DE CURSO: {pessoaId (= RA), ra, cursoId, periodo, status,
//                  matricula, dataIngresso, historico[]}. nome/e-mail/CPF são cópias da pessoa,
//                  mantidas pelo servidor (só a pessoa é editada; as cópias seguem).
//   matriculas/<id> matrícula por disciplina (notas), ligada à matrícula de curso (alunoId).
// Regras:
//  - a pessoa é encontrada pela identidade (e-mail + CPF). Quem já tem RA recebe o mesmo RA;
//  - não é possível criar segunda pessoa com um CPF ou e-mail já ligado a outra identidade;
//  - e-mail e CPF não mudam por cadastro de matrícula (use o procedimento de alteração cadastral);
//  - a mesma pessoa não tem duas matrículas no mesmo curso;
//  - o histórico de cada matrícula registra apenas as próprias mudanças.
import { chaveAluno, cpfValido, normEmail, soDigitos } from "./cert-lib.mjs";
import { atribuirRa, buscarIdentidadePorCpf, buscarIndiceEmail, buscarRaDaIdentidade, RA_RE } from "./ra.mjs";

export const LIMITE_HISTORICO_MATRICULA = 200;

// Resolve (ou cria) a pessoa. Devolve { ra, pessoa } ou { erro: "cpf-em-uso" | "email-em-uso" }.
export async function resolverPessoa({ identidades, sistema, nome, email, cpf, raAtual = null, origem = "gestao", agora = new Date().toISOString() }) {
  const e = normEmail(email);
  const c = soDigitos(cpf);
  const hash = e && cpfValido(c) ? chaveAluno(e, c) : null;

  let ra = raAtual && RA_RE.test(raAtual) ? raAtual : null;
  if (!ra && hash) {
    ra = await buscarRaDaIdentidade(identidades, hash);
    if (!ra) {
      // Identidade nova: CPF ou e-mail não podem estar ligados a outra identidade
      const porCpf = await buscarIdentidadePorCpf(identidades, c);
      if (porCpf && (porCpf.ambiguo || porCpf.hash !== hash)) return { erro: "cpf-em-uso" };
      const porEmail = await buscarIndiceEmail(identidades, e);
      if (porEmail && porEmail.hash !== hash) return { erro: "email-em-uso" };
    }
  }
  if (!ra) ra = await atribuirRa(identidades, { hash, email: e || null, cpf: hash ? c : null, origem });

  const chave = `pessoas/${ra}`;
  const anterior = await sistema.get(chave, { type: "json" });
  const pessoa = {
    ra,
    // Cadastro já existente não é alterado por matrícula nova: nome, e-mail e CPF só mudam por edição explícita
    nome: (anterior && anterior.nome) || nome || "",
    email: anterior && anterior.email ? anterior.email : e,
    cpf: anterior && anterior.cpf ? anterior.cpf : c,
    criado_em: (anterior && anterior.criado_em) || agora,
    atualizado_em: agora,
  };
  await sistema.setJSON(chave, pessoa);
  return { ra, pessoa, existia: !!anterior };
}

// Atualiza o nome da pessoa e as cópias em todas as matrículas de curso dela.
export async function propagarPessoa(sistema, ra, campos) {
  const { blobs } = await sistema.list({ prefix: "alunos/" });
  for (const b of blobs) {
    const m = await sistema.get(b.key, { type: "json" });
    if (!m || (m.pessoaId || m.ra) !== ra) continue;
    await sistema.setJSON(b.key, { ...m, ...campos });
  }
}

// Eventos do histórico da matrícula: só o que mudou nela.
export function eventosDaMatricula(atual, novo, quem, agora) {
  const eventos = [];
  if (!atual) return [{ em: agora, quem, acao: "matriculado", cursoId: novo.cursoId, status: novo.status || "Ativo" }];
  for (const campo of ["status", "cursoId", "periodo", "matricula"]) {
    if (String(atual[campo] ?? "") !== String(novo[campo] ?? "")) {
      eventos.push({ em: agora, quem, acao: "alterou", campo, de: atual[campo] ?? null, para: novo[campo] ?? null });
    }
  }
  return eventos;
}

export const historicoAtualizado = (atual, eventos) =>
  [...((atual && atual.historico) || []), ...eventos].slice(-LIMITE_HISTORICO_MATRICULA);

// Matrículas de curso de uma pessoa (pela referência ao RA).
export const matriculasDaPessoa = (lista, ra) => lista.filter((m) => (m.pessoaId || m.ra) === ra);

// Garante a pessoa (pessoas/<RA>) para uma compra aprovada. Se já existe, não altera nada:
// nome, CPF e e-mail cadastrais não mudam por evento de compra.
export async function garantirPessoa(sistema, { ra, nome, email, cpf, agora = new Date().toISOString() }) {
  if (!RA_RE.test(String(ra || ""))) return false;
  const chave = `pessoas/${ra}`;
  if (await sistema.get(chave, { type: "json" })) return false;
  await sistema.setJSON(chave, {
    ra,
    nome: String(nome || "").trim().slice(0, 160),
    email: normEmail(email),
    cpf: soDigitos(cpf),
    criado_em: agora,
    atualizado_em: agora,
    origem: "compra",
  });
  return true;
}
