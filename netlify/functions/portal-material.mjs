// GET ?curso=&id=: entrega o PDF só para quem tem matrícula ativa naquele curso.
import {
  acessoAoMaterial, armazenamento, armazenamentoMateriais, cookieDaRequisicao,
  matriculasDo, registrarAcesso, validarSessao,
} from "../lib/portal-lib.mjs";
import { json } from "../lib/portal-http.mjs";
import { identidadeMovida, lojaIdentidades } from "../lib/ra.mjs";
import CATALOGO from "../portal/catalogo.json" with { type: "json" };

const CABECALHOS_ERRO = { "x-robots-tag": "noindex" };

export default async (req) => {
  if (req.method !== "GET") return json({ ok: false }, 405);

  const segredo = process.env.PORTAL_SEGREDO || "";
  const sessao = await validarSessao(armazenamento(), cookieDaRequisicao(req), segredo);
  if (sessao && await identidadeMovida(lojaIdentidades(), sessao.alunoHash)) return json({ ok: false, erro: "sessão inexistente ou expirada" }, 401);
  if (!sessao) return json({ ok: false, erro: "sessão inexistente ou expirada" }, 401, CABECALHOS_ERRO);

  const url = new URL(req.url);
  const cursoId = url.searchParams.get("curso") || "";
  const materialId = url.searchParams.get("id") || "";

  const s = armazenamento();
  const matriculas = await matriculasDo(s, sessao.alunoHash, Object.keys(CATALOGO.cursos));
  const acesso = acessoAoMaterial(matriculas, cursoId, CATALOGO, materialId);
  if (!acesso.ok) {
    const status = acesso.motivo === "sem_matricula" ? 403 : 404;
    return json({ ok: false, erro: "material indisponível para esta conta" }, status, CABECALHOS_ERRO);
  }
  if (acesso.material.tipo !== "pdf") {
    return json({ ok: false, erro: "este material é um vídeo; use o link do portal" }, 404, CABECALHOS_ERRO);
  }

  const arquivo = await armazenamentoMateriais().get(`${cursoId}/${acesso.material.arquivo}`, { type: "arrayBuffer" });
  if (!arquivo) return json({ ok: false, erro: "arquivo ainda não disponível" }, 404, CABECALHOS_ERRO);

  await registrarAcesso(s, sessao.alunoHash, cursoId, materialId);
  return new Response(arquivo, {
    status: 200,
    headers: {
      "content-type": "application/pdf",
      "content-disposition": `attachment; filename="${acesso.material.arquivo}"`,
      "cache-control": "private, no-store",
      "x-robots-tag": "noindex",
    },
  });
};

export const config = { path: "/api/portal/material" };
