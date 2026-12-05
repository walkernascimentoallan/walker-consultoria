// POST /api/admin/alterar-identidade
//  {ra, novoEmail, novoCpf, etapa:"planejar"}                          -> mostra o plano e envia um código ao e-mail atual e ao novo
//  {ra, novoEmail, novoCpf, etapa:"aplicar", codigoAtual, codigoNovo}  -> confere os dois códigos e aplica
// Só administrador ou proprietário (permissão "configurar"). Nunca devolve códigos, CPF ou e-mail.
import { getStore } from "@netlify/blobs";
import { identificar, pode } from "../lib/equipe.mjs";
import { lojaIdentidades, buscarRa } from "../lib/ra.mjs";
import { armazenamento, conferirCodigo, emitirCodigo } from "../lib/portal-lib.mjs";
import { enviarCodigo } from "../lib/portal-email.mjs";
import { planejarAlteracao, aplicarAlteracao, chavesConfirmacao } from "../lib/alteracao-identidade.mjs";
import { normEmail, soDigitos } from "../lib/cert-lib.mjs";
import { store as certificados } from "../lib/cert-lib.mjs";
import CATALOGO from "../portal/catalogo.json" with { type: "json" };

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
  try { corpo = await req.json(); } catch { return json(400, { ok: false, erro: "dados inválidos" }); }
  const ra = String(corpo.ra || "").trim();
  const base = {
    identidades: lojaIdentidades(),
    sistema: getStore({ name: "sistema", consistency: "strong" }),
    portal: armazenamento(),
    certificados: certificados(),
    cursoIds: Object.keys(CATALOGO.cursos),
    ra,
    novoEmail: normEmail(corpo.novoEmail),
    novoCpf: soDigitos(corpo.novoCpf),
  };
  const segredo = process.env.PORTAL_SEGREDO || "";

  if (corpo.etapa === "planejar") {
    const p = await planejarAlteracao(base);
    if (!p.ok) return json(422, { ok: false, motivo: p.motivo, erro: p.mensagem });
    // Confirmação nos dois e-mails: o atual (quem controla a conta hoje) e o novo
    const antigoReg = await buscarRa(base.identidades, ra);
    const emailAtual = (await base.identidades.get(`id/${p.interno.antigo}`, { type: "json" }))?.email || antigoReg.email;
    const chaves = chavesConfirmacao(p.interno.antigo, p.interno.novo);
    const codigoAtual = await emitirCodigo(base.portal, chaves.atual, segredo);
    const codigoNovo = await emitirCodigo(base.portal, chaves.novo, segredo);
    await enviarCodigo(emailAtual, codigoAtual);
    await enviarCodigo(base.novoEmail, codigoNovo);
    return json(200, { ok: true, etapa: "codigos-enviados", plano: p.plano });
  }

  if (corpo.etapa === "aplicar") {
    const p = await planejarAlteracao(base);
    if (!p.ok) return json(422, { ok: false, motivo: p.motivo, erro: p.mensagem });
    // Bloqueios antes dos códigos: não gasta confirmação numa alteração que não pode ser aplicada
    if (!p.plano.podeAplicar) {
      return json(422, { ok: false, motivo: p.plano.bloqueios[0], erro: "Esta alteração não pode ser aplicada automaticamente." });
    }
    // Um código correto é consumido mesmo que o outro esteja errado: nesse caso, peça novos códigos
    const chaves = chavesConfirmacao(p.interno.antigo, p.interno.novo);
    const confereAtual = await conferirCodigo(base.portal, chaves.atual, String(corpo.codigoAtual || ""), segredo);
    if (!confereAtual.ok) return json(401, { ok: false, erro: "Código incorreto, expirado ou esgotado. Peça novos códigos." });
    const confereNovo = await conferirCodigo(base.portal, chaves.novo, String(corpo.codigoNovo || ""), segredo);
    if (!confereNovo.ok) return json(401, { ok: false, erro: "Código incorreto, expirado ou esgotado. Peça novos códigos." });
    const r = await aplicarAlteracao({ ...base, quem: identidade.quem });
    if (!r.ok) return json(422, { ok: false, motivo: r.motivo, erro: r.mensagem });
    return json(200, { ok: true, etapa: "aplicada", plano: p.plano });
  }

  return json(400, { ok: false, erro: "etapa inválida" });
};

export const config = { path: "/api/admin/alterar-identidade" };
