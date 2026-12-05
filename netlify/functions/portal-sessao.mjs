// GET: cursos do aluno autenticado (materiais só para matrícula ativa).
// DELETE: encerra a sessão.
import {
  armazenamento, ativas, cookieDaRequisicao, matriculasDo, revogarSessao, validarSessao,
} from "../lib/portal-lib.mjs";
import { origemValida } from "../lib/seguranca.mjs";
import { json } from "../lib/portal-http.mjs";
import { gestaoAtivaPorHash } from "../lib/acesso-identificador.mjs";
import { buscarRaDaIdentidade, lojaIdentidades } from "../lib/ra.mjs";
import CATALOGO from "../portal/catalogo.json" with { type: "json" };

const LIMPAR = "portal_sessao=; Path=/api/portal; HttpOnly; Secure; SameSite=Strict; Max-Age=0";

export default async (req) => {
  const segredo = process.env.PORTAL_SEGREDO || "";
  if (req.method === "DELETE") {
    if (!origemValida(req)) return json({ ok: false, erro: "origem" }, 403);
    // Revoga no servidor: o cookie copiado deixa de valer imediatamente
    await revogarSessao(armazenamento(), cookieDaRequisicao(req), segredo);
    return json({ ok: true }, 200, { "set-cookie": LIMPAR });
  }
  if (req.method !== "GET") return json({ ok: false }, 405);

  const sessao = await validarSessao(armazenamento(), cookieDaRequisicao(req), segredo);
  if (!sessao) return json({ ok: false, erro: "sessão inexistente ou expirada" }, 401);

  const ids = Object.keys(CATALOGO.cursos);
  const matriculas = await matriculasDo(armazenamento(), sessao.alunoHash, ids);
  const gestao = matriculas.length ? false : await gestaoAtivaPorHash(sessao.alunoHash);
  if (!matriculas.length && !gestao) return json({ ok: false, erro: "sem matrículas" }, 403);
  const ra = await buscarRaDaIdentidade(lojaIdentidades(), sessao.alunoHash);

  const nome = (matriculas.find((m) => m.nome) || {}).nome || "";
  const cursos = matriculas.map((m) => {
    const curso = CATALOGO.cursos[m.cursoId];
    const liberado = m.situacao === "ativa";
    const materiais = liberado
      ? curso.materiais.map((x) => (x.tipo === "video"
          ? { id: x.id, titulo: x.titulo, tipo: x.tipo, url: x.url || "" }
          : { id: x.id, titulo: x.titulo, tipo: x.tipo, baixar: `/api/portal/material?curso=${m.cursoId}&id=${x.id}` }))
      : [];
    return {
      id: m.cursoId,
      titulo: curso.titulo,
      situacao: m.situacao,
      adquirido_em: m.adquirido_em || null,
      materiais,
    };
  });

  return json({ ok: true, ra: ra || null, nome, cursos, ativas: ativas(matriculas).length });
};

export const config = { path: "/api/portal/sessao" };
