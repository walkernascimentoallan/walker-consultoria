// Disparo de WhatsApp pela API oficial (Meta Cloud API), só para leads com consentimento.
// Ações: criar (monta a fila a partir do funil), enviar (envia um lote respeitando o limite diário), listar.
// Variáveis no Netlify: WHATSAPP_TOKEN, WHATSAPP_PHONE_ID, WA_LIMITE_DIARIO (padrão 50), WA_LOTE (padrão 20).
import { getStore } from "@netlify/blobs";
import { CORS_SITE } from "../lib/seguranca.mjs";
import { nomeDoErro, protegerErros } from "../lib/erros.mjs";

const CORS = {
  ...CORS_SITE,
  "access-control-allow-methods": "GET, POST, OPTIONS",
};
const json = (status, body) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store", ...CORS },
  });

const hoje = () => new Date().toISOString().slice(0, 10);
const telefone = t => {
  let d = String(t || "").replace(/\D/g, "");
  if (d.length === 10 || d.length === 11) d = "55" + d;
  return /^55\d{10,11}$/.test(d) ? d : null;
};

async function criar(filaStore, leadsStore, etapa, modelo) {
  const { blobs: leadBlobs } = await leadsStore.list();
  const leads = (await Promise.all(leadBlobs.map(b => leadsStore.get(b.key, { type: "json" })))).filter(Boolean);
  const { blobs: filaBlobs } = await filaStore.list();
  const itensFila = (await Promise.all(filaBlobs.filter(b => !b.key.startsWith("contador/")).map(b => filaStore.get(b.key, { type: "json" })))).filter(Boolean);
  const jaNaFila = new Set(itensFila.filter(i => i.modelo === modelo).map(i => i.leadId));
  let criados = 0, ignorados = 0;
  for (const l of leads) {
    if (etapa && l.etapa !== etapa) continue;
    const tel = telefone(l.whatsapp);
    if (!tel || jaNaFila.has(l.id)) { ignorados++; continue; }
    const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
    await filaStore.setJSON(id, { id, leadId: l.id, telefone: tel, nome: l.nome, modelo, status: "pendente", criado_em: new Date().toISOString() });
    criados++;
  }
  return { criados, ignorados };
}

async function enviar(filaStore, lote, limiteDia) {
  const contador = (await filaStore.get("contador/" + hoje(), { type: "json" })) || { n: 0 };
  const restante = Math.max(0, limiteDia - contador.n);
  if (restante === 0) return { enviados: 0, motivo: "limite diário atingido" };

  const { blobs } = await filaStore.list();
  const pendentes = [];
  for (const b of blobs) {
    if (pendentes.length >= Math.min(lote, restante)) break;
    if (b.key.startsWith("contador/")) continue;
    const it = await filaStore.get(b.key, { type: "json" });
    if (it && it.status === "pendente") pendentes.push(it);
  }

  let enviados = 0, falhas = 0;
  for (const it of pendentes) {
    try {
      const r = await fetch(`https://graph.facebook.com/v20.0/${process.env.WHATSAPP_PHONE_ID}/messages`, {
        method: "POST",
        headers: { authorization: "Bearer " + process.env.WHATSAPP_TOKEN, "content-type": "application/json" },
        body: JSON.stringify({
          messaging_product: "whatsapp",
          to: it.telefone,
          type: "template",
          template: { name: it.modelo, language: { code: "pt_BR" } },
        }),
      });
      const corpo = await r.json();
      if (r.ok) {
        await filaStore.setJSON(it.id, { ...it, status: "enviado", enviado_em: new Date().toISOString(), msg_id: corpo.messages && corpo.messages[0] && corpo.messages[0].id });
        enviados++;
      } else {
        // Só código, nunca a mensagem da Meta (pode citar telefone, e-mail ou token)
        const codigo = corpo.error && Number.isInteger(corpo.error.code) ? "_" + corpo.error.code : "";
        await filaStore.setJSON(it.id, { ...it, status: "falhou", erro: "api_" + r.status + codigo });
        falhas++;
      }
    } catch (e) {
      console.log("whatsapp: falha de envio", nomeDoErro(e));
      await filaStore.setJSON(it.id, { ...it, status: "falhou", erro: "falha_de_envio" });
      falhas++;
    }
  }
  await filaStore.setJSON("contador/" + hoje(), { n: contador.n + enviados });
  return { enviados, falhas, restante_hoje: restante - enviados };
}

const tratar = async (req, context) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  const u = context.clientContext && context.clientContext.user;
  const porAdmin = !!(u && u.app_metadata && Array.isArray(u.app_metadata.roles) && u.app_metadata.roles.includes("admin"));
  if (!porAdmin) return json(401, { erro: "não autorizado" });

  const fila = getStore({ name: "wa_fila", consistency: "strong" });
  const leads = getStore({ name: "leads", consistency: "strong" });

  if (req.method === "GET") {
    const { blobs } = await fila.list();
    const itens = (await Promise.all(blobs.filter(b => !b.key.startsWith("contador/")).map(b => fila.get(b.key, { type: "json" })))).filter(Boolean);
    const cont = {};
    itens.forEach(i => { cont[i.status] = (cont[i.status] || 0) + 1; });
    return json(200, { total: itens.length, por_status: cont, limite_diario: Number(process.env.WA_LIMITE_DIARIO) || 50 });
  }

  if (req.method === "POST") {
    let d;
    try { d = await req.json(); } catch { return json(400, { erro: "json inválido" }); }
    if (d.acao === "criar") {
      if (!d.modelo) return json(400, { erro: "modelo (nome do template aprovado na Meta) é obrigatório" });
      return json(200, await criar(fila, leads, d.etapa || null, d.modelo));
    }
    if (d.acao === "enviar") {
      if (!process.env.WHATSAPP_TOKEN || !process.env.WHATSAPP_PHONE_ID) return json(503, { erro: "indisponível" });
      const lote = Math.min(Number(d.lote) || Number(process.env.WA_LOTE) || 20, 50);
      return json(200, await enviar(fila, lote, Number(process.env.WA_LIMITE_DIARIO) || 50));
    }
    return json(400, { erro: "acao deve ser criar ou enviar" });
  }

  return json(405, { erro: "método não permitido" });
};

export default protegerErros("whatsapp", tratar, CORS);

export const config = { path: "/api/whatsapp" };
