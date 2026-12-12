// Provas do aluno.
// GET  /api/portal/provas                         → provas disponíveis (disciplinas em curso com banco pronto)
// POST /api/portal/provas {acao:"iniciar",   matricula, disciplina}                 → inicia ou retoma
// POST /api/portal/provas {acao:"responder", matricula, disciplina, provaId, questao, resposta} → salva
// POST /api/portal/provas {acao:"enviar",    matricula, disciplina, provaId}         → corrige (idempotente)
// O gabarito nunca sai do servidor. O tempo é controlado pelo servidor.
import { json } from "../lib/portal-http.mjs";
import { limitarChave, origemValida } from "../lib/seguranca.mjs";
import { dadosAcademicos, lojaSistema, sessaoComRa } from "../lib/portal-academico.mjs";
import { enviar, iniciar, lojaProvas, provasDisponiveis, responder } from "../lib/portal-provas.mjs";

const MSG = { 401: "sessão inexistente ou expirada", 404: "sem cadastro acadêmico" };

export default async (req) => {
  if (req.method !== "GET" && req.method !== "POST") return json({ ok: false }, 405);
  const s = await sessaoComRa(req);
  if (s.erro) return json({ ok: false, erro: MSG[s.erro] }, s.erro);
  const academico = await dadosAcademicos(lojaSistema(), s.ra, s.alunoHash);
  if (!academico) return json({ ok: false, erro: MSG[404] }, 404);
  const provas = lojaProvas();

  if (req.method === "GET") return json({ ok: true, provas: await provasDisponiveis(provas, academico) });

  if (!origemValida(req)) return json({ ok: false, erro: "origem" }, 403);
  if (!(await limitarChave("portal-provas", s.ra, 600, 3600))) return json({ ok: false, erro: "muitas requisições. Aguarde." }, 429);
  let corpo;
  try { corpo = await req.json(); } catch { return json({ ok: false, erro: "dados inválidos" }, 400); }
  const acoes = { iniciar, responder, enviar };
  const acao = acoes[corpo && corpo.acao];
  if (!acao) return json({ ok: false, erro: "ação inválida" }, 400);
  const r = await acao(provas, academico, corpo);
  if (r.erro) return json({ ok: false, erro: r.erro, ...(r.resultado ? { resultado: r.resultado } : {}) }, r.status);
  return json(r);
};

export const config = { path: "/api/portal/provas" };
