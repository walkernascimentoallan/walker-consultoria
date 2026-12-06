// Captação: grava o contato no funil (Netlify Blobs, store "leads") e no Brevo (lista do site).
// Proteções: origem do site, limite por IP, tamanho máximo do corpo, validação e limite de tamanho dos campos.
// Variáveis no Netlify: BREVO_API_KEY e BREVO_LIST_ID.
import { getStore } from "@netlify/blobs";
import { CORS_SITE, EMAIL_RE, limitar, origemValida, texto } from "../lib/seguranca.mjs";
import { nomeDoErro, protegerErros } from "../lib/erros.mjs";

const json = (status, body) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store", ...CORS_SITE },
  });

const tratar = async (req, context) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS_SITE });
  if (req.method !== "POST") return json(405, { erro: "método não permitido" });
  if (!origemValida(req)) return json(403, { erro: "origem não permitida" });

  const tamanho = Number(req.headers.get("content-length") || 0);
  if (tamanho > 10000) return json(413, { erro: "conteúdo muito grande" });

  // No máximo 15 envios por hora por IP
  if (!(await limitar(req, "lead", 15, 3600))) {
    return json(429, { erro: "muitas tentativas. Tente de novo mais tarde." });
  }

  let dados;
  try {
    dados = await req.json();
  } catch {
    return json(400, { erro: "json inválido" });
  }
  if (!dados || typeof dados !== "object") return json(400, { erro: "dados inválidos" });

  // Campo oculto para robôs: se vier preenchido, finge sucesso e não grava nada
  if (dados.website) return json(200, { ok: true });

  if (dados.consentimento !== true) return json(400, { erro: "consentimento é obrigatório" });

  const email = texto(dados.email, 150).toLowerCase();
  if (!EMAIL_RE.test(email)) return json(400, { erro: "e-mail inválido" });

  const nome = texto(dados.nome, 120);
  const whatsapp = texto(dados.whatsapp, 20).replace(/\D/g, "");
  if (whatsapp && (whatsapp.length < 10 || whatsapp.length > 13)) {
    return json(400, { erro: "WhatsApp inválido" });
  }
  const instituicao = texto(dados.instituicao, 150);
  const nota = texto(dados.nota, 10);
  const origem = texto(dados.origem, 60);
  const interesse = texto(dados.interesse, 50);

  // Funil: guarda o lead no armazenamento próprio, mesmo que o Brevo falhe.
  try {
    const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
    await getStore({ name: "leads", consistency: "strong" }).setJSON(id, {
      id,
      criado_em: new Date().toISOString(),
      nome,
      email,
      whatsapp,
      instituicao,
      nota,
      origem,
      interesse,
      etapa: "novo",
    });
  } catch (e) {
    console.log("lead: falha ao gravar no funil", nomeDoErro(e));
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
        FIRSTNAME: nome,
        WHATSAPP: whatsapp,
        INSTITUICAO: instituicao,
        NOTA: nota,
        ORIGEM: origem,
        INTERESSE_BOT: interesse,
        ORIGEM_BOT: origem,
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

export default protegerErros("lead", tratar, CORS_SITE);

export const config = { path: "/api/lead" };
