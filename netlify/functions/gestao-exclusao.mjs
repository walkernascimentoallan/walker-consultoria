// Exclusão total da Gestão Acadêmica. Só o proprietário, com código enviado ao seu e-mail,
// confirmação digitada e cópia cifrada gravada antes. Ver netlify/lib/exclusao-total.mjs.
// POST {acao:"solicitar"}                          -> envia o código ao proprietário
// POST {acao:"executar", confirmacao, codigo}      -> executa a exclusão total
import { createHash } from "node:crypto";
import { getStore } from "@netlify/blobs";
import { identificar } from "../lib/equipe.mjs";
import { limitarChave, origemValida } from "../lib/seguranca.mjs";
import { Erro, executarExclusaoTotal, solicitarAutorizacao } from "../lib/exclusao-total.mjs";
import { enviarCodigoGestao } from "../lib/portal-email.mjs";
import { json } from "../lib/portal-http.mjs";

export default async (req, context) => {
  if (req.method !== "POST") return json({ ok: false }, 405);
  if (!origemValida(req)) return json({ ok: false, erro: "origem" }, 403);
  const identidade = identificar(context);
  if (!identidade) return json({ ok: false, erro: "não autorizado" }, 401);

  let corpo;
  try { corpo = await req.json(); } catch { return json({ ok: false, erro: "dados inválidos" }, 400); }

  const segredo = process.env.PORTAL_SEGREDO || "";
  if (!segredo) return json({ ok: false, erro: "não configurado" }, 503);
  const codigos = getStore({ name: "equipe", consistency: "strong" });

  if (corpo.acao === "solicitar") {
    const ref = createHash("sha256").update(identidade.quem).digest("hex");
    if (!(await limitarChave("gestao-exclusao-solicitar", ref, 3, 3600))) {
      return json({ ok: false, erro: "muitas solicitações. Aguarde." }, 429);
    }
    const r = await solicitarAutorizacao(codigos, identidade, { segredo, agora: Date.now() });
    if (r.erro) return json({ ok: false, erro: r.erro }, r.status);
    try {
      await enviarCodigoGestao(identidade.quem, r.codigo);
    } catch (e) {
      console.error(JSON.stringify({ evento: "exclusao-codigo-falhou", erro: (e && e.name) || "Erro" }));
      return json({ ok: false, erro: "não foi possível enviar o código" }, 503);
    }
    return json({ ok: true, mensagem: "Código enviado ao e-mail do proprietário. Vale por 10 minutos." });
  }

  if (corpo.acao === "executar") {
    try {
      const r = await executarExclusaoTotal({
        identidade,
        confirmacao: corpo.confirmacao,
        codigo: corpo.codigo,
        codigos,
        origem: "gestao",
        backups: getStore({ name: "backups", consistency: "strong" }),
        dados: getStore({ name: "sistema", consistency: "strong" }),
        segredo,
        chaveBackup: process.env.BACKUP_CHAVE,
      });
      return json({ ok: true, apagados: r.apagados, copia: r.copia_registros.chave });
    } catch (e) {
      if (e instanceof Erro) return json({ ok: false, erro: e.message }, e.status);
      console.error(JSON.stringify({ evento: "exclusao-total-falhou", erro: (e && e.name) || "Erro" }));
      return json({ ok: false, erro: "falha inesperada na exclusão. Não repita a operação: confira os dados e a cópia em backups/pre-exclusao antes de qualquer nova tentativa." }, 500);
    }
  }
  return json({ ok: false, erro: "ação inválida" }, 400);
};

export const config = { path: "/api/gestao/exclusao-total" };
