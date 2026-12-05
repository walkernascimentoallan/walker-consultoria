// Envia o estado da matrícula para a API do AVA. Assinatura HMAC-SHA256 de "carimbo.corpo".
// Sem AVA_URL ou AVA_SEGREDO o envio falha: a compra fica pendente e a Kiwify reenvia.
import { createHmac } from "node:crypto";

export async function enviarAva(evento) {
  const url = process.env.AVA_URL || "";
  const segredo = process.env.AVA_SEGREDO || "";
  if (!url || !segredo) throw new Error("integração com o AVA não configurada");

  const corpo = JSON.stringify(evento);
  const carimbo = String(Date.now());
  const assinatura = createHmac("sha256", segredo).update(`${carimbo}.${corpo}`).digest("hex");

  const r = await fetch(`${url.replace(/\/$/, "")}/api/matriculas`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-carimbo": carimbo, "x-assinatura": assinatura },
    body: corpo,
    redirect: "error",
  });
  if (!r.ok) throw new Error(`AVA respondeu ${r.status}`);
  return r.json();
}
