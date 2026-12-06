// Lojas do Netlify Blobs por ambiente.
// Produção usa os nomes atuais. Deploy Preview, branch deploy e dev usam o prefixo "preview-".
// Só o caminho context.deploy.context é aceito. Ausente ou não reconhecido: lança erro antes de qualquer acesso.
import { getStore } from "@netlify/blobs";

const PREFIXO = "preview-";
const CONTEXTOS_CONHECIDOS = ["production", "deploy-preview", "branch-deploy", "dev"];

export function ambiente(context) {
  const valor = context && context.deploy ? context.deploy.context : undefined;
  if (typeof valor !== "string" || !CONTEXTOS_CONHECIDOS.includes(valor)) {
    throw new Error("ambiente de deploy desconhecido");
  }
  return valor;
}

export function nomeDaLoja(nome, context) {
  return ambiente(context) === "production" ? nome : PREFIXO + nome;
}

export function loja(nome, context, opcoes = { consistency: "strong" }) {
  return getStore({ name: nomeDaLoja(nome, context), ...opcoes });
}
