// Sessão de acesso temporário (senha guardada na variável ACESSO_TEMPORARIO).
// O cookie é assinado com HMAC e expira em 12 horas. Nada fica guardado no servidor.
import { createHmac } from "node:crypto";
import { igual } from "./seguranca.mjs";

const NOME = "acesso_tmp";
const HORAS = 12;
const segredo = () => process.env.ACESSO_TEMPORARIO || "";
const assinar = (exp) => createHmac("sha256", segredo()).update(String(exp)).digest("hex");

export function cookieNovo() {
  const exp = Date.now() + HORAS * 3600 * 1000;
  return `${NOME}=${exp}.${assinar(exp)}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${HORAS * 3600}`;
}

export const cookieLimpo = `${NOME}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0`;

export function sessaoTemp(req) {
  if (!segredo()) return false;
  const cabecalho = req.headers.get("cookie") || "";
  const m = cabecalho.match(new RegExp("(?:^|;\\s*)" + NOME + "=([^;]+)"));
  if (!m) return false;
  const [exp, mac] = m[1].split(".");
  if (!exp || !mac || Number(exp) < Date.now()) return false;
  return igual(mac, assinar(exp));
}
