// Núcleo do Portal do Aluno: matrículas, código de acesso por e-mail, sessão e permissões.
// As funções recebem o armazenamento como parâmetro (get, getWithMetadata, setJSON),
// o que permite testar a regra sem a Netlify.
import { createHash, createHmac, randomBytes, randomInt, randomUUID } from "node:crypto";
import { getStore } from "@netlify/blobs";
import { chaveAluno } from "./cert-lib.mjs";
import { igual } from "./seguranca.mjs";
import { sanitizar } from "./log-seguro.mjs";

export const LIMITE_TENTATIVAS = 5;
export const MINUTOS_CODIGO = 10;
export const HORAS_SESSAO = 8;
export const LIMITE_HISTORICO = 50;

export const armazenamento = () => getStore({ name: "portal", consistency: "strong" });
export const armazenamentoMateriais = () => getStore({ name: "materiais", consistency: "strong" });

const hmac = (texto, segredo) => createHmac("sha256", segredo).update(texto).digest("hex");

// Valores conforme a documentação oficial da Kiwify
// (receiving.md e subscription-events.md). Compra recusada e assinatura não mudam acesso.
const POR_EVENTO = {
  order_approved: "ativar",
  order_refunded: "bloquear_reembolso",
  chargeback: "bloquear_chargeback",
  order_rejected: "registrar_recusa",
  subscription_canceled: "registrar_assinatura_cancelada",
  subscription_late: "registrar_assinatura",
  subscription_renewed: "registrar_assinatura",
};
const POR_STATUS = {
  paid: "ativar",
  refunded: "bloquear_reembolso",
  chargedback: "bloquear_chargeback",
  refused: "registrar_recusa",
};
// Ações que só registram o evento no histórico, sem mudar a matrícula
export const SO_REGISTRA = new Set(["registrar_recusa", "registrar_assinatura", "registrar_assinatura_cancelada"]);

// Traduz o aviso da Kiwify em uma ação. Prioriza webhook_event_type; order_status é o reserva.
export function classificarEvento(dados) {
  const evento = String(dados.webhook_event_type || "").toLowerCase();
  if (POR_EVENTO[evento]) return POR_EVENTO[evento];
  if (evento.startsWith("subscription_")) return "registrar_assinatura";
  const status = String(dados.order_status || "").toLowerCase();
  return POR_STATUS[status] || "atualizar";
}

export const chaveMatricula = (alunoHash, cursoId) => `matriculas/${alunoHash}/${cursoId}`;

// Acha o curso do portal pelo nome do produto na Kiwify
export function cursoDoProdutoPortal(catalogo, nomeProduto) {
  const n = String(nomeProduto || "").toLowerCase();
  return (
    Object.entries(catalogo.cursos)
      .map(([id, c]) => ({ id, ...c }))
      .find((c) => c.kiwify_produto && n.includes(c.kiwify_produto.toLowerCase())) || null
  );
}

// Grava a alteração com controle de concorrência (etag). Se nada mudar, não grava.
async function atualizarMatricula(s, chave, mudar) {
  for (let i = 0; i < 5; i++) {
    const atual = await s.getWithMetadata(chave, { type: "json" });
    const dados = atual ? atual.data : null;
    const novo = mudar(dados);
    if (novo === dados) return { dados, mudou: false };
    const opcoes = atual ? { onlyIfMatch: atual.etag } : { onlyIfNew: true };
    const r = await s.setJSON(chave, novo, opcoes);
    if (!r || r.modified !== false) return { dados: novo, mudou: true };
  }
  throw new Error("conflito ao gravar a matrícula");
}

function anotar(atual, campos, acao, agora) {
  const historico = [...((atual && atual.historico) || []), {
    em: agora, acao, pedido: campos.pedido, situacao: campos.situacao,
  }].slice(-LIMITE_HISTORICO);
  return { ...(atual || {}), ...campos, historico };
}

// Regra pura: dado o estado atual e o evento, devolve o novo estado (ou o mesmo objeto se nada muda)
export function proximoEstado(atual, { acao, pedido, nome, agora }) {
  const mesmoPedido = Boolean(atual) && atual.pedido === pedido;
  // O nome cadastral é da pessoa (pessoas/<RA>). Evento de compra nunca sobrescreve o nome já gravado.
  const nomeFinal = (atual && atual.nome) || nome || "";

  if (SO_REGISTRA.has(acao)) return atual;
  // Atualização de nome na Kiwify não altera o cadastro: a correção de nome é feita na Gestão (edição explícita)
  if (acao === "atualizar") return atual;
  if (acao === "ativar") {
    // Mesmo pedido já bloqueado por reembolso ou chargeback continua bloqueado
    if (mesmoPedido && atual.situacao.startsWith("bloqueada")) return atual;
    if (mesmoPedido && atual.situacao === "ativa") return atual;
    return anotar(atual, {
      situacao: "ativa", pedido, nome: nomeFinal,
      adquirido_em: (atual && atual.adquirido_em) || agora,
    }, acao, agora);
  }
  if (acao.startsWith("bloquear_")) {
    // Reembolso ou chargeback de um pedido antigo não mexe em uma compra mais nova
    if (atual && !mesmoPedido) return atual;
    const situacao = acao === "bloquear_reembolso" ? "bloqueada_reembolso" : "bloqueada_chargeback";
    return anotar(atual, {
      situacao, pedido, nome: nomeFinal,
      adquirido_em: (atual && atual.adquirido_em) || agora,
    }, acao, agora);
  }
  if (acao === "cancelar") {
    if (atual && !mesmoPedido) return atual;
    if (atual && atual.situacao.startsWith("bloqueada")) return atual;
    return anotar(atual, {
      situacao: "cancelada", pedido, nome: nomeFinal,
      adquirido_em: (atual && atual.adquirido_em) || agora,
    }, acao, agora);
  }
  return atual;
}

// Processa um aviso da Kiwify. Idempotente: o mesmo corpo enviado de novo não altera nada.
// O marcador do evento só é gravado depois da matrícula, então uma falha no meio
// faz a Kiwify reenviar e o evento ser processado de novo.
// sincronizar(evento): envia o estado ao AVA. Se falhar, o erro sobe e o marcador não é gravado.
export async function processarCompra(s, { bruto, dados, curso, email, cpf, ra = null, nomeCadastro = null, sincronizar }) {
  const idEvento = createHash("sha256").update(bruto).digest("hex");
  if (await s.get(`eventos/${idEvento}`, { type: "json" })) return { duplicado: true };

  const acao = classificarEvento(dados);
  const pedido = String(dados.order_id || "");
  const cliente = dados.Customer || dados.customer || {};
  // Nome da matrícula: o cadastral da pessoa, quando existe; senão, o da compra (só para a primeira matrícula)
  const nome = String(nomeCadastro || cliente.full_name || "").trim().slice(0, 120);
  const agora = new Date().toISOString();
  const chave = chaveMatricula(chaveAluno(email, cpf), curso.id);

  // A matrícula guarda o RA da identidade (um RA por aluno, várias matrículas sob ele)
  const { dados: matricula, mudou } = await atualizarMatricula(s, chave, (atual) => {
    const novo = proximoEstado(atual, { acao, pedido, nome, agora });
    if (!ra || novo === atual || novo.ra === ra) return novo;
    return { ...novo, ra };
  });

  if (sincronizar && matricula) {
    await sincronizar({
      alunoRef: chaveAluno(email, cpf),
      cursoId: curso.id,
      situacao: matricula.situacao,
      pedido: matricula.pedido || "",
      ...(ra ? { ra } : {}),
    });
  }

  // Histórico de todos os eventos do aluno no curso (sem dados pessoais)
  await s.setJSON(`historico-eventos/${chaveAluno(email, cpf)}/${curso.id}/${agora}-${idEvento.slice(0, 16)}`, {
    acao,
    status: dados.order_status || null,
    evento: dados.webhook_event_type || null,
    pedido,
    em: agora,
    payload: sanitizar(dados),
  }, { onlyIfNew: true });

  await s.setJSON(`eventos/${idEvento}`, { acao, pedido, curso: curso.id, em: agora }, { onlyIfNew: true });
  return { duplicado: false, acao, mudou, situacao: matricula ? matricula.situacao : null };
}

// Lê todas as matrículas de um aluno nos cursos informados (qualquer situação)
export async function matriculasDo(s, alunoHash, cursoIds) {
  const achadas = [];
  for (const id of cursoIds) {
    const m = await s.get(chaveMatricula(alunoHash, id), { type: "json" });
    if (m) achadas.push({ cursoId: id, ...m });
  }
  return achadas;
}

export const ativas = (matriculas) => matriculas.filter((m) => m.situacao === "ativa");

// Código de acesso de 6 dígitos, guardado apenas como HMAC
export const gerarCodigo = () => String(randomInt(0, 1000000)).padStart(6, "0");
const hashCodigo = (codigo, alunoHash, segredo) => hmac(`${alunoHash}|${codigo}`, segredo);

// Intervalo mínimo entre pedidos de código para o mesmo aluno. Todo pedido com dados válidos
// conta, comprador ou não, para que o intervalo não revele quem tem compra.
export const INTERVALO_CODIGO_SEG = 60;
export async function podeEnviarCodigo(s, alunoHash, agora = Date.now()) {
  const chave = `codigos-pedidos/${alunoHash}`;
  const reg = await s.get(chave, { type: "json" });
  if (reg && agora - reg.em < INTERVALO_CODIGO_SEG * 1000) return false;
  await s.setJSON(chave, { em: agora });
  return true;
}

export async function emitirCodigo(s, alunoHash, segredo, agora = Date.now()) {
  const codigo = gerarCodigo();
  await s.setJSON(`codigos/${alunoHash}`, {
    hash: hashCodigo(codigo, alunoHash, segredo),
    exp: agora + MINUTOS_CODIGO * 60000,
    tentativas: 0,
    usado: false,
  });
  return codigo;
}

export async function conferirCodigo(s, alunoHash, codigo, segredo, agora = Date.now()) {
  const reg = await s.get(`codigos/${alunoHash}`, { type: "json" });
  if (!reg || reg.usado || reg.exp < agora) return { ok: false, motivo: "expirado" };
  if (reg.tentativas >= LIMITE_TENTATIVAS) return { ok: false, motivo: "bloqueado" };
  const recebido = hashCodigo(String(codigo || ""), alunoHash, segredo);
  if (igual(recebido, reg.hash)) {
    await s.setJSON(`codigos/${alunoHash}`, { ...reg, usado: true, hash: "" });
    return { ok: true };
  }
  await s.setJSON(`codigos/${alunoHash}`, { ...reg, tentativas: reg.tentativas + 1 });
  return { ok: false, motivo: "incorreto" };
}

// Sessão: o cookie traz um identificador aleatório assinado. O registro fica no servidor,
// então o logout (ou a revogação) invalida o cookie na hora, mesmo que ele tenha sido copiado.
// Formato do cookie: <sid>.<expiração>.<assinatura>
const chaveSessao = (sid) => `sessoes/${createHash("sha256").update(sid).digest("hex")}`;

function conferirAssinatura(cookie, segredo) {
  if (!segredo || !cookie) return null;
  const partes = String(cookie).split(".");
  if (partes.length !== 3) return null;
  const [sid, exp, mac] = partes;
  if (!/^[a-f0-9]{64}$/.test(sid) || !/^\d{1,15}$/.test(exp)) return null;
  if (!igual(mac, hmac(`${sid}.${exp}`, segredo))) return null;
  return { sid, exp: Number(exp) };
}

export async function criarSessao(s, alunoHash, segredo, agora = Date.now()) {
  const sid = randomBytes(32).toString("hex");
  const exp = agora + HORAS_SESSAO * 3600 * 1000;
  await s.setJSON(chaveSessao(sid), {
    alunoHash, exp, revogada: false, criada_em: new Date(agora).toISOString(),
  }, { onlyIfNew: true });
  const corpo = `${sid}.${exp}`;
  return `${corpo}.${hmac(corpo, segredo)}`;
}

// Devolve { alunoHash } se a sessão existe, não expirou e não foi revogada
export async function validarSessao(s, cookie, segredo, agora = Date.now()) {
  const t = conferirAssinatura(cookie, segredo);
  if (!t || t.exp < agora) return null;
  const reg = await s.get(chaveSessao(t.sid), { type: "json" });
  if (!reg || reg.revogada || reg.exp !== t.exp || reg.exp < agora) return null;
  return { alunoHash: reg.alunoHash };
}

// Limpeza: remove só registros que perderam utilidade, conforme docs/politica-retencao.md.
// Não toca em matrículas, eventos de pagamento, reembolsos, chargebacks nem histórico de eventos:
// esses são a trilha de auditoria e seguem a política (sem exclusão automática nesta versão).
export const CARENCIA_LIMPEZA_MS = 24 * 3600 * 1000;
export const RETENCAO_ACESSO_MS = 180 * 24 * 3600 * 1000;
const LIMITE_RESUMOS = 30;

async function* chavesComPrefixo(s, prefixo) {
  const paginas = await s.list({ prefix: prefixo, paginate: true });
  for await (const pagina of paginas) {
    for (const b of pagina.blobs || []) yield b.key;
  }
}

// Remove (ou só conta, se simular). Devolve as contagens.
export async function limparRegistros(s, agora = Date.now(), limites = null, { simular = false } = {}) {
  const corte = agora - CARENCIA_LIMPEZA_MS;
  const corteAcesso = agora - RETENCAO_ACESSO_MS;
  const contagem = {
    sessoes_removidas: 0, codigos_pedidos_removidos: 0, codigos_removidos: 0,
    limites_removidos: 0, acessos_removidos: 0,
  };
  const apagar = async (loja, chave) => { if (!simular) await loja.delete(chave); };

  for await (const chave of chavesComPrefixo(s, "sessoes/")) {
    const reg = await s.get(chave, { type: "json" });
    const expirou = !reg || reg.exp < corte;
    const revogadaAntiga = reg && reg.revogada && Date.parse(reg.revogada_em || "") < corte;
    if (expirou || revogadaAntiga) {
      await apagar(s, chave);
      contagem.sessoes_removidas += 1;
    }
  }

  for await (const chave of chavesComPrefixo(s, "codigos-pedidos/")) {
    const reg = await s.get(chave, { type: "json" });
    if (!reg || reg.em < corte) {
      await apagar(s, chave);
      contagem.codigos_pedidos_removidos += 1;
    }
  }

  // Código de acesso já expirado há mais de 24 h: não serve mais para nada
  for await (const chave of chavesComPrefixo(s, "codigos/")) {
    const reg = await s.get(chave, { type: "json" });
    if (!reg || reg.exp < corte) {
      await apagar(s, chave);
      contagem.codigos_removidos += 1;
    }
  }

  // Registro de acesso a material: minimização, mantido 180 dias para segurança
  for await (const chave of chavesComPrefixo(s, "acessos/")) {
    const reg = await s.get(chave, { type: "json" });
    if (!reg || !reg.em || Date.parse(reg.em) < corteAcesso) {
      await apagar(s, chave);
      contagem.acessos_removidos += 1;
    }
  }

  if (limites) {
    for await (const chave of chavesComPrefixo(limites, "")) {
      const reg = await limites.get(chave, { type: "json" });
      if (!reg || !reg.t || reg.t < corte) {
        await apagar(limites, chave);
        contagem.limites_removidos += 1;
      }
    }
  }
  return contagem;
}

// Roda a limpeza e registra o resultado: data, duração, contagens e falhas (só o tipo do erro).
// Nunca grava e-mail, CPF, nome ou chave de aluno. Se a limpeza falhar, o erro é registrado e
// devolvido como status "erro", sem derrubar o agendamento.
export async function executarLimpeza({ s, limites = null, origem, simular = false, agora = Date.now() }) {
  const inicio = Date.now();
  const em = new Date(agora).toISOString();
  let contagem = {};
  let status = "ok";
  let erro = null;
  try {
    contagem = await limparRegistros(s, agora, limites, { simular });
  } catch (e) {
    status = "erro";
    erro = (e && e.name) || "ErroDesconhecido";
  }
  const registro = {
    em, origem, simulacao: simular, status, duracao_ms: Date.now() - inicio, ...contagem,
    ...(erro ? { erro } : {}),
  };
  try {
    await s.setJSON(`auditoria/limpeza/${em}-${randomUUID().slice(0, 8)}`, registro, { onlyIfNew: true });
  } catch (e) {
    console.error(JSON.stringify({ evento: "limpeza-auditoria-falhou", erro: (e && e.name) || "Erro" }));
  }
  console.log(JSON.stringify({ evento: "limpeza", ...registro }));
  return registro;
}

// Últimos resumos de execução, do mais recente para o mais antigo
export async function ultimasLimpezas(s, quantidade = LIMITE_RESUMOS) {
  const chaves = [];
  for await (const chave of chavesComPrefixo(s, "auditoria/limpeza/")) chaves.push(chave);
  chaves.sort().reverse();
  const achados = [];
  for (const chave of chaves.slice(0, quantidade)) {
    const reg = await s.get(chave, { type: "json" });
    if (reg) achados.push(reg);
  }
  return achados;
}

// Revoga a sessão no servidor. Vale para cookies já copiados, inclusive antes de expirar.
export async function revogarSessao(s, cookie, segredo, agora = Date.now()) {
  const t = conferirAssinatura(cookie, segredo);
  if (!t) return false;
  const reg = await s.get(chaveSessao(t.sid), { type: "json" });
  if (!reg || reg.revogada) return false;
  await s.setJSON(chaveSessao(t.sid), { ...reg, revogada: true, revogada_em: new Date(agora).toISOString() });
  return true;
}

export function cookieDaRequisicao(req) {
  const m = (req.headers.get("cookie") || "").match(/(?:^|;\s*)portal_sessao=([^;]+)/);
  return m ? m[1] : "";
}

// Regra de download: matrícula ativa no curso e material existente no catálogo
export function acessoAoMaterial(matriculas, cursoId, catalogo, materialId) {
  // hasOwn: "constructor" ou "__proto__" não podem casar com propriedades herdadas
  if (!Object.hasOwn(catalogo.cursos, cursoId)) return { ok: false, motivo: "curso" };
  const curso = catalogo.cursos[cursoId];
  const material = (curso.materiais || []).find((m) => m.id === materialId);
  if (!material) return { ok: false, motivo: "material" };
  const liberado = matriculas.some((m) => m.cursoId === cursoId && m.situacao === "ativa");
  if (!liberado) return { ok: false, motivo: "sem_matricula" };
  return { ok: true, material };
}

export async function registrarAcesso(s, alunoHash, cursoId, materialId, agora = new Date().toISOString()) {
  await s.setJSON(`acessos/${agora}-${randomUUID()}`, { aluno: alunoHash.slice(0, 16), curso: cursoId, material: materialId, em: agora });
}

// Upload de material (função síncrona da Netlify aceita corpo de até ~6 MB)
export const MAX_PDF_BYTES = 5 * 1024 * 1024;

export function validarUpload({ catalogo, cursoId, arquivo, bytes }) {
  const erros = [];
  if (!Object.hasOwn(catalogo.cursos, cursoId)) {
    erros.push("curso desconhecido");
  } else {
    const previsto = catalogo.cursos[cursoId].materiais.some((m) => m.tipo === "pdf" && m.arquivo === arquivo);
    if (!previsto) erros.push("arquivo não previsto no catálogo deste curso");
  }
  if (!bytes || bytes.byteLength === 0) {
    erros.push("arquivo vazio");
  } else if (bytes.byteLength > MAX_PDF_BYTES) {
    erros.push("arquivo maior que 5 MB");
  } else if (String.fromCharCode(...new Uint8Array(bytes.slice(0, 5))) !== "%PDF-") {
    erros.push("o conteúdo não é um PDF");
  }
  return erros;
}
