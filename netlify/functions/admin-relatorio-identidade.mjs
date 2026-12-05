// GET /api/admin/relatorio-identidade: contagens de identidade e de dependência do acesso anterior.
// Só administrador ou proprietário. Não contém CPF, e-mail nem nome.
import { getStore } from "@netlify/blobs";
import { identificar, pode } from "../lib/equipe.mjs";
import { lojaIdentidades } from "../lib/ra.mjs";
import { armazenamento } from "../lib/portal-lib.mjs";
import { gerarRelatorio } from "../lib/relatorio-identidade.mjs";
import CATALOGO from "../portal/catalogo.json" with { type: "json" };

const json = (status, corpo) =>
  new Response(JSON.stringify(corpo), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });

export default async (req, context) => {
  if (req.method !== "GET") return json(405, { ok: false });
  const identidade = identificar(context);
  if (!identidade) return json(401, { ok: false, erro: "não autorizado" });
  if (!pode(identidade, "configurar")) return json(403, { ok: false, erro: "sem permissão" });
  const relatorio = await gerarRelatorio({
    identidades: lojaIdentidades(),
    portal: armazenamento(),
    sistema: getStore({ name: "sistema", consistency: "strong" }),
    catalogoIds: Object.keys(CATALOGO.cursos),
  });
  return json(200, { ok: true, relatorio });
};

export const config = { path: "/api/admin/relatorio-identidade" };
