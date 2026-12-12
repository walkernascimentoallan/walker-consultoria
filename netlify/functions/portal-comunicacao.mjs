// Comunicação do aluno.
// GET  /api/portal/comunicacao?item=comunicados | suporte
// POST /api/portal/comunicacao {acao:"suporte", assunto, mensagem}
// Exige sessão. Comunicados: os gerais e os dos cursos do aluno (portal e Gestão).
import { json } from "../lib/portal-http.mjs";
import { limitarChave, origemValida } from "../lib/seguranca.mjs";
import { armazenamento, matriculasDo } from "../lib/portal-lib.mjs";
import { dadosAcademicos, lojaSistema, sessaoComRa } from "../lib/portal-academico.mjs";
import { abrirChamado, avisarEquipe, chamadosDoRa, comunicadosDoAluno, lojaComunicacao, validarChamado } from "../lib/portal-comunicacao.mjs";
import CATALOGO from "../portal/catalogo.json" with { type: "json" };

export default async (req) => {
  if (req.method !== "GET" && req.method !== "POST") return json({ ok: false }, 405);
  const s = await sessaoComRa(req);
  if (s.erro === 401) return json({ ok: false, erro: "sessão inexistente ou expirada" }, 401);
  const loja = lojaComunicacao();

  if (req.method === "GET") {
    const item = new URL(req.url).searchParams.get("item") || "comunicados";
    if (item === "comunicados") {
      const compras = s.alunoHash ? await matriculasDo(armazenamento(), s.alunoHash, Object.keys(CATALOGO.cursos)) : [];
      const academico = s.ra ? await dadosAcademicos(lojaSistema(), s.ra, s.alunoHash) : null;
      return json({ ok: true, comunicados: await comunicadosDoAluno(loja, {
        cursosPortal: compras.filter((m) => m.situacao === "ativa").map((m) => m.cursoId),
        cursosGestao: academico ? academico.matriculas.map((m) => m.curso.id) : [],
      }) });
    }
    if (item === "suporte") {
      if (!s.ra) return json({ ok: true, chamados: [] });
      return json({ ok: true, chamados: await chamadosDoRa(loja, s.ra) });
    }
    return json({ ok: false, erro: "item inválido" }, 400);
  }

  if (!origemValida(req)) return json({ ok: false, erro: "origem" }, 403);
  if (!s.ra) return json({ ok: false, erro: "sem cadastro acadêmico" }, 404);
  let corpo;
  try { corpo = await req.json(); } catch { return json({ ok: false, erro: "dados inválidos" }, 400); }
  if (corpo.acao !== "suporte") return json({ ok: false, erro: "ação inválida" }, 400);
  const erros = validarChamado(corpo);
  if (erros.length) return json({ ok: false, erros }, 422);
  if (!(await limitarChave("portal-suporte", s.ra, 5, 3600))) return json({ ok: false, erro: "muitos chamados em pouco tempo. Aguarde." }, 429);
  const pessoa = await lojaSistema().get(`pessoas/${s.ra}`, { type: "json" });
  const chamado = await abrirChamado(loja, { ra: s.ra, nome: pessoa ? pessoa.nome : "", assunto: corpo.assunto, mensagem: corpo.mensagem });
  await avisarEquipe("SUPORTE_EMAIL", `Novo chamado do Portal do Aluno: ${chamado.assunto}`,
    `RA ${chamado.ra} abriu um chamado. Responda pelo painel da Gestão (Portal do Aluno > Suporte).`);
  return json({ ok: true, chamado: { id: chamado.id, assunto: chamado.assunto, estado: chamado.estado, em: chamado.em } });
};

export const config = { path: "/api/portal/comunicacao" };
