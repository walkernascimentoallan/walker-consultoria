// Gestão: painel do Portal do Aluno (matrículas por compra, pagamentos e integrações).
// GET  /api/gestao/portal?item=resumo | matriculas[&situacao=&curso=] | eventos | falhas   (perfil com "ler")
// POST /api/gestao/portal {acao:"reenviar-ava", id:"<hash>/<curso>"}                     (perfil com "configurar")
// Conta individual do Netlify Identity, como o restante da Gestão.
import { identificar, pode } from "../lib/equipe.mjs";
import { origemValida } from "../lib/seguranca.mjs";
import { armazenamento } from "../lib/portal-lib.mjs";
import { enviarAva } from "../lib/ava-cliente.mjs";
import { eventosRecentes, falhas, listarMatriculas, reenviarAva, resumo } from "../lib/portal-gestao.mjs";
import { ultimasLimpezas } from "../lib/portal-lib.mjs";
import { getStore } from "@netlify/blobs";
import {
  indicadoresUso, lojaComunicacao, publicarComunicado, responderChamado, todosChamados, todosComunicados, validarComunicado,
} from "../lib/portal-comunicacao.mjs";

const json = (status, corpo) => new Response(JSON.stringify(corpo), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

export default async (req, context) => {
  const identidade = identificar(context);
  if (!identidade) return json(401, { erro: "não autorizado" });
  const s = armazenamento();

  if (req.method === "GET") {
    if (!pode(identidade, "ler")) return json(403, { erro: "sem permissão" });
    const url = new URL(req.url);
    const item = url.searchParams.get("item") || "resumo";
    if (item === "resumo") return json(200, { ok: true, ...(await resumo(s)), limpezas: await ultimasLimpezas(s, 3) });
    if (item === "matriculas") {
      return json(200, { ok: true, matriculas: await listarMatriculas(s, { situacao: url.searchParams.get("situacao"), curso: url.searchParams.get("curso") }) });
    }
    if (item === "eventos") return json(200, { ok: true, eventos: await eventosRecentes(s) });
    if (item === "falhas") return json(200, { ok: true, falhas: await falhas(s) });
    if (item === "suporte") return json(200, { ok: true, chamados: await todosChamados(lojaComunicacao()) });
    if (item === "comunicados") return json(200, { ok: true, comunicados: await todosComunicados(lojaComunicacao()) });
    if (item === "uso") {
      return json(200, { ok: true, ...(await indicadoresUso({
        portal: s, provas: getStore({ name: "provas", consistency: "strong" }),
        emissoes: getStore({ name: "emissoes", consistency: "strong" }), comunicacao: lojaComunicacao(),
      })) });
    }
    return json(400, { erro: "item inválido" });
  }

  if (req.method !== "POST") return json(405, { erro: "método não permitido" });
  if (!origemValida(req)) return json(403, { erro: "origem não permitida" });
  let corpo;
  try { corpo = await req.json(); } catch { return json(400, { erro: "dados inválidos" }); }
  // Comunicados e respostas de suporte: perfis que gravam na Gestão
  if (corpo.acao === "publicar-comunicado" || corpo.acao === "responder-suporte") {
    if (!pode(identidade, "gravar")) return json(403, { erro: "sem permissão" });
    if (corpo.acao === "publicar-comunicado") {
      const erros = validarComunicado(corpo);
      if (erros.length) return json(422, { erros });
      return json(200, { ok: true, comunicado: await publicarComunicado(lojaComunicacao(), corpo, identidade.quem) });
    }
    const r = await responderChamado(lojaComunicacao(), corpo.id, corpo.resposta, identidade.quem);
    return r.erro ? json(r.status, { erro: r.erro }) : json(200, r);
  }
  if (!pode(identidade, "configurar")) return json(403, { erro: "sem permissão" });
  if (corpo.acao !== "reenviar-ava") return json(400, { erro: "ação inválida" });
  const r = await reenviarAva(s, corpo.id, enviarAva);
  if (r.erro) return json(r.status, { erro: r.erro });
  console.log(JSON.stringify({ evento: "gestao-reenvio-ava", quem: identidade.quem, situacao: r.situacao }));
  return json(200, r);
};

export const config = { path: "/api/gestao/portal" };
