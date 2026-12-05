// POST /api/admin/migrar-ra  {aplicar: false}  (padrão: só simula)
// Só administrador ou proprietário. Não corrige conflitos: eles aparecem no relatório.
import { getStore } from "@netlify/blobs";
import { identificar, pode } from "../lib/equipe.mjs";
import { lojaIdentidades } from "../lib/ra.mjs";
import { migrarRas } from "../lib/migracao-ra.mjs";

const json = (status, corpo) =>
  new Response(JSON.stringify(corpo), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });

export default async (req, context) => {
  if (req.method !== "POST") return json(405, { ok: false });
  const identidade = identificar(context);
  if (!identidade) return json(401, { ok: false, erro: "não autorizado" });
  if (!pode(identidade, "configurar")) return json(403, { ok: false, erro: "sem permissão" });

  let corpo;
  try { corpo = await req.json(); } catch { corpo = {}; }
  const aplicar = corpo.aplicar === true;

  const sistema = getStore({ name: "sistema", consistency: "strong" });
  const { blobs } = await sistema.list({ prefix: "alunos/" });
  const alunos = await Promise.all(
    blobs.map(async (b) => ({ ...(await sistema.get(b.key, { type: "json" })), id: b.key.slice("alunos/".length) })),
  );

  const { relatorio, gravar } = await migrarRas({ identidades: lojaIdentidades(), alunos, aplicar });

  if (aplicar) {
    for (const { alunoId, ra } of gravar) {
      const atual = alunos.find((a) => a.id === alunoId);
      const { id: _id, ...registro } = atual;
      await sistema.setJSON(`alunos/${alunoId}`, { ...registro, ra });
    }
    const agora = new Date().toISOString();
    await sistema.setJSON(`log/${agora}-migrar-ra`, {
      quem: identidade.quem,
      perfis: identidade.perfis.join(","),
      op: "migrar-ra",
      total: relatorio.total,
      emitidos: relatorio.emitidos,
      vinculados: relatorio.vinculados,
      conflitos: relatorio.conflitos.length,
      em: agora,
    });
  }

  return json(200, { ok: true, aplicado: aplicar, relatorio });
};

export const config = { path: "/api/admin/migrar-ra" };
