// Dados acadêmicos do Portal do Aluno, lidos da Gestão Acadêmica (fonte oficial).
// O portal só lê: não grava em cursos, alunos, matrículas nem pessoas.
// Escopo: tudo é filtrado pelo RA ligado à sessão. Um aluno nunca vê dados de outro RA.
// Dados pessoais: CPF e e-mail saem mascarados.
import { createHash, randomBytes } from "node:crypto";
import { getStore } from "@netlify/blobs";
import { armazenamento, cookieDaRequisicao, validarSessao } from "./portal-lib.mjs";
import { buscarRaDaIdentidade, identidadeMovida, lojaIdentidades, raValido } from "./ra.mjs";
import { mascaraCpf, mascaraEmail } from "./privacidade.mjs";
import { chaveCpf } from "./cert-lib.mjs";

export const lojaSistema = () => getStore({ name: "sistema", consistency: "strong" });
export const lojaEmissoes = () => getStore({ name: "emissoes", consistency: "strong" });
export const lojaCertificados = () => getStore({ name: "certificados", consistency: "strong" });

export const SITUACOES_CONCLUIDAS = ["Aprovado", "Concluído"];
export const TIPOS_DOCUMENTO = { historico: "Histórico acadêmico", declaracao: "Declaração de matrícula" };

// Sessão do aluno + RA. Mesmas regras da /api/portal/sessao.
export async function sessaoComRa(req, segredo = process.env.PORTAL_SEGREDO || "") {
  const sessao = await validarSessao(armazenamento(), cookieDaRequisicao(req), segredo);
  if (!sessao) return { erro: 401 };
  if (await identidadeMovida(lojaIdentidades(), sessao.alunoHash)) return { erro: 401 };
  const ra = await buscarRaDaIdentidade(lojaIdentidades(), sessao.alunoHash);
  if (!ra || !raValido(ra)) return { erro: 404, alunoHash: sessao.alunoHash };
  return { alunoHash: sessao.alunoHash, ra };
}

async function listarJson(s, prefixo) {
  const { blobs } = await s.list({ prefix: prefixo });
  const itens = await Promise.all(blobs.map(async (b) => ({ id: b.key.slice(prefixo.length), ...(await s.get(b.key, { type: "json" })) })));
  return itens.filter((x) => x && Object.keys(x).length > 1);
}

const numeroOuNulo = (v) => (v === null || v === undefined || v === "" || Number.isNaN(Number(v)) ? null : Number(v));

async function lerIds(s, prefixo, ids) {
  const itens = await Promise.all(ids.map(async (id) => ({ id, ...(await s.get(`${prefixo}${id}`, { type: "json" })) })));
  return itens.filter((x) => Object.keys(x).length > 1);
}

// Alunos (matrículas de curso) e matrículas de disciplina de um RA.
// Com o índice da Gestão pronto (versão 2), lê só os registros do aluno. Sem índice, varre tudo
// (correto, porém mais lento). Toda entrada do índice é conferida com o registro real.
async function registrosDoRa(s, ra, alunoHash) {
  const pronto = await s.get("indice/pronto", { type: "json" });
  if (pronto && pronto.versao >= 2 && alunoHash) {
    const lista = await s.get(`indice/hash/${alunoHash}`, { type: "json" });
    const alunos = (await lerIds(s, "alunos/", (lista && lista.alunoIds) || [])).filter((a) => (a.pessoaId || a.ra) === ra);
    const ids = [];
    for (const a of alunos) {
      const idx = await s.get(`indice/matriculas/${a.id}`, { type: "json" });
      ids.push(...((idx && idx.ids) || []));
    }
    const matriculas = (await lerIds(s, "matriculas/", [...new Set(ids)])).filter((m) => alunos.some((a) => a.id === m.alunoId));
    return { alunos, matriculas, indice: true };
  }
  const alunos = (await listarJson(s, "alunos/")).filter((a) => (a.pessoaId || a.ra) === ra);
  const matriculas = (await listarJson(s, "matriculas/")).filter((m) => alunos.some((a) => a.id === m.alunoId));
  return { alunos, matriculas, indice: false };
}

// Monta a visão acadêmica completa de um RA a partir da Gestão.
// alunoHash (da sessão) permite usar o índice; sem ele, a leitura é completa.
export async function dadosAcademicos(s, ra, alunoHash = null) {
  if (!raValido(ra)) return null;
  const pessoa = await s.get(`pessoas/${ra}`, { type: "json" });
  const { alunos, matriculas: todasDisc } = await registrosDoRa(s, ra, alunoHash);
  if (!pessoa && !alunos.length) return null;
  const cursosCache = {};
  const curso = async (id) => (id in cursosCache ? cursosCache[id] : (cursosCache[id] = id ? await s.get(`cursos/${id}`, { type: "json" }) : null));

  const matriculas = [];
  for (const a of alunos.sort((x, y) => String(x.dataIngresso || "").localeCompare(String(y.dataIngresso || "")))) {
    const c = await curso(a.cursoId);
    const minhas = todasDisc.filter((m) => m.alunoId === a.id);
    const disciplinas = ((c && c.disciplinas) || []).map((d) => {
      const registros = minhas.filter((m) => m.disciplinaId === d.id)
        .sort((x, y) => String(x.periodoLetivo).localeCompare(String(y.periodoLetivo)));
      const ultimo = registros[registros.length - 1];
      return {
        id: d.id,
        nome: d.nome,
        cargaHoraria: numeroOuNulo(d.ch),
        situacao: ultimo ? ultimo.situacao : "Não iniciada",
        nota: ultimo ? numeroOuNulo(ultimo.nota) : null,
        periodoLetivo: ultimo ? ultimo.periodoLetivo : null,
        tentativas: registros.map((r) => ({ periodoLetivo: r.periodoLetivo, situacao: r.situacao, nota: numeroOuNulo(r.nota) })),
      };
    });
    const concluidas = disciplinas.filter((d) => SITUACOES_CONCLUIDAS.includes(d.situacao));
    const comNota = disciplinas.filter((d) => d.nota !== null);
    matriculas.push({
      id: a.id,
      codigo: a.matricula || null,
      curso: c ? { id: a.cursoId, nome: c.nome, nivel: c.nivel || null, modalidade: c.modalidade || null } : { id: a.cursoId, nome: "Curso removido", nivel: null, modalidade: null },
      periodo: numeroOuNulo(a.periodo),
      situacao: a.status || "Ativo",
      dataIngresso: a.dataIngresso || null,
      disciplinas,
      resumo: {
        disciplinas: disciplinas.length,
        concluidas: concluidas.length,
        cargaHorariaConcluida: concluidas.reduce((t, d) => t + (d.cargaHoraria || 0), 0),
        cargaHorariaTotal: disciplinas.reduce((t, d) => t + (d.cargaHoraria || 0), 0),
        media: comNota.length ? Math.round((comNota.reduce((t, d) => t + d.nota, 0) / comNota.length) * 10) / 10 : null,
        progressaoParcial: disciplinas.filter((d) => d.situacao === "Progressão Parcial").length,
      },
    });
  }
  const base = pessoa || alunos[0] || {};
  return {
    ra,
    pessoa: { ra, nome: base.nome || "", email: mascaraEmail(base.email || ""), cpf: mascaraCpf(base.cpf || "") },
    matriculas,
  };
}

// Certificados emitidos (loja "certificados"), localizados pelo CPF da pessoa do RA.
export async function certificadosDoRa(sistema, certs, ra) {
  const pessoa = await sistema.get(`pessoas/${ra}`, { type: "json" });
  if (!pessoa || !pessoa.cpf) return [];
  const prefixo = `emitidos/${chaveCpf(pessoa.cpf)}/`;
  const { blobs } = await certs.list({ prefix: prefixo });
  const lista = [];
  for (const b of blobs) {
    const idx = await certs.get(b.key, { type: "json" });
    if (!idx || !idx.numero) continue;
    const c = await certs.get(`cert/${idx.numero}`, { type: "json" });
    if (!c) continue;
    lista.push({
      numero: idx.numero,
      curso: c.curso || c.cursoNome || b.key.slice(prefixo.length),
      cargaHoraria: c.carga || c.cargaHoraria || null,
      emitidoEm: c.emitido_em || c.emitidoEm || null,
      verificar: `/api/certificado?n=${encodeURIComponent(idx.numero)}&c=${encodeURIComponent(c.codigo || "")}`,
    });
  }
  return lista;
}

// Código de verificação (formato aceito por /api/verificar: A-Z e 0-9, 8 a 24).
export function codigoDocumento() {
  const A = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  return Array.from(randomBytes(12), (b) => A[b % A.length]).join("");
}

// Emite um documento do aluno e registra o código em "emissoes" (verificável em /api/verificar).
// Não guarda CPF nem e-mail no registro público.
export async function emitirDocumento({ dados, tipo, matriculaId, emissoes, agora = new Date() }) {
  if (!TIPOS_DOCUMENTO[tipo]) return { erro: "tipo de documento inválido", status: 400 };
  const m = dados.matriculas.find((x) => x.id === matriculaId);
  if (!m) return { erro: "matrícula não encontrada", status: 404 };
  if (tipo === "declaracao" && m.situacao !== "Ativo") return { erro: "declaração de matrícula só para matrícula ativa", status: 409 };
  const codigo = codigoDocumento();
  const registro = {
    tipo,
    documento: TIPOS_DOCUMENTO[tipo],
    nome: dados.pessoa.nome,
    matricula: m.codigo || dados.ra,
    ra: dados.ra,
    curso: m.curso.nome,
    emitidoEm: agora.toISOString(),
    origem: "portal-aluno",
    conteudo: createHash("sha256").update(JSON.stringify({ tipo, m })).digest("hex"),
  };
  await emissoes.setJSON(codigo, registro, { onlyIfNew: true });
  const corpo = tipo === "historico"
    ? { tipo, codigo, emitidoEm: registro.emitidoEm, aluno: dados.pessoa, matricula: m }
    : {
        tipo, codigo, emitidoEm: registro.emitidoEm, aluno: dados.pessoa,
        matricula: { codigo: m.codigo, curso: m.curso, periodo: m.periodo, situacao: m.situacao, dataIngresso: m.dataIngresso },
      };
  return { ok: true, documento: corpo };
}
