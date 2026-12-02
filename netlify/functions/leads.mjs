// Funil de leads: lista e atualiza a etapa. Protegido por token (LEADS_TOKEN no Netlify).
import { getStore } from "@netlify/blobs";
import { CORS_SITE, igual } from "../lib/seguranca.mjs";
import { sessaoTemp } from "../lib/acesso-temp.mjs";

const ETAPAS = ["novo", "contatado", "agendado", "proposta", "fechado", "perdido"];
const CORS = {
  ...CORS_SITE,
  "access-control-allow-methods": "GET, POST, OPTIONS",
};
const json = (status, body) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store", ...CORS },
  });

export default async (req, context) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  const token = process.env.LEADS_TOKEN;
  const enviado = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
  const porToken = !!token && igual(enviado, token);
  const perfis = (context.clientContext && context.clientContext.user && context.clientContext.user.app_metadata && context.clientContext.user.app_metadata.roles) || [];
  const porLogin = perfis.some(p => ["admin", "secretaria", "coordenacao"].includes(p)) || sessaoTemp(req);
  if (!porToken && !porLogin) return json(401, { erro: "não autorizado" });

  const s = getStore({ name: "leads", consistency: "strong" });

  if (req.method === "GET") {
    const { blobs } = await s.list();
    const itens = await Promise.all(blobs.map(b => s.get(b.key, { type: "json" })));
    itens.sort((a, b) => String(b.criado_em).localeCompare(String(a.criado_em)));
    return json(200, { leads: itens.filter(Boolean), etapas: ETAPAS });
  }

  if (req.method === "POST") {
    let d;
    try { d = await req.json(); } catch { return json(400, { erro: "json inválido" }); }
    if (!d || !d.id || !ETAPAS.includes(d.etapa)) return json(400, { erro: "id e etapa válida são obrigatórios" });
    const atual = await s.get(String(d.id), { type: "json" });
    if (!atual) return json(404, { erro: "lead não encontrado" });
    await s.setJSON(String(d.id), { ...atual, etapa: d.etapa, atualizado_em: new Date().toISOString() });
    return json(200, { ok: true });
  }

  return json(405, { erro: "método não permitido" });
};

export const config = { path: "/api/leads" };
