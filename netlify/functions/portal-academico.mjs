// Portal do Aluno: dados acadêmicos lidos da Gestão Acadêmica.
// GET  /api/portal/academico                 → dados, matrículas de curso, disciplinas, notas e resumo
// GET  /api/portal/academico?item=certificados → certificados emitidos
// POST /api/portal/academico  {documento: "historico"|"declaracao", matricula: "<id>"}
//      → documento com código verificável em /verificar (registro na loja "emissoes")
// Sempre exige sessão válida. Só devolve dados do RA da sessão.
import { json } from "../lib/portal-http.mjs";
import { limitarChave, origemValida } from "../lib/seguranca.mjs";
import {
  certificadosDoRa, dadosAcademicos, emitirDocumento, lojaCertificados, lojaEmissoes, lojaSistema, sessaoComRa,
} from "../lib/portal-academico.mjs";

const MSG = { 401: "sessão inexistente ou expirada", 404: "sem cadastro acadêmico" };

export default async (req) => {
  if (req.method !== "GET" && req.method !== "POST") return json({ ok: false }, 405);
  const s = await sessaoComRa(req);
  if (s.erro) return json({ ok: false, erro: MSG[s.erro] }, s.erro);

  const sistema = lojaSistema();
  if (req.method === "GET") {
    const item = new URL(req.url).searchParams.get("item");
    if (item === "certificados") {
      return json({ ok: true, certificados: await certificadosDoRa(sistema, lojaCertificados(), s.ra) });
    }
    if (item) return json({ ok: false, erro: "item inválido" }, 400);
    const dados = await dadosAcademicos(sistema, s.ra, s.alunoHash);
    if (!dados) return json({ ok: false, erro: MSG[404] }, 404);
    return json({ ok: true, ...dados });
  }

  // Emissão de documento
  if (!origemValida(req)) return json({ ok: false, erro: "origem" }, 403);
  if (!(await limitarChave("portal-documento", s.ra, 20, 3600))) return json({ ok: false, erro: "muitas emissões. Tente mais tarde." }, 429);
  let corpo;
  try { corpo = await req.json(); } catch { return json({ ok: false, erro: "dados inválidos" }, 400); }
  const dados = await dadosAcademicos(sistema, s.ra, s.alunoHash);
  if (!dados) return json({ ok: false, erro: MSG[404] }, 404);
  const r = await emitirDocumento({
    dados, tipo: String(corpo.documento || ""), matriculaId: String(corpo.matricula || ""), emissoes: lojaEmissoes(),
  });
  if (r.erro) return json({ ok: false, erro: r.erro }, r.status);
  return json({ ok: true, ...r.documento });
};

export const config = { path: "/api/portal/academico" };
