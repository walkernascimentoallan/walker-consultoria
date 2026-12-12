// Painel da equipe sobre o Portal do Aluno: matrículas por compra, eventos da Kiwify,
// falhas de processamento e reenvio ao AVA. Só lê a loja "portal", exceto o reenvio,
// que reenvia ao AVA o estado atual da matrícula (sem alterar a matrícula).
// Sem dados pessoais além do nome e do RA: o portal guarda e-mail e CPF só como hash.
import CATALOGO from "../portal/catalogo.json" with { type: "json" };
import { avisarEquipe } from "./portal-comunicacao.mjs";

export const LIMITE_EVENTOS = 200;
const HASH_RE = /^[a-f0-9]{64}$/;
const CURSO_RE = /^[a-z0-9-]{1,60}$/;

const tituloCurso = (id) => (CATALOGO.cursos[id] && CATALOGO.cursos[id].titulo) || id;

export async function listarMatriculas(s, { situacao = null, curso = null } = {}) {
  const { blobs } = await s.list({ prefix: "matriculas/" });
  const linhas = [];
  for (const b of blobs) {
    const [, hash, cursoId] = b.key.split("/");
    if (curso && cursoId !== curso) continue;
    const m = await s.get(b.key, { type: "json" });
    if (!m || (situacao && m.situacao !== situacao)) continue;
    const hist = m.historico || [];
    linhas.push({
      id: `${hash}/${cursoId}`,
      curso: cursoId,
      titulo: tituloCurso(cursoId),
      situacao: m.situacao,
      ra: m.ra || null,
      nome: m.nome || "",
      pedido: m.pedido || "",
      adquiridoEm: m.adquirido_em || null,
      ultimaMudanca: hist.length ? hist[hist.length - 1].em : null,
      mudancas: hist.length,
    });
  }
  return linhas.sort((a, b) => String(b.ultimaMudanca || "").localeCompare(String(a.ultimaMudanca || "")));
}

export async function eventosRecentes(s, limite = 100) {
  const { blobs } = await s.list({ prefix: "historico-eventos/" });
  const ordenados = blobs.map((b) => b.key).sort((a, b) => a.split("/").pop().localeCompare(b.split("/").pop())).reverse().slice(0, Math.min(limite, LIMITE_EVENTOS));
  const lista = [];
  for (const chave of ordenados) {
    const e = await s.get(chave, { type: "json" });
    if (!e) continue;
    lista.push({ em: e.em, acao: e.acao, status: e.status, evento: e.evento, pedido: e.pedido, curso: chave.split("/")[2] });
  }
  return lista;
}

// Falhas registradas pelo webhook. Pendente = o mesmo evento ainda não foi processado depois.
export async function falhas(s) {
  const { blobs } = await s.list({ prefix: "falhas/" });
  const lista = [];
  for (const b of blobs) {
    const f = await s.get(b.key, { type: "json" });
    if (!f) continue;
    const resolvida = Boolean(f.idEvento && (await s.get(`eventos/${f.idEvento}`, { type: "json" })));
    lista.push({ em: f.em, curso: f.curso, acao: f.acao, pedido: f.pedido, motivo: f.motivo, resolvida });
  }
  return lista.sort((a, b) => String(b.em).localeCompare(String(a.em)));
}

export async function resumo(s, agora = Date.now()) {
  const mats = await listarMatriculas(s);
  const porSituacao = {};
  const porCurso = {};
  for (const m of mats) {
    porSituacao[m.situacao] = (porSituacao[m.situacao] || 0) + 1;
    porCurso[m.titulo] = porCurso[m.titulo] || { ativa: 0, total: 0 };
    porCurso[m.titulo].total += 1;
    if (m.situacao === "ativa") porCurso[m.titulo].ativa += 1;
  }
  const limite = new Date(agora - 30 * 86400000).toISOString();
  const eventos30 = (await eventosRecentes(s, LIMITE_EVENTOS)).filter((e) => e.em >= limite);
  const eventosPorAcao = {};
  for (const e of eventos30) eventosPorAcao[e.acao] = (eventosPorAcao[e.acao] || 0) + 1;
  const fs = await falhas(s);
  return {
    matriculas: mats.length,
    porSituacao,
    porCurso,
    eventos30dias: eventos30.length,
    eventosPorAcao,
    falhasPendentes: fs.filter((f) => !f.resolvida).length,
    ultimaFalha: fs[0] ? fs[0].em : null,
  };
}

// Registra a falha do webhook (sem dados pessoais) para o painel e para a conciliação.
export async function registrarFalha(s, { idEvento, curso, acao, pedido, motivo, agora = new Date().toISOString() }) {
  const texto = String(motivo || "").replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, "[e-mail]").replace(/\d{11}/g, "[número]").slice(0, 160);
  await s.setJSON(`falhas/${agora}-${String(idEvento || "").slice(0, 16)}`, { idEvento, curso, acao, pedido, motivo: texto, em: agora }, { onlyIfNew: true });
  // Alerta opcional para a equipe (só com ALERTA_EMAIL configurado); nunca impede o registro
  await avisarEquipe("ALERTA_EMAIL", "Falha no processamento de compra do Portal do Aluno",
    `Pedido ${pedido || "sem número"} (${curso}, ${acao}) não foi processado: ${texto}. A Kiwify reenviará o aviso. Veja o painel do Portal do Aluno na Gestão.`);
}

// Reenvia ao AVA o estado atual de uma matrícula (conciliação manual).
export async function reenviarAva(s, id, enviar) {
  const [hash, curso] = String(id || "").split("/");
  if (!HASH_RE.test(hash || "") || !CURSO_RE.test(curso || "")) return { erro: "identificador inválido", status: 400 };
  const m = await s.get(`matriculas/${hash}/${curso}`, { type: "json" });
  if (!m) return { erro: "matrícula não encontrada", status: 404 };
  try {
    await enviar({ alunoRef: hash, cursoId: curso, situacao: m.situacao, pedido: m.pedido || "", ...(m.ra ? { ra: m.ra } : {}) });
  } catch (e) {
    return { erro: "o AVA não confirmou o reenvio", status: 502 };
  }
  return { ok: true, situacao: m.situacao };
}
