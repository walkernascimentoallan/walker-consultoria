// Resolve o identificador digitado no login (RA ou e-mail) para a identidade do aluno.
// O RA sozinho não abre conta: quem resolve só indica para onde o código vai.
import { getStore } from "@netlify/blobs";
import { chaveAluno, cpfValido, normEmail, soDigitos } from "./cert-lib.mjs";
import { RA_RE, buscarIdentidadePorEmail, buscarRa } from "./ra.mjs";

// Devolve { hash, email, via } ou null. O e-mail devolvido é sempre o cadastrado.
export async function resolverIdentificador(identidades, valor) {
  const v = String(valor || "").trim();
  if (RA_RE.test(v)) {
    const registro = await buscarRa(identidades, v);
    if (!registro || !registro.hash || !registro.email) return null;
    return { hash: registro.hash, email: registro.email, via: "ra" };
  }
  const email = normEmail(v);
  if (email.includes("@")) {
    const hash = await buscarIdentidadePorEmail(identidades, email);
    if (!hash) return null;
    return { hash, email, via: "email" };
  }
  return null;
}

// Aluno da Gestão com situação "Ativo" cuja identidade é este hash.
// Permite acesso ao portal para alunos da graduação, mesmo sem compra na Kiwify.
export async function gestaoAtivaPorHash(hash) {
  const sistema = getStore({ name: "sistema", consistency: "strong" });
  const { blobs } = await sistema.list({ prefix: "alunos/" });
  for (const b of blobs) {
    const aluno = await sistema.get(b.key, { type: "json" });
    if (!aluno || aluno.status !== "Ativo" || !aluno.email || !cpfValido(soDigitos(aluno.cpf))) continue;
    if (chaveAluno(aluno.email, aluno.cpf) === hash) return true;
  }
  return false;
}

