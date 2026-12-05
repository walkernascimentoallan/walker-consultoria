// Resolve o identificador digitado no login (RA ou e-mail) para a identidade do aluno.
// O RA sozinho não abre conta: quem resolve só indica para onde o código vai.
import { getStore } from "@netlify/blobs";
import { normEmail } from "./cert-lib.mjs";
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

export const lojaSistema = () => getStore({ name: "sistema", consistency: "strong" });
