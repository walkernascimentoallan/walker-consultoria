// Funil de leads: lista e atualiza a etapa. Só contas da equipe com permissão "funil" (Netlify Identity).
import { getStore } from "@netlify/blobs";
import { CORS_SITE } from "../lib/seguranca.mjs";
import { identificar, pode } from "../lib/equipe.mjs";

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
  // Sem token compartilhado: só a conta individual da equipe, com a permissão do funil
  const identidade = identificar(context);
  if (!pode(identidade, "funil")) return json(401, { erro: "não autorizado" });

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
