// Prepara o ambiente de teste: hook de Blobs, variáveis, Brevo simulado e AVA real em memória.
import { register } from "node:module";
import { join } from "node:path";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
register("./hook.mjs", import.meta.url);

export const AMBIENTE = {
  KIWIFY_TOKEN: "token-kiwify-homologacao",
  CERT_SALT: "sal-de-teste",
  PORTAL_SEGREDO: "segredo-portal-teste",
  PORTAL_ADMIN_SEGREDO: "admin-portal-teste",
  BREVO_API_KEY: "chave-brevo-teste",
  PORTAL_REMETENTE: "contato@walkerconsultoria.test",
  AVA_URL: "https://ava.teste",
  AVA_SEGREDO: "segredo-ava-teste",
  PORTAL_AVA_SEGREDO: "segredo-ava-teste",
};
Object.assign(process.env, AMBIENTE);

export const mensagens = [];
const fetchOriginal = globalThis.fetch;

// AVA: usa o handler real do repositório sga-ava, branch api-matriculas.
// Procura, nesta ordem: SGA_AVA_DIR, pastas irmãs comuns. Se não achar, falha com instrução clara
// (antes, a pasta era fixa e a falha aparecia como erro 500 em 44 testes).
const CANDIDATOS_AVA = [
  process.env.SGA_AVA_DIR,
  fileURLToPath(new URL("../../../sga-ava-api", import.meta.url)),
  fileURLToPath(new URL("../../../ava-api", import.meta.url)),
  fileURLToPath(new URL("../../../sga-ava", import.meta.url)),
].filter(Boolean);
export const DIR_AVA = CANDIDATOS_AVA.find((d) => existsSync(join(d, "netlify/functions/matriculas.mjs"))) || null;
let avaHandler = null;
export async function carregarAva() {
  if (!DIR_AVA) {
    throw new Error(
      "AVA não encontrado para os testes. Clone o sga-ava na branch api-matriculas e defina SGA_AVA_DIR com a pasta, " +
      "por exemplo: git clone -b api-matriculas https://github.com/walkernascimentoallan/sga-ava ../sga-ava-api"
    );
  }
  if (!avaHandler) {
    avaHandler = (await import(join(DIR_AVA, "netlify/functions/matriculas.mjs"))).default;
  }
  return avaHandler;
}

globalThis.fetch = async (url, init = {}) => {
  const alvo = String(url);
  if (alvo.startsWith("https://api.brevo.com/")) {
    if (!process.env.BREVO_API_KEY) return new Response("sem chave", { status: 401 });
    const corpo = JSON.parse(init.body);
    mensagens.push({ para: corpo.to[0].email, assunto: corpo.subject, texto: corpo.textContent, remetente: corpo.sender.email });
    return new Response(JSON.stringify({ messageId: "teste" }), { status: 201 });
  }
  if (alvo.startsWith(process.env.AVA_URL + "/api/matriculas")) {
    const handler = await carregarAva();
    return handler(new Request(alvo, { method: init.method, headers: init.headers, body: init.body }));
  }
  return fetchOriginal(url, init);
};

export const pronto = true;
