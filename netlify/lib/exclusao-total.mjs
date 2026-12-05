// Exclusão total da Gestão Acadêmica. É a operação mais perigosa do sistema, por isso tem
// cinco camadas, todas obrigatórias:
//  1. Só o proprietário (PERMISSOES.exclusao_total).
//  2. Desabilitada por padrão: exige GESTAO_EXCLUSAO_TOTAL=habilitada no Netlify.
//  3. Código de uso único enviado ao e-mail do proprietário (validade de 10 minutos).
//  4. Confirmação digitada: o texto exato "APAGAR TUDO".
//  5. Cópia de segurança cifrada gravada ANTES de qualquer exclusão. Se ela falhar, nada é apagado.
// A trilha de auditoria (log/) é preservada e recebe um registro da operação.
import { createHash } from "node:crypto";
import { emitirCodigo, conferirCodigo } from "./portal-lib.mjs";
import { pode } from "./equipe.mjs";
import { gravarCopia, chaveDe } from "./backup-lib.mjs";

export const CONFIRMACAO = "APAGAR TUDO";
export const COLECOES_APAGAVEIS = ["cursos", "pessoas", "alunos", "matriculas", "indice"];

export const habilitada = () => process.env.GESTAO_EXCLUSAO_TOTAL === "habilitada";

// Chave do código de autorização: separada da chave dos códigos do portal
export const refAutorizacao = (email) => createHash("sha256").update(`exclusao|${email}`).digest("hex");

export async function solicitarAutorizacao(codigos, identidade, { segredo, agora }) {
  if (!pode(identidade, "exclusao_total")) return { erro: "sem permissão", status: 403 };
  if (!habilitada()) return { erro: "exclusão total desabilitada nesta instalação", status: 403 };
  return { codigo: await emitirCodigo(codigos, refAutorizacao(identidade.quem), segredo, agora) };
}

// Executa a exclusão. Lança erro (e não apaga nada) se qualquer camada falhar.
export async function executarExclusaoTotal({
  identidade, confirmacao, codigo, codigos, origem, backups, dados, segredo, chaveBackup, agora = Date.now(),
}) {
  if (!pode(identidade, "exclusao_total")) throw erroSemPermissao();
  if (!habilitada()) throw erroDesabilitado();
  if (confirmacao !== CONFIRMACAO) throw new Erro("Digite exatamente APAGAR TUDO para confirmar.", 400);
  const conferido = await conferirCodigo(codigos, refAutorizacao(identidade.quem), String(codigo || ""), segredo, agora);
  if (!conferido.ok) throw new Erro("Autorização inválida, expirada ou esgotada.", 403);

  // Camada 5: cópia cifrada antes de qualquer exclusão. Falha aqui aborta tudo.
  const chave = chaveDe(chaveBackup);
  const iso = new Date(agora).toISOString();
  let copia;
  try {
    copia = await gravarCopia(dados, backups, chave, `pre-exclusao/${iso}`);
  } catch {
    throw new Erro("Cópia de segurança não gravada. Nada foi apagado.", 500);
  }

  const contagem = {};
  for (const col of COLECOES_APAGAVEIS) {
    // Coleta as chaves antes de apagar: não se apaga durante a paginação da listagem
    const chaves = [];
    for await (const pagina of await dados.list({ prefix: `${col}/`, paginate: true })) {
      for (const b of pagina.blobs || []) chaves.push(b.key);
    }
    try {
      for (const chave of chaves) await dados.delete(chave);
    } catch {
      throw new Erro(`Falha durante a exclusão de ${col}. A cópia está em backups/pre-exclusao/${iso}; confira o estado antes de repetir.`, 500);
    }
    contagem[col] = chaves.length;
  }
  await dados.delete("config/geral");
  contagem.config = 1;

  const registro = { quem: identidade.quem, op: "apagar_tudo", em: iso, origem, copia: copia.chave, apagados: contagem };
  await dados.setJSON(`log/${iso}-exclusao-total`, registro, { onlyIfNew: true });
  return { ...registro, copia_registros: copia };
}

export class Erro extends Error {
  constructor(mensagem, status) { super(mensagem); this.status = status; }
}
const erroSemPermissao = () => new Erro("sem permissão", 403);
const erroDesabilitado = () => new Erro("exclusão total desabilitada nesta instalação", 403);
