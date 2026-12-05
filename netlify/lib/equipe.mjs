// Identidade e permissões da equipe (Gestão Acadêmica, funil e WhatsApp).
// A identidade vem do Netlify Identity: uma conta por pessoa, validada pela Netlify.
// Não existe senha compartilhada. Os papéis vêm de app_metadata.roles da conta.
// Regra: negar por padrão. Sem papel reconhecido, não há acesso.

export const PERFIS = ["proprietario", "admin", "secretaria", "coordenacao"];

// Permissões por ação. Quem não está na lista não faz a ação.
export const PERMISSOES = {
  ler: ["proprietario", "admin", "secretaria", "coordenacao"],
  gravar: ["proprietario", "admin", "secretaria", "coordenacao"], // criar e alterar cursos, alunos e matrículas
  excluir: ["proprietario", "admin"], // excluir um registro
  configurar: ["proprietario", "admin"],
  backup: ["proprietario", "admin"], // ler e restaurar cópias de segurança
  funil: ["proprietario", "admin", "secretaria", "coordenacao"],
  whatsapp: ["proprietario", "admin"],
  exclusao_total: ["proprietario"], // só o proprietário, com autorização específica
  dados_completos: ["proprietario", "admin", "secretaria"], // CPF e e-mail completos (listagem sai mascarada)
};

// Identifica quem chamou a função. Devolve null se não houver conta válida.
export function identificar(context) {
  const usuario = context && context.clientContext && context.clientContext.user;
  if (!usuario || !usuario.email) return null;
  const papeis = (usuario.app_metadata && usuario.app_metadata.roles) || [];
  return {
    quem: String(usuario.email).trim().toLowerCase(),
    perfis: papeis.filter((p) => PERFIS.includes(p)),
  };
}

export function pode(identidade, permissao) {
  if (!identidade || !PERMISSOES[permissao]) return false;
  return identidade.perfis.some((p) => PERMISSOES[permissao].includes(p));
}

// Ação da gestão para uma operação de gravação em dados.mjs
export function permissaoDaOperacao(op, col) {
  if (col === "config") return "configurar";
  if (op === "delete") return "excluir";
  return "gravar";
}
