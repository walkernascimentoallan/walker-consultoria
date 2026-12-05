// Limpeza diária de registros do portal, conforme docs/politica-retencao.md.
// Não toca em matrículas, pagamentos, reembolsos, chargebacks nem histórico de eventos.
// Pela documentação da Netlify, agendamentos rodam no deploy de produção, não no preview.
// Ativação em produção: pendente de autorização expressa.
import { getStore } from "@netlify/blobs";
import { armazenamento, executarLimpeza } from "../lib/portal-lib.mjs";

export default async () => {
  await executarLimpeza({
    s: armazenamento(),
    limites: getStore({ name: "limites", consistency: "strong" }),
    origem: "agendada",
  });
  return new Response(null, { status: 204 });
};

export const config = { schedule: "@daily" };
