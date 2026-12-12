// Cópias de segurança da Gestão Acadêmica.
// Formato atual (wce-backup-2): JSON cifrado com AES-256-GCM e verificado por SHA-256.
// A chave vem de BACKUP_CHAVE (64 caracteres hexadecimais = 32 bytes), guardada só no Netlify.
// Sem chave, nenhuma cópia é gravada (falha fechada). Cópias antigas (formato sem cifra) continuam legíveis.
import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { marcarIndicePronto, reconstruirIndice } from "./vinculo-academico.mjs";

export const FORMATO = "wce-backup-2";
// Cópias novas ficam só neste prefixo. As cópias antigas, na raiz da loja e sem cifra,
// nunca são lidas pela API nem apagadas pela rotina (preservação de evidência, 07/12/2026).
export const PREFIXO_CIFRADO = "cifrado/diario/";

// A rotina e a leitura só funcionam com BACKUP_ATIVO=sim. Sem isso vale a contenção
// publicada em produção em 07/12/2026 (commit 2fa6e0f): rotina parada e leitura suspensa.
export function backupAtivo(env = process.env) {
  return String(env.BACKUP_ATIVO || "").trim().toLowerCase() === "sim";
}

// Última cópia cifrada (só dentro do prefixo). Devolve null se não houver.
export async function ultimaCopiaCifrada(loja) {
  const { blobs } = await loja.list({ prefix: PREFIXO_CIFRADO });
  const chaves = blobs.map((b) => b.key).sort();
  if (!chaves.length) return null;
  const chave = chaves[chaves.length - 1];
  return { chave, pacote: await loja.get(chave, { type: "json" }) };
}
// "pessoas" é a identidade acadêmica (um RA por pessoa). Sem ela na cópia, a pessoa se perderia.
const COLECOES = ["cursos", "pessoas", "alunos", "matriculas", "log"];

export function chaveDe(valor) {
  const hex = String(valor || "");
  if (!/^[a-fA-F0-9]{64}$/.test(hex)) return null;
  return Buffer.from(hex, "hex");
}

// Lê o estado inteiro da loja da Gestão Acadêmica (todas as páginas)
export async function montarEstado(loja) {
  const estado = {};
  for (const col of COLECOES) {
    estado[col] = {};
    const paginas = await loja.list({ prefix: `${col}/`, paginate: true });
    for await (const pagina of paginas) {
      for (const b of pagina.blobs || []) estado[col][b.key] = await loja.get(b.key, { type: "json" });
    }
  }
  estado.config = (await loja.get("config/geral", { type: "json" })) || null;
  return estado;
}

export function empacotar(estado, chave) {
  if (!chave) throw new Error("BACKUP_CHAVE ausente: cópia não gravada sem cifragem");
  const texto = Buffer.from(JSON.stringify(estado));
  const sha256 = createHash("sha256").update(texto).digest("hex");
  const iv = randomBytes(12);
  const cifra = createCipheriv("aes-256-gcm", chave, iv);
  const dados = Buffer.concat([cifra.update(texto), cifra.final()]);
  return {
    formato: FORMATO,
    criado_em: new Date().toISOString(),
    sha256,
    iv: iv.toString("base64"),
    tag: cifra.getAuthTag().toString("base64"),
    dados: dados.toString("base64"),
  };
}

// Abre uma cópia. Falha se a chave estiver errada, se a cifra for adulterada
// ou se o SHA-256 do conteúdo não bater com o registrado.
export function desempacotar(pacote, chave) {
  if (!pacote || typeof pacote !== "object") throw new Error("cópia inválida");
  if (pacote.formato !== FORMATO) return desempacotarAntigo(pacote);
  if (!chave) throw new Error("BACKUP_CHAVE ausente: não é possível abrir a cópia");
  const decifra = createDecipheriv("aes-256-gcm", chave, Buffer.from(pacote.iv, "base64"));
  decifra.setAuthTag(Buffer.from(pacote.tag, "base64"));
  const texto = Buffer.concat([decifra.update(Buffer.from(pacote.dados, "base64")), decifra.final()]);
  const sha = createHash("sha256").update(texto).digest("hex");
  const a = Buffer.from(sha);
  const b = Buffer.from(String(pacote.sha256));
  if (a.length !== b.length || !timingSafeEqual(a, b)) throw new Error("integridade da cópia não confirmada");
  return JSON.parse(texto.toString());
}

// Formato antigo (sem cifra), gerado pelo backup.mjs anterior: listas com id.
function desempacotarAntigo(antigo) {
  const estado = { cursos: {}, alunos: {}, matriculas: {}, log: {}, config: antigo.config || null, legado: true };
  for (const col of ["cursos", "alunos", "matriculas"]) {
    for (const item of antigo[col] || []) {
      const { id, ...resto } = item;
      estado[col][`${col}/${id}`] = resto;
    }
  }
  return estado;
}

// Grava um estado em uma loja de destino. Recusa a loja de produção (nome "sistema")
// a menos que o chamador confirme explicitamente.
export async function restaurar(estado, destino, { nomeDestino, permitirProducao = false } = {}) {
  if (nomeDestino === "sistema" && !permitirProducao) {
    throw new Error("restauração recusada: destino é a loja de produção");
  }
  const contagem = {};
  for (const col of COLECOES) {
    contagem[col] = 0;
    for (const [chave, valor] of Object.entries(estado[col] || {})) {
      await destino.setJSON(chave, valor);
      contagem[col] += 1;
    }
  }
  if (estado.config) {
    await destino.setJSON("config/geral", estado.config);
    contagem.config = 1;
  }
  // O índice de acesso é derivado dos cadastros: reconstrói após restaurar, para não usar índice antigo
  contagem.indiceAlunos = (await reconstruirIndice(destino)).alunos;
  await marcarIndicePronto(destino);
  return contagem;
}

// Monta a cópia e grava na loja de backups; devolve o resumo (sem dados pessoais)
export async function gravarCopia(origem, destino, chave, chaveRegistro) {
  const estado = await montarEstado(origem);
  const pacote = empacotar(estado, chave);
  await destino.setJSON(chaveRegistro, pacote);
  return {
    chave: chaveRegistro,
    cursos: Object.keys(estado.cursos).length,
    pessoas: Object.keys(estado.pessoas || {}).length,
    alunos: Object.keys(estado.alunos).length,
    matriculas: Object.keys(estado.matriculas).length,
    registros_log: Object.keys(estado.log).length,
  };
}
