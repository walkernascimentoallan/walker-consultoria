// Variáveis de ambiente obrigatórias. Sem elas, o build não publica.
export const OBRIGATORIAS = [
  "KIWIFY_TOKEN",
  "CERT_SALT",
  "PORTAL_SEGREDO",
  "PORTAL_ADMIN_SEGREDO",
  "BREVO_API_KEY",
  "PORTAL_REMETENTE",
  "AVA_URL",
  "AVA_SEGREDO",
];

// Devolve os nomes que faltam ou estão vazios. Nunca devolve os valores.
export function faltando(env = process.env) {
  return OBRIGATORIAS.filter((nome) => !String(env[nome] || "").trim());
}
