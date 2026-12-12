// Comunicação do Portal do Aluno: comunicados da equipe, chamados de suporte e alertas.
// Loja "comunicacao":
//   comunicados/<iso>-<id>   { titulo, texto, publico, autor, em }   publico: "todos" | "portal:<curso>" | "gestao:<curso>"
//   suporte/<iso>-<id>       { ra, nome, assunto, mensagem, estado, resposta, respondidoPor, respondidoEm, em }
// Sem CPF nem e-mail nos registros. O e-mail de aviso (opcional) só sai se as variáveis existirem.
import { randomUUID } from "node:crypto";
import { getStore } from "@netlify/blobs";

export const lojaComunicacao = () => getStore({ name: "comunicacao", consistency: "strong" });
const PUBLICO_RE = /^(todos|portal:[a-z0-9-]{1,60}|gestao:[a-z0-9-]{1,60})$/i;
const limpo = (v, max) => String(v ?? "").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").trim().slice(0, max);

export function validarComunicado(c) {
  const erros = [];
  if (limpo(c.titulo, 140).length < 3) erros.push("título de 3 a 140 caracteres");
  if (limpo(c.texto, 4000).length < 5) erros.push("texto de 5 a 4000 caracteres");
  if (!PUBLICO_RE.test(String(c.publico || ""))) erros.push("público inválido (todos, portal:<curso> ou gestao:<curso>)");
  return erros;
}

export async function publicarComunicado(s, c, autor, agora = new Date().toISOString()) {
  const id = `${agora}-${randomUUID().slice(0, 8)}`;
  const reg = { titulo: limpo(c.titulo, 140), texto: limpo(c.texto, 4000), publico: String(c.publico), autor, em: agora };
  await s.setJSON(`comunicados/${id}`, reg, { onlyIfNew: true });
  return { id, ...reg };
}

async function listar(s, prefixo) {
  const { blobs } = await s.list({ prefix: prefixo });
  const itens = await Promise.all(blobs.map(async (b) => ({ id: b.key.slice(prefixo.length), ...(await s.get(b.key, { type: "json" })) })));
  return itens.filter((x) => x && x.em).sort((a, b) => b.em.localeCompare(a.em));
}

export const todosComunicados = (s) => listar(s, "comunicados/");

// Comunicados que um aluno vê: "todos" + cursos comprados no portal + cursos da Gestão.
export async function comunicadosDoAluno(s, { cursosPortal = [], cursosGestao = [] }) {
  const alvos = new Set(["todos", ...cursosPortal.map((c) => `portal:${c}`), ...cursosGestao.map((c) => `gestao:${c}`)]);
  return (await todosComunicados(s)).filter((c) => alvos.has(c.publico)).map(({ autor, ...resto }) => resto);
}

export function validarChamado(c) {
  const erros = [];
  if (limpo(c.assunto, 120).length < 3) erros.push("assunto de 3 a 120 caracteres");
  if (limpo(c.mensagem, 3000).length < 10) erros.push("mensagem de 10 a 3000 caracteres");
  return erros;
}

export async function abrirChamado(s, { ra, nome, assunto, mensagem }, agora = new Date().toISOString()) {
  const id = `${agora}-${randomUUID().slice(0, 8)}`;
  const reg = { ra, nome: limpo(nome, 160), assunto: limpo(assunto, 120), mensagem: limpo(mensagem, 3000), estado: "aberto", resposta: null, em: agora };
  await s.setJSON(`suporte/${id}`, reg, { onlyIfNew: true });
  return { id, ...reg };
}

export const todosChamados = (s) => listar(s, "suporte/");
export async function chamadosDoRa(s, ra) {
  return (await todosChamados(s)).filter((c) => c.ra === ra).map(({ respondidoPor, ...resto }) => resto);
}

export async function responderChamado(s, id, resposta, quem, agora = new Date().toISOString()) {
  if (!/^[0-9TZ:.\-]+-[a-f0-9]{8}$/i.test(String(id || ""))) return { erro: "chamado inválido", status: 400 };
  const texto = limpo(resposta, 3000);
  if (texto.length < 2) return { erro: "resposta vazia", status: 422 };
  const chave = `suporte/${id}`;
  const atual = await s.get(chave, { type: "json" });
  if (!atual) return { erro: "chamado não encontrado", status: 404 };
  const novo = { ...atual, estado: "respondido", resposta: texto, respondidoPor: quem, respondidoEm: agora };
  await s.setJSON(chave, novo);
  return { ok: true, chamado: { id, ...novo } };
}

// Aviso por e-mail para a equipe. Opcional: só envia se BREVO_API_KEY, PORTAL_REMETENTE e o
// destinatário (variável indicada) existirem. Nunca lança erro: o aviso não pode derrubar a operação.
export async function avisarEquipe(variavelDestino, assunto, texto) {
  const chave = process.env.BREVO_API_KEY, remetente = process.env.PORTAL_REMETENTE, para = process.env[variavelDestino];
  if (!chave || !remetente || !para) return false;
  try {
    const r = await fetch("https://api.brevo.com/v3/smtp/email", {
      method: "POST",
      headers: { "api-key": chave, "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ sender: { name: "Portal do Aluno", email: remetente }, to: [{ email: para }], subject: assunto, textContent: texto }),
    });
    return r.ok;
  } catch { return false; }
}

// Indicadores de uso dos últimos N dias (contagens, sem dados pessoais).
export async function indicadoresUso({ portal, provas, emissoes, comunicacao }, dias = 30, agora = Date.now()) {
  const limite = new Date(agora - dias * 86400000).toISOString();
  const contar = async (loja, prefixo, filtro) => {
    const { blobs } = await loja.list({ prefix: prefixo });
    let n = 0;
    for (const b of blobs) { if (await filtro(b.key, loja)) n += 1; }
    return n;
  };
  const porChaveData = (k) => k.split("/").pop() >= limite;
  return {
    dias,
    downloads: await contar(portal, "acessos/", porChaveData),
    sessoesCriadas: await contar(portal, "sessoes/", async (k, l) => { const s = await l.get(k, { type: "json" }); return Boolean(s && s.criada_em >= limite); }),
    provasEnviadas: await contar(provas, "tentativa/", async (k, l) => { const t = await l.get(k, { type: "json" }); return Boolean(t && t.estado === "enviada" && t.enviadaEm >= limite); }),
    documentosEmitidos: await contar(emissoes, "", async (k, l) => { const e = await l.get(k, { type: "json" }); return Boolean(e && e.origem === "portal-aluno" && e.emitidoEm >= limite); }),
    chamadosAbertos: (await todosChamados(comunicacao)).filter((c) => c.estado === "aberto").length,
  };
}
