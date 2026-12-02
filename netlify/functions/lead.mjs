// Captação: grava o contato no funil (Netlify Blobs, store "leads") e no Brevo (lista do site).
// Variáveis no Netlify: BREVO_API_KEY e BREVO_LIST_ID.
import { getStore } from "@netlify/blobs";

const json = (status, body) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });

export default async (req) => {
  if (req.method !== "POST") return json(405, { erro: "método não permitido" });

  let dados;
  try {
    dados = await req.json();
  } catch {
    return json(400, { erro: "json inválido" });
  }

  const { nome, email, interesse, consentimento, origem, whatsapp, instituicao, nota } = dados || {};
  if (!email || consentimento !== true) {
    return json(400, { erro: "e-mail e consentimento são obrigatórios" });
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return json(400, { erro: "e-mail inválido" });
  }

  // Funil: guarda o lead no armazenamento próprio, mesmo que o Brevo falhe.
  try {
    const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
    await getStore({ name: "leads", consistency: "strong" }).setJSON(id, {
      id,
      criado_em: new Date().toISOString(),
      nome: String(nome || "").slice(0, 100),
      email: String(email).slice(0, 150),
      whatsapp: String(whatsapp || "").slice(0, 30),
      instituicao: String(instituicao || "").slice(0, 150),
      nota: String(nota || "").slice(0, 10),
      origem: String(origem || "").slice(0, 100),
      interesse: String(interesse || "").slice(0, 50),
      etapa: "novo",
    });
  } catch (e) {
    console.log("lead: falha ao gravar no funil", e && e.message);
  }

  const r = await fetch("https://api.brevo.com/v3/contacts", {
    method: "POST",
    headers: {
      "api-key": process.env.BREVO_API_KEY,
      "content-type": "application/json",
      accept: "application/json",
    },
    body: JSON.stringify({
      email,
      attributes: {
        FIRSTNAME: String(nome || "").slice(0, 100),
        WHATSAPP: String(whatsapp || "").slice(0, 30),
        INSTITUICAO: String(instituicao || "").slice(0, 150),
        NOTA: String(nota || "").slice(0, 10),
        ORIGEM: String(origem || "").slice(0, 100),
        INTERESSE_BOT: String(interesse || "").slice(0, 50),
        ORIGEM_BOT: String(origem || "").slice(0, 100),
        CONSENTIMENTO_DATA: new Date().toISOString(),
      },
      listIds: [Number(process.env.BREVO_LIST_ID)],
      updateEnabled: true,
    }),
  });

  // 201 criado, 204 atualizado
  if (r.status === 201 || r.status === 204) return json(200, { ok: true });
  return json(502, { erro: "falha ao salvar no Brevo", status: r.status });
};

export const config = { path: "/api/lead" };
