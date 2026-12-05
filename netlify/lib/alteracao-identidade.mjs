// Alteração cadastral de e-mail e/ou CPF de um aluno, sem criar uma segunda identidade.
// Regras:
//  - o RA é o mesmo antes e depois; a identidade muda de hash e o RA passa a apontar para ela;
//  - só é aceita se o novo e-mail e o novo CPF não estiverem ligados a outra identidade;
//  - exige confirmação por código enviado ao e-mail atual E ao novo (feito no endpoint);
//  - a sessão antiga deixa de valer (marcador movida/<hash antigo>);
//  - a pessoa (pessoas/<RA>) e as matrículas de curso dela são atualizadas juntas;
//  - esta versão NÃO altera alunos com matrícula no portal ou certificado emitido: a realocação
//    no AVA e nos certificados ainda não existe. Esses casos ficam bloqueados com motivo claro.
// Os passos não são atômicos. Uma falha no meio deixa registro em log e pede revisão manual.
import { chaveAluno, cpfValido, normEmail, soDigitos } from "./cert-lib.mjs";
import { EMAIL_RE } from "./seguranca.mjs";
import {
  buscarIndiceEmail, buscarIdentidadePorCpf, buscarRa, indexarCpfIdentidade, indexarEmailIdentidade,
  removerIndiceCpf, removerIndiceEmail, RA_RE,
} from "./ra.mjs";
import { chaveMatricula } from "./portal-lib.mjs";
import { hashDoAluno, recalcularAluno } from "./vinculo-academico.mjs";
import { createHash } from "node:crypto";

const recusa = (motivo, mensagem) => ({ ok: false, motivo, mensagem });

// Chaves dos dois códigos de confirmação (um para o e-mail atual, outro para o novo)
export const chavesConfirmacao = (antigo, novo) => ({
  atual: createHash("sha256").update(`alteracao-atual|${antigo}|${novo}`).digest("hex"),
  novo: createHash("sha256").update(`alteracao-novo|${antigo}|${novo}`).digest("hex"),
});

async function alunosDaIdentidade(sistema, hash) {
  const { blobs } = await sistema.list({ prefix: "alunos/" });
  const achados = [];
  for (const b of blobs) {
    const a = await sistema.get(b.key, { type: "json" });
    if (a && hashDoAluno(a) === hash) achados.push({ id: b.key.slice("alunos/".length), ...a });
  }
  return achados;
}

// Planeja a alteração sem gravar nada. Devolve { ok, plano, interno } ou { ok:false, motivo, mensagem }.
export async function planejarAlteracao({ identidades, sistema, portal, certificados, cursoIds = [], ra, novoEmail, novoCpf }) {
  const email = normEmail(novoEmail);
  const cpf = soDigitos(novoCpf);
  if (!RA_RE.test(String(ra || ""))) return recusa("ra-invalido", "RA inválido.");
  if (!EMAIL_RE.test(email) || !cpfValido(cpf)) return recusa("dados-invalidos", "Informe um e-mail e um CPF válidos.");

  const reg = await buscarRa(identidades, ra);
  if (!reg || !reg.hash) return recusa("ra-inexistente", "RA não encontrado.");
  const antigo = reg.hash;
  const novo = chaveAluno(email, cpf);
  if (novo === antigo) return recusa("sem-mudanca", "Os dados informados são os mesmos já cadastrados.");

  // Nunca criar segunda identidade: o novo e-mail e o novo CPF não podem estar com outra identidade
  if (await identidades.get(`id/${novo}`, { type: "json" })) {
    return recusa("identidade-existente", "Já existe outra identidade com estes dados. A unificação exige procedimento manual.");
  }
  const idxEmail = await buscarIndiceEmail(identidades, email);
  if (idxEmail && idxEmail.hash !== antigo) return recusa("email-em-uso", "Este e-mail já está ligado a outro cadastro.");
  const idxCpf = await buscarIdentidadePorCpf(identidades, cpf);
  if (idxCpf && (idxCpf.ambiguo || idxCpf.hash !== antigo)) return recusa("cpf-em-uso", "Este CPF já está ligado a outro cadastro.");

  // Rede de segurança: cadastros da Gestão com o mesmo CPF ou e-mail, ainda sem índice
  const alunos = await alunosDaIdentidade(sistema, antigo);
  const { blobs } = await sistema.list({ prefix: "alunos/" });
  for (const b of blobs) {
    const a = await sistema.get(b.key, { type: "json" });
    if (!a) continue;
    if (soDigitos(a.cpf) === cpf && hashDoAluno(a) !== antigo) return recusa("cpf-em-uso", "Este CPF já está ligado a outro cadastro.");
    if (normEmail(a.email) === email && hashDoAluno(a) !== antigo) return recusa("email-em-uso", "Este e-mail já está ligado a outro cadastro.");
  }

  let matriculasPortal = 0;
  for (const cursoId of cursoIds) {
    if (await portal.get(chaveMatricula(antigo, cursoId), { type: "json" })) matriculasPortal += 1;
  }
  const { blobs: certs } = await certificados.list({ prefix: `alunos/${antigo}/` });

  const bloqueios = [];
  if (matriculasPortal > 0) bloqueios.push("exige-realocacao-ava");
  if (certs.length > 0) bloqueios.push("exige-revisao-certificados");

  return {
    ok: true,
    plano: {
      ra,
      cadastrosNaGestao: alunos.length,
      matriculasNoPortal: matriculasPortal,
      certificados: certs.length,
      bloqueios,
      podeAplicar: bloqueios.length === 0,
    },
    interno: { antigo, novo, email, cpf, reg, alunos },
  };
}

// Aplica a alteração. Recalcula o plano antes; não confia em plano anterior.
export async function aplicarAlteracao({ identidades, sistema, portal, certificados, cursoIds, ra, novoEmail, novoCpf, quem }) {
  const p = await planejarAlteracao({ identidades, sistema, portal, certificados, cursoIds, ra, novoEmail, novoCpf });
  if (!p.ok) return p;
  if (!p.plano.podeAplicar) return recusa(p.plano.bloqueios[0], "Esta alteração não pode ser aplicada automaticamente.");
  const { antigo, novo, email, cpf, reg, alunos } = p.interno;
  const agora = new Date().toISOString();

  // 1. Identidade nova (falha aqui não altera nada)
  const criada = await identidades.setJSON(`id/${novo}`, { ra, email }, { onlyIfNew: true });
  if (criada && criada.modified === false) return recusa("identidade-existente", "Já existe outra identidade com estes dados.");
  // 2. RA aponta para a identidade nova
  await identidades.setJSON(`ra/${ra}`, { ...reg, hash: novo, email, alterado_em: agora });
  // 3. Índices de e-mail e CPF
  await removerIndiceEmail(identidades, reg.email, antigo);
  await indexarEmailIdentidade(identidades, email, novo);
  for (const a of alunos) if (soDigitos(a.cpf)) await removerIndiceCpf(identidades, a.cpf, antigo);
  await indexarCpfIdentidade(identidades, cpf, novo);
  // 4. Identidade antiga: sai e fica marcada, para sessões antigas deixarem de valer
  await identidades.delete(`id/${antigo}`);
  await identidades.setJSON(`movida/${antigo}`, { para: novo, em: agora });
  // 5. Pessoa (um RA) recebe o e-mail e o CPF novos; as matrículas de curso seguem as cópias
  const chavePessoa = `pessoas/${ra}`;
  const pessoa = await sistema.get(chavePessoa, { type: "json" });
  if (pessoa) await sistema.setJSON(chavePessoa, { ...pessoa, email, cpf, atualizado_em: agora });
  for (const a of alunos) {
    const { id, ...registro } = a;
    await sistema.setJSON(`alunos/${id}`, { ...registro, email, cpf });
    await recalcularAluno(sistema, id);
  }
  // 6. Auditoria, sem CPF nem e-mail
  await sistema.setJSON(`log/${agora}-alterar-identidade`, {
    quem, op: "alterar-identidade", ra, cadastros: alunos.length, em: agora,
  });
  return { ok: true, cadastros: alunos.length };
}
