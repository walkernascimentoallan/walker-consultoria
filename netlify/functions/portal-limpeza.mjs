// Limpeza diária de registros do portal: sessões expiradas ou revogadas, pedidos de código
// e contadores de limite antigos. Não toca em eventos, acessos nem histórico (auditoria).
// Pela documentação da Netlify, agendamentos rodam no deploy de produção, não no preview.
import { getStore } from "@netlify/blobs";
import { armazenamento, limparRegistros } from "../lib/portal-lib.mjs";
import { json } from "../lib/portal-http.mjs";

export default async () => {
  await limparRegistros(armazenamento(), Date.now(), getStore({ name: "limites", consistency: "strong" }));
  return json({ ok: true });
};

export const config = { schedule: "@daily" };
