// Proteção de dados pessoais na Gestão: CPF e e-mail mascarados por padrão.
// O valor completo só sai para quem tem a permissão "dados_completos" e pede explicitamente
// (?completo=1). Cada uso desse modo é registrado na auditoria, sem o valor.
// Valores mascarados contêm "*": o servidor nunca os grava como dado novo.
import { pode } from "./equipe.mjs";

export const mascaraCpf = (cpf) => {
  const d = String(cpf || "").replace(/\D/g, "");
  return d.length === 11 ? `***.***.***-${d.slice(9)}` : "";
};

export const mascaraEmail = (email) => {
  const e = String(email || "").trim();
  const at = e.indexOf("@");
  if (at < 1) return "";
  const usuario = e.slice(0, at);
  const visivel = usuario.length > 2 ? usuario.slice(0, 2) : usuario.slice(0, 1);
  return `${visivel}***${e.slice(at)}`;
};

// Campos pessoais que saem mascarados na listagem
export function mascararRegistro(dado) {
  if (!dado || typeof dado !== "object") return dado;
  const out = { ...dado };
  if ("cpf" in out) out.cpf = mascaraCpf(out.cpf);
  if ("email" in out) out.email = mascaraEmail(out.email);
  return out;
}

export const podeVerCompleto = (identidade) => pode(identidade, "dados_completos");

// Um valor é "não alterado" se estiver mascarado (veio da listagem) ou vazio.
export const ehMascarado = (valor) => typeof valor === "string" && valor.includes("*");
