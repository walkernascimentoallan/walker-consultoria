// Armazenamento do Gestão Acadêmica (cursos, alunos, matrículas, configuração).
// Só responde a usuários logados com um destes perfis: admin, secretaria, coordenacao.
import { getStore } from "@netlify/blobs";

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "authorization, content-type",
  "access-control-allow-methods": "GET, POST, OPTIONS"
};
const PERFIS = ["admin", "secretaria", "coordenacao"];
const json = (status, corpo) => new Response(JSON.stringify(corpo), {
  status, headers: { "content-type": "application/json; charset=utf-8", ...CORS }
});

export default async (req, context) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  const usuario = context.clientContext && context.clientContext.user;
  if (!usuario) return json(401, { erro: "não autorizado" });
  const perfis = (usuario.app_metadata && usuario.app_metadata.roles) || [];
  if (!perfis.some(p => PERFIS.includes(p))) return json(403, { erro: "sem permissão" });

  const s = getStore({ name: "sistema", consistency: "strong" });

  if (req.method === "GET") {
    const col = new URL(req.url).searchParams.get("col");
    if (!col) return json(400, { erro: "coleção não informada" });
    const { blobs } = await s.list({ prefix: col + "/" });
    const docs = await Promise.all(blobs.map(async b => ({
      id: b.key.slice(col.length + 1),
      data: await s.get(b.key, { type: "json" })
    })));
    return json(200, { docs });
  }

  if (req.method === "POST") {
    const { op, col, id, data } = await req.json();
    if (!col || !id) return json(400, { erro: "dados incompletos" });
    const chave = col + "/" + id;
    if (op === "delete") { await s.delete(chave); return json(200, { ok: true }); }
    if (op === "set") { await s.setJSON(chave, data || {}); return json(200, { ok: true }); }
    if (op === "update") {
      const atual = (await s.get(chave, { type: "json" })) || {};
      await s.setJSON(chave, { ...atual, ...(data || {}) });
      return json(200, { ok: true });
    }
    return json(400, { erro: "operação inválida" });
  }

  return json(405, { erro: "método não permitido" });
};

export const config = { path: "/api/dados" };
