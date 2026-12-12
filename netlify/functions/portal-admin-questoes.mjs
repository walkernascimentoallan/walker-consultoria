// Banco de questões e configuração das provas (uso administrativo).
// Authorization: Bearer <PORTAL_ADMIN_SEGREDO>.
// PUT    /api/portal/admin/questoes?curso=&disciplina=   corpo: { questoes: [...] }  → grava (valida cada uma)
// PUT    /api/portal/admin/questoes?curso=&disciplina=&config=1  corpo: { tentativas, minutos, composicao, notaMaxima }
// GET    /api/portal/admin/questoes?curso=&disciplina=   → resumo do banco por dificuldade e se a prova está pronta
// Não há exclusão em massa. Questões não são apagadas por esta rota.
import { json } from "../lib/portal-http.mjs";
import { igual } from "../lib/seguranca.mjs";
import { bancoDa, configDa, idValido, lojaProvas, validarQuestao } from "../lib/portal-provas.mjs";
import { validarBanco, NIVEIS_DIFICULDADE } from "../lib/sga-ava/prova.mjs";

const MAX_POR_ENVIO = 200;

export default async (req) => {
  const esperado = process.env.PORTAL_ADMIN_SEGREDO || "";
  const recebido = (req.headers.get("authorization") || "").replace(/^Bearer /, "");
  if (!esperado || !igual(recebido, esperado)) return json({ ok: false, erro: "não autorizado" }, 401);

  const url = new URL(req.url);
  const curso = url.searchParams.get("curso") || "";
  const disciplina = url.searchParams.get("disciplina") || "";
  if (!idValido(curso) || !idValido(disciplina)) return json({ ok: false, erro: "curso e disciplina obrigatórios" }, 400);
  const s = lojaProvas();

  if (req.method === "GET") {
    const banco = await bancoDa(s, curso, disciplina);
    const cfg = await configDa(s, curso, disciplina);
    const porNivel = Object.fromEntries(NIVEIS_DIFICULDADE.map((n) => [n, banco.filter((q) => q.dificuldade === n).length]));
    const pendencias = validarBanco(banco, cfg.composicao);
    return json({ ok: true, total: banco.length, porNivel, config: cfg, pronta: pendencias.length === 0, pendencias });
  }
  if (req.method !== "PUT") return json({ ok: false }, 405);

  let corpo;
  try { corpo = await req.json(); } catch { return json({ ok: false, erro: "dados inválidos" }, 400); }

  if (url.searchParams.get("config") === "1") {
    const cfg = {
      tentativas: corpo.tentativas, minutos: corpo.minutos, notaMaxima: corpo.notaMaxima,
      composicao: corpo.composicao,
    };
    if (cfg.composicao && Object.keys(cfg.composicao).some((k) => !NIVEIS_DIFICULDADE.includes(k) || !Number.isInteger(cfg.composicao[k]) || cfg.composicao[k] < 0)) {
      return json({ ok: false, erro: "composição inválida" }, 422);
    }
    await s.setJSON(`config/${curso}/${disciplina}`, cfg);
    return json({ ok: true, config: await configDa(s, curso, disciplina) });
  }

  const questoes = Array.isArray(corpo.questoes) ? corpo.questoes : [];
  if (!questoes.length || questoes.length > MAX_POR_ENVIO) return json({ ok: false, erro: `envie de 1 a ${MAX_POR_ENVIO} questões` }, 422);
  const erros = questoes.map((q, i) => ({ i, id: q && q.id, erros: validarQuestao(q) })).filter((x) => x.erros.length);
  if (erros.length) return json({ ok: false, erros }, 422);
  for (const q of questoes) {
    await s.setJSON(`banco/${curso}/${disciplina}/${q.id}`, {
      enunciado: String(q.enunciado).trim(), dificuldade: q.dificuldade,
      alternativas: q.alternativas.map((a) => ({ texto: String(a.texto).trim(), correta: a.correta === true })),
      atualizada_em: new Date().toISOString(),
    });
  }
  return json({ ok: true, gravadas: questoes.length });
};

export const config = { path: "/api/portal/admin/questoes" };
