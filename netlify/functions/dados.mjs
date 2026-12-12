// Armazenamento do Gestão Acadêmica: cursos, alunos, matrículas e configuração.
// Regras de integridade ficam aqui (no servidor), não só na tela:
//  - não excluir curso com alunos; excluir aluno remove as matrículas dele;
//  - remover disciplina remove as matrículas nela; matrícula só em disciplina do curso do aluno;
//  - matrícula de aluno, matrícula única por aluno; limite de progressão entre 0 e 20.
// Toda gravação é registrada em log (quem, o quê, quando).
import { getStore } from "@netlify/blobs";
import { CORS_SITE, EMAIL_RE, texto } from "../lib/seguranca.mjs";
import { identificar, pode, permissaoDaOperacao } from "../lib/equipe.mjs";
import { ehMascarado, mascararRegistro, podeVerCompleto } from "../lib/privacidade.mjs";
import { backupAtivo, chaveDe, desempacotar, FORMATO, ultimaCopiaCifrada } from "../lib/backup-lib.mjs";
import { normEmail, soDigitos } from "../lib/cert-lib.mjs";
import { lojaIdentidades } from "../lib/ra.mjs";
import { recalcularAluno, removerAluno } from "../lib/vinculo-academico.mjs";
import { eventosDaMatricula, historicoAtualizado, propagarPessoa, resolverPessoa } from "../lib/pessoas.mjs";


const SITUACOES = ["Cursando", "Aprovado", "Reprovado", "Progressão Parcial", "Concluído"];
const STATUS_ALUNO = ["Ativo", "Trancado", "Concluído", "Desligado"];
const NIVEIS = ["Graduação", "Pós-graduação", "Curso livre"];
const COLS = ["cursos", "alunos", "matriculas", "config", "pessoas"];
// Coleções com CPF e e-mail: a leitura sai mascarada, salvo ?completo=1 com permissão
const COLS_PESSOAIS = ["alunos", "pessoas"];

const json = (status, corpo) =>
  new Response(JSON.stringify(corpo), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...CORS_SITE },
  });

class Erro extends Error {
  constructor(mensagem, status = 422) {
    super(mensagem);
    this.status = status;
  }
}

const ok = (valor, min, max) => typeof valor === "string" && texto(valor, max).length >= min;

async function lerTudo(s) {
  const out = {};
  for (const col of ["cursos", "alunos", "matriculas"]) {
    const { blobs } = await s.list({ prefix: col + "/" });
    out[col] = await Promise.all(
      blobs.map(async (b) => ({ ...(await s.get(b.key, { type: "json" })), id: b.key.slice(col.length + 1) }))
    );
  }
  out.config = (await s.get("config/geral", { type: "json" })) || { maxProgressao: 3 };
  return out;
}

function validarCurso(c) {
  if (!ok(c.nome, 2, 160)) throw new Erro("Informe o nome do curso (2 a 160 caracteres).");
  if (!NIVEIS.includes(c.nivel)) throw new Erro("Nível de curso inválido.");
  if (!Array.isArray(c.disciplinas)) c.disciplinas = [];
  for (const d of c.disciplinas) {
    if (!d || typeof d.id !== "string" || !ok(d.nome, 2, 160)) throw new Erro("Disciplina com dados inválidos.");
    if (!Number.isInteger(d.ch) || d.ch < 0 || d.ch > 2000) throw new Erro("Carga horária deve ser um número de 0 a 2000.");
  }
  c.nome = texto(c.nome, 160);
  c.disciplinas = c.disciplinas.map((d) => ({ id: texto(d.id, 40), nome: texto(d.nome, 160), ch: d.ch }));
}

// Código de matrícula: se o cadastro não informa um, o servidor gera (1º curso = RA; demais = RA-2, RA-3...).
function codigoMatriculaNova(ra, alunos) {
  const usados = new Set(alunos.map((a) => a.matricula));
  if (!usados.has(ra)) return ra;
  for (let k = 2; ; k++) {
    const c = `${ra}-${k}`;
    if (!usados.has(c)) return c;
  }
}

function validarAluno(a, id, estado, existia) {
  if (!ok(a.nome, 2, 160)) throw new Erro("Informe o nome do aluno (2 a 160 caracteres).");
  // Em cadastro novo, o código pode ser gerado depois que a pessoa é resolvida
  if (existia && !ok(a.matricula, 1, 40)) throw new Erro("Informe a matrícula do aluno.");
  a.nome = texto(a.nome, 160);
  if (a.matricula) a.matricula = texto(String(a.matricula), 40);
  if (a.matricula && estado.alunos.some((x) => x.id !== id && x.matricula === a.matricula)) {
    throw new Erro("Já existe um aluno com esta matrícula.", 409);
  }
  if (!estado.cursos.some((c) => c.id === a.cursoId)) throw new Erro("Escolha um curso válido para o aluno.");
  if (!Number.isInteger(a.periodo) || a.periodo < 1 || a.periodo > 30) throw new Erro("Período deve ser de 1 a 30.");
  if (!STATUS_ALUNO.includes(a.status || "Ativo")) throw new Erro("Situação do aluno inválida.");
  a.status = a.status || "Ativo";
  if (a.email && !EMAIL_RE.test(String(a.email).trim().toLowerCase())) throw new Erro("E-mail do aluno inválido.");
  a.email = String(a.email || "").trim().toLowerCase();
}

function validarMatricula(m, id, estado) {
  const aluno = estado.alunos.find((x) => x.id === m.alunoId);
  if (!aluno) throw new Erro("Aluno não encontrado.");
  const curso = estado.cursos.find((c) => c.id === aluno.cursoId);
  if (!curso || !curso.disciplinas.some((d) => d.id === m.disciplinaId)) {
    throw new Erro("Esta disciplina não faz parte do curso do aluno.");
  }
  if (!ok(m.periodoLetivo, 1, 20)) throw new Erro("Informe o período letivo.");
  m.periodoLetivo = texto(m.periodoLetivo, 20);
  if (!SITUACOES.includes(m.situacao)) throw new Erro("Situação de matrícula inválida.");
  if (estado.matriculas.some((x) => x.id !== id && x.alunoId === m.alunoId && x.disciplinaId === m.disciplinaId && x.periodoLetivo === m.periodoLetivo)) {
    throw new Erro("Este aluno já está matriculado nesta disciplina neste período.", 409);
  }
}

// Edição explícita da pessoa (só o nome). CPF e e-mail passam pelo procedimento de alteração cadastral.
async function editarPessoa(s, ra, data) {
  if (!/^\d{8}$/.test(ra)) throw new Erro("RA inválido.", 400);
  const atual = await s.get(`pessoas/${ra}`, { type: "json" });
  if (!atual) throw new Erro("Pessoa não encontrada.", 404);
  const d = data || {};
  if (d.cpf !== undefined && !ehMascarado(d.cpf) && soDigitos(d.cpf) !== soDigitos(atual.cpf)) {
    throw new Erro("CPF não pode ser alterado por esta tela. Use o procedimento de alteração cadastral.", 409);
  }
  if (d.email !== undefined && !ehMascarado(d.email) && normEmail(d.email) !== normEmail(atual.email)) {
    throw new Erro("E-mail não pode ser alterado por esta tela. Use o procedimento de alteração cadastral.", 409);
  }
  const nome = texto(String(d.nome ?? "").trim(), 160);
  if (!ok(nome, 2, 160)) throw new Erro("Informe o nome da pessoa (2 a 160 caracteres).");
  if (nome === atual.nome) return { campos: [] };
  await s.setJSON(`pessoas/${ra}`, { ...atual, nome, atualizado_em: new Date().toISOString() });
  await propagarPessoa(s, ra, { nome });
  // Matrículas do portal ligadas ao mesmo RA também levam o nome
  const portal = getStore({ name: "portal", consistency: "strong" });
  const { blobs } = await portal.list({ prefix: "matriculas/" });
  for (const b of blobs) {
    const m = await portal.get(b.key, { type: "json" });
    if (m && m.ra === ra && m.nome !== nome) await portal.setJSON(b.key, { ...m, nome });
  }
  return { campos: ["nome"] };
}

async function aplicar(s, estado, { op, col, id, data }, quem = "") {
  if (op === "editar" || col === "pessoas") {
    if (op !== "editar" || col !== "pessoas") throw new Erro("Operação não permitida para esta coleção.", 400);
    return editarPessoa(s, id, data);
  }
  if (col === "config") {
    if (op === "delete") {
      await s.setJSON("config/geral", { maxProgressao: 3 });
      return;
    }
    const base = op === "update" ? estado.config : {};
    const max = Number({ ...base, ...(data || {}) }.maxProgressao);
    if (!Number.isInteger(max) || max < 0 || max > 20) throw new Erro("O limite de progressão deve ser um número de 0 a 20.");
    await s.setJSON("config/geral", { maxProgressao: max });
    return;
  }

  if (op === "delete") {
    const atual = estado[col].find((x) => x.id === id);
    if (!atual) return;
    if (col === "cursos" && estado.alunos.some((a) => a.cursoId === id)) {
      throw new Erro("Este curso tem alunos. Mova ou exclua os alunos antes.", 409);
    }
    if (col === "alunos") {
      for (const m of estado.matriculas.filter((x) => x.alunoId === id)) await s.delete(`matriculas/${m.id}`);
    }
    await s.delete(`${col}/${id}`);
    if (col === "alunos") await removerAluno(s, id);
    if (col === "matriculas") await recalcularAluno(s, atual.alunoId);
    return;
  }

  let pessoaExistente = false;
  const { id: _ignorado, ...entrada } = data || {};
  const atual = estado[col].find((x) => x.id === id) || {};
  const novo = op === "update" ? { ...atual, ...entrada } : { ...entrada };
  delete novo.id;

  if (col === "cursos") {
    validarCurso(novo);
    const manter = new Set(novo.disciplinas.map((d) => d.id));
    const removidas = (atual.disciplinas || []).filter((d) => !manter.has(d.id)).map((d) => d.id);
    for (const m of estado.matriculas.filter((x) => removidas.includes(x.disciplinaId))) {
      await s.delete(`matriculas/${m.id}`);
    }
  } else if (col === "alunos") {
    // Matrícula de curso. A pessoa é única (um RA); cada curso é uma matrícula própria.
    const existia = estado.alunos.some((x) => x.id === id);
    // Valor mascarado (vindo da listagem) não é dado novo: mantém o que está gravado
    if (ehMascarado(novo.cpf)) novo.cpf = atual.cpf;
    if (ehMascarado(novo.email)) novo.email = atual.email;
    // Código de matrícula é do servidor: em cadastro novo é sempre gerado; em alteração, mantém o atual
    novo.matricula = existia ? atual.matricula : undefined;
    validarAluno(novo, id, estado, existia);
    const emailNovo = normEmail(novo.email), cpfNovo = soDigitos(novo.cpf);
    // E-mail e CPF não mudam por esta tela: mudança passa pelo procedimento de alteração cadastral
    if (existia && (atual.email || atual.cpf) && (normEmail(atual.email) !== emailNovo || soDigitos(atual.cpf) !== cpfNovo)) {
      throw new Erro("E-mail e CPF não podem ser alterados por esta tela. Use o procedimento de alteração cadastral.", 409);
    }
    const agora = new Date().toISOString();
    const pessoa = await resolverPessoa({
      identidades: lojaIdentidades(), sistema: s, nome: novo.nome, email: emailNovo, cpf: cpfNovo,
      raAtual: existia ? (atual.pessoaId || atual.ra || null) : null, origem: "gestao", agora,
    });
    pessoaExistente = !!pessoa.existia;
    if (pessoa.erro) {
      throw new Erro(pessoa.erro === "cpf-em-uso"
        ? "Este CPF já está cadastrado com outro e-mail. Use o procedimento de alteração cadastral."
        : "Este e-mail já está cadastrado com outro CPF.", 409);
    }
    if (estado.alunos.some((x) => x.id !== id && (x.pessoaId || x.ra) === pessoa.ra && x.cursoId === novo.cursoId)) {
      throw new Erro("Esta pessoa já tem matrícula neste curso.", 409);
    }
    if (!novo.matricula) novo.matricula = codigoMatriculaNova(pessoa.ra, estado.alunos);
    if (estado.alunos.some((x) => x.id !== id && x.matricula === novo.matricula)) {
      throw new Erro("Já existe um aluno com esta matrícula.", 409);
    }
    novo.pessoaId = pessoa.ra;
    novo.ra = pessoa.ra;
    novo.nome = pessoa.pessoa.nome;
    novo.email = pessoa.pessoa.email;
    novo.cpf = pessoa.pessoa.cpf;
    novo.dataIngresso = (existia && atual.dataIngresso) || novo.dataIngresso || agora.slice(0, 10);
    const anterior = existia ? atual : null;
    novo.historico = historicoAtualizado(anterior, eventosDaMatricula(anterior, novo, quem, agora));
    // Cópias da pessoa nas matrículas dela (inclusive esta, que é gravada logo abaixo)
    await propagarPessoa(s, pessoa.ra, { nome: novo.nome, email: novo.email, cpf: novo.cpf });
  } else if (col === "matriculas") {
    validarMatricula(novo, id, estado);
    // A matrícula carrega o RA do aluno: um aluno pode ter várias matrículas, todas sob o mesmo RA
    novo.ra = (estado.alunos.find((x) => x.id === novo.alunoId) || {}).ra || null;
  }

  await s.setJSON(`${col}/${id}`, novo);
  // Índice de acesso à graduação: recalculado a cada alteração que pode mudar o vínculo
  if (col === "alunos") await recalcularAluno(s, id);
  else if (col === "matriculas") await recalcularAluno(s, novo.alunoId);
  else if (col === "cursos") for (const a of estado.alunos.filter((x) => x.cursoId === id)) await recalcularAluno(s, a.id);
  if (col === "alunos") return { ra: novo.ra, matricula: novo.matricula, pessoaExistente };
  return undefined;
}

// Trilha de auditoria: quem (conta individual), o quê, em qual registro e quando
// Só metadados: nunca nome, CPF ou e-mail. "campos" lista apenas os NOMES dos campos alterados.
async function registrar(s, identidade, { op, col, id, campos }) {
  const agora = new Date().toISOString();
  await s.setJSON(`log/${agora}-${Math.random().toString(36).slice(2, 8)}`, {
    quem: identidade.quem,
    perfis: identidade.perfis.join(","),
    op,
    col,
    id: id || "geral",
    ...(campos && campos.length ? { campos } : {}),
    em: agora,
  });
}

export default async (req, context) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS_SITE });

  // Só conta individual do Netlify Identity. Não há senha compartilhada.
  const identidade = identificar(context);
  if (!identidade) return json(401, { erro: "não autorizado" });
  if (!identidade.perfis.length) return json(403, { erro: "sem permissão" });

  const dados = getStore({ name: "sistema", consistency: "strong" });

  if (req.method === "GET") {
    const url = new URL(req.url);
    if (url.searchParams.get("acao") === "backup") {
      if (!pode(identidade, "backup")) return json(403, { erro: "sem permissão para cópias de segurança" });
      // Contenção de 07/12/2026: sem BACKUP_ATIVO=sim a leitura continua suspensa
      if (!backupAtivo()) return json(410, { erro: "suspenso" });
      // Só cópias cifradas do prefixo próprio. Cópias antigas sem cifra nunca são abertas pela API.
      const b = getStore({ name: "backups", consistency: "strong" });
      const ultima = await ultimaCopiaCifrada(b);
      if (!ultima) return json(404, { erro: "nenhum backup ainda" });
      if (!ultima.pacote || ultima.pacote.formato !== FORMATO) return json(409, { erro: "cópia fora do formato cifrado: leitura recusada" });
      await registrar(dados, identidade, { op: "ler_backup", col: "backups", id: ultima.chave });
      return json(200, { chave: ultima.chave, backup: desempacotar(ultima.pacote, chaveDe(process.env.BACKUP_CHAVE)) });
    }
    if (!pode(identidade, "ler")) return json(403, { erro: "sem permissão" });
    const col = url.searchParams.get("col");
    if (!col || !["cursos", "alunos", "matriculas", "config", "pessoas"].includes(col)) return json(400, { erro: "coleção inválida" });
    const completo = url.searchParams.get("completo") === "1" && COLS_PESSOAIS.includes(col);
    // CPF e e-mail completos: só com permissão, e cada leitura fica na auditoria (sem os valores)
    if (completo) {
      if (!podeVerCompleto(identidade)) return json(403, { erro: "sem permissão para ver dados completos" });
      await registrar(dados, identidade, { op: "ler_completo", col, id: "geral" });
    }
    const { blobs } = await dados.list({ prefix: col + "/" });
    const docs = await Promise.all(
      blobs.map(async (b) => {
        const data = await dados.get(b.key, { type: "json" });
        const id = b.key.slice(col.length + 1);
        return { id, data: COLS_PESSOAIS.includes(col) && !completo ? mascararRegistro(data) : data };
      })
    );
    return json(200, { docs });
  }

  if (req.method !== "POST") return json(405, { erro: "método não permitido" });

  let corpo;
  try {
    corpo = await req.json();
  } catch {
    return json(400, { erro: "json inválido" });
  }
  const { op, col, id, data } = corpo || {};
  if (!["set", "update", "delete", "editar"].includes(op) || !COLS.includes(col)) return json(400, { erro: "operação inválida" });
  // Permissão por operação: excluir e alterar configuração são mais restritos que gravar
  if (!pode(identidade, permissaoDaOperacao(op, col))) return json(403, { erro: "sem permissão para esta operação" });
  if (col !== "config" && !(typeof id === "string" && /^[a-z0-9]{4,40}$/i.test(id))) {
    return json(400, { erro: "identificador inválido" });
  }
  if (data !== undefined && (typeof data !== "object" || Array.isArray(data))) return json(400, { erro: "dados inválidos" });

  try {
    const estado = await lerTudo(dados);
    const resultado = (await aplicar(dados, estado, { op, col, id, data }, identidade.quem)) || {};
    await registrar(dados, identidade, { op, col, id, campos: resultado.campos });
    return json(200, { ok: true, ...(resultado.ra ? { ra: resultado.ra, matricula: resultado.matricula, pessoaExistente: resultado.pessoaExistente } : {}), ...(resultado.campos ? { campos: resultado.campos } : {}) });
  } catch (e) {
    if (e instanceof Erro) return json(e.status, { erro: e.message });
    console.log("dados: falha", e && e.message);
    return json(500, { erro: "falha ao gravar" });
  }
};

export const config = { path: "/api/dados" };
