// Limpeza manual protegida e monitoramento.
// GET  : últimos resumos de execução (data, duração, contagens, status).
// POST : executa a limpeza agora; com ?simular=1 só conta, sem apagar.
// Exige Authorization: Bearer <PORTAL_ADMIN_SEGREDO>.
import { getStore } from "@netlify/blobs";
import { armazenamento, executarLimpeza, ultimasLimpezas } from "../lib/portal-lib.mjs";
import { igual } from "../lib/seguranca.mjs";
import { json } from "../lib/portal-http.mjs";

export default async (req) => {
  const segredo = process.env.PORTAL_ADMIN_SEGREDO || "";
  const token = (req.headers.get("authorization") || "").replace(/^Bearer /, "");
  if (!segredo || !igual(token, segredo)) return json({ ok: false, erro: "não autorizado" }, 401);

  const s = armazenamento();
  if (req.method === "GET") {
    return json({ ok: true, execucoes: await ultimasLimpezas(s) });
  }
  if (req.method === "POST") {
    const simular = new URL(req.url).searchParams.get("simular") === "1";
    const registro = await executarLimpeza({
      s,
      limites: getStore({ name: "limites", consistency: "strong" }),
      origem: "manual",
      simular,
    });
    const ok = registro.status === "ok";
    return json({ ok, registro }, ok ? 200 : 500);
  }
  return json({ ok: false }, 405);
};

export const config = { path: "/api/portal/admin/limpeza" };
