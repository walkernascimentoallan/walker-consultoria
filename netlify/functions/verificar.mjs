// Verificação de históricos emitidos.
// POST (equipe ou acesso temporário): registra a emissão com o código.
// GET ?codigo=XXXX (público): confirma se o código existe e devolve os dados básicos.
import { getStore } from "@netlify/blobs";
import { CORS_SITE, limitar, origemValida, texto } from "../lib/seguranca.mjs";
import { sessaoTemp } from "../lib/acesso-temp.mjs";

const PERFIS = ["admin", "secretaria", "coordenacao"];
const CODIGO_RE = /^[A-Z0-9]{8,24}$/;

const json = (status, corpo) =>
  new Response(JSON.stringify(corpo), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store", ...CORS_SITE },
  });

export default async (req, context) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS_SITE });
  const store = getStore({ name: "emissoes", consistency: "strong" });

  if (req.method === "GET") {
    if (!(await limitar(req, "verificar", 60, 3600))) return json(429, { erro: "muitas consultas. Aguarde." });
    const codigo = String(new URL(req.url).searchParams.get("codigo") || "").toUpperCase();
    if (!CODIGO_RE.test(codigo)) return json(400, { erro: "código inválido" });
    const reg = await store.get(codigo, { type: "json" });
    if (!reg) return json(404, { valido: false });
    return json(200, { valido: true, nome: reg.nome, matricula: reg.matricula, curso: reg.curso, emitidoEm: reg.emitidoEm });
  }

  if (req.method !== "POST") return json(405, { erro: "método não permitido" });
  if (!origemValida(req)) return json(403, { erro: "origem não permitida" });

  let usuario = context.clientContext && context.clientContext.user;
  const perfis = (usuario && usuario.app_metadata && usuario.app_metadata.roles) || [];
  const autorizado = (usuario && perfis.some((p) => PERFIS.includes(p))) || sessaoTemp(req);
  if (!autorizado) return json(401, { erro: "não autorizado" });

  let corpo;
  try { corpo = await req.json(); } catch { return json(400, { erro: "dados inválidos" }); }
  const codigo = String((corpo && corpo.codigo) || "").toUpperCase();
  if (!CODIGO_RE.test(codigo)) return json(400, { erro: "código inválido" });

  const reg = {
    nome: texto(corpo.nome, 120),
    matricula: texto(corpo.matricula, 40),
    curso: texto(corpo.curso, 160),
    emitidoEm: new Date().toISOString(),
  };
  await store.setJSON(codigo, reg);
  return json(200, { ok: true });
};

export const config = { path: "/api/verificar" };
