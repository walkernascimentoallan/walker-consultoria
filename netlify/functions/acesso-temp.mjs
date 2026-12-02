// Entrada com a senha temporária: POST {senha} cria a sessão; GET diz se há sessão; DELETE encerra.
import { CORS_SITE, igual, limitar, origemValida } from "../lib/seguranca.mjs";
import { cookieLimpo, cookieNovo, sessaoTemp } from "../lib/acesso-temp.mjs";

const json = (status, corpo, extra = {}) =>
  new Response(JSON.stringify(corpo), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store", ...CORS_SITE, ...extra },
  });

export default async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS_SITE });
  if (!origemValida(req)) return json(403, { erro: "origem não permitida" });

  if (req.method === "GET") return json(200, { ok: sessaoTemp(req) });
  if (req.method === "DELETE") return json(200, { ok: true }, { "set-cookie": cookieLimpo });
  if (req.method !== "POST") return json(405, { erro: "método não permitido" });

  if (!(await limitar(req, "acessotmp", 10, 900))) {
    return json(429, { erro: "muitas tentativas. Aguarde alguns minutos." });
  }
  const segredo = process.env.ACESSO_TEMPORARIO || "";
  if (!segredo) return json(503, { erro: "acesso temporário não configurado" });

  let corpo;
  try { corpo = await req.json(); } catch { return json(400, { erro: "dados inválidos" }); }
  if (!igual(String((corpo && corpo.senha) || ""), segredo)) return json(401, { erro: "senha incorreta" });
  return json(200, { ok: true }, { "set-cookie": cookieNovo() });
};

export const config = { path: "/api/acesso-temp" };
