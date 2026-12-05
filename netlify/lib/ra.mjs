// Registro Acadêmico (RA): identificador acadêmico único de cada aluno.
// Regras:
//  - emitido somente pelo servidor, em uma única sequência;
//  - vinculado a uma identidade (hash de e-mail + CPF), quando ela existe;
//  - nunca muda, nunca é reutilizado e nunca fica associado a dois alunos.
// O CPF não aparece aqui: a identidade é o hash que já existia (chaveAluno), sem o CPF em claro.
// Guardado na loja "identidades":
//   contador            {n}                      último número emitido
//   ra/<RA>             {hash, email, origem, alunoId, criado_em}
//   id/<hash>           {ra, email}              RA de uma identidade
//   email/<hmac email>  {hash} | {ambiguo:true}  índice para login por e-mail
//   cpf/<hmac cpf>      {hash} | {ambiguo:true}  índice de CPF: detecta duplicidade (nunca usado para login)
//   movida/<hash>       {para, em}               identidade substituída por alteração cadastral (sessões antigas deixam de valer)
import { createHmac } from "node:crypto";
import { getStore } from "@netlify/blobs";

export const RA_RE = /^\d{8}$/;
const LIMITE_RA = 99999999;

export const formatarRa = (n) => String(n).padStart(8, "0");
export const raValido = (valor) => typeof valor === "string" && RA_RE.test(valor) && Number(valor) > 0;
export const lojaIdentidades = () => getStore({ name: "identidades", consistency: "strong" });

const chaveEmail = (email) =>
  createHmac("sha256", process.env.PORTAL_SEGREDO || "").update(`email|${email}`).digest("hex");
const chaveCpf = (cpf) =>
  createHmac("sha256", process.env.PORTAL_SEGREDO || "").update(`cpf|${String(cpf).replace(/\D/g, "")}`).digest("hex");

export async function buscarRa(s, ra) {
  return (await s.get(`ra/${ra}`, { type: "json" })) || null;
}

export async function buscarRaDaIdentidade(s, hash) {
  const registro = await s.get(`id/${hash}`, { type: "json" });
  return registro ? registro.ra : null;
}

export async function buscarIdentidadePorEmail(s, email) {
  const registro = await s.get(`email/${chaveEmail(email)}`, { type: "json" });
  if (!registro || registro.ambiguo) return null;
  return registro.hash;
}

// Próximo número livre na sequência. Usa escrita condicional: duas emissões simultâneas
// não recebem o mesmo número.
async function proximoNumero(s) {
  for (let tentativa = 0; tentativa < 20; tentativa++) {
    const atual = await s.getWithMetadata("contador", { type: "json" });
    const n = (atual?.data?.n ?? 0) + 1;
    if (n > LIMITE_RA) throw new Error("sequência de RA esgotada");
    const r = await s.setJSON("contador", { n }, atual ? { onlyIfMatch: atual.etag } : { onlyIfNew: true });
    if (r && r.modified === false) continue;
    return n;
  }
  throw new Error("conflito ao emitir RA");
}

async function emitirNovo(s, vinculo) {
  for (let tentativa = 0; tentativa < 50; tentativa++) {
    const ra = formatarRa(await proximoNumero(s));
    // Se o número já estiver ocupado (RA importado da Gestão), pula para o próximo.
    const r = await s.setJSON(`ra/${ra}`, vinculo, { onlyIfNew: true });
    if (r && r.modified === false) continue;
    return ra;
  }
  throw new Error("conflito ao emitir RA");
}

// Índice genérico (e-mail ou CPF): um valor = uma identidade. Dois valores iguais marcam "ambiguo".
async function indexar(s, chave, hash) {
  const registro = await s.get(chave, { type: "json" });
  if (!registro) {
    const r = await s.setJSON(chave, { hash }, { onlyIfNew: true });
    if (r && r.modified !== false) return;
  }
  const atual = await s.get(chave, { type: "json" });
  if (atual && atual.hash === hash) return;
  await s.setJSON(chave, { ambiguo: true });
}

async function desindexar(s, chave, hash) {
  const atual = await s.get(chave, { type: "json" });
  if (atual && atual.hash === hash) await s.delete(chave);
}

export const buscarIndiceEmail = (s, email) => s.get(`email/${chaveEmail(email)}`, { type: "json" });
export const indexarEmailIdentidade = (s, email, hash) => indexar(s, `email/${chaveEmail(email)}`, hash);
export const removerIndiceEmail = (s, email, hash) => desindexar(s, `email/${chaveEmail(email)}`, hash);
export const indexarCpfIdentidade = (s, cpf, hash) => indexar(s, `cpf/${chaveCpf(cpf)}`, hash);
export const removerIndiceCpf = (s, cpf, hash) => desindexar(s, `cpf/${chaveCpf(cpf)}`, hash);

// { hash } | { ambiguo: true } | null. Usado para detectar duplicidade e bloquear alteração cadastral.
export async function buscarIdentidadePorCpf(s, cpf) {
  return (await s.get(`cpf/${chaveCpf(cpf)}`, { type: "json" })) || null;
}

// Identidade substituída por alteração cadastral: devolve o hash novo, ou null.
export async function identidadeMovida(s, hash) {
  const registro = await s.get(`movida/${hash}`, { type: "json" });
  return registro ? registro.para : null;
}

// Devolve o RA da identidade; se não existir, emite um novo. Idempotente.
// hash e email são opcionais: aluno sem e-mail e CPF também recebe RA.
export async function atribuirRa(s, { hash = null, email = null, cpf = null, origem, alunoId = null }) {
  if (hash) {
    const existente = await buscarRaDaIdentidade(s, hash);
    if (existente) {
      if (cpf) await indexarCpfIdentidade(s, cpf, hash);
      return existente;
    }
  }
  const ra = await emitirNovo(s, {
    hash, email, origem, alunoId, criado_em: new Date().toISOString(),
  });
  if (hash) {
    const r = await s.setJSON(`id/${hash}`, { ra, email }, { onlyIfNew: true });
    if (r && r.modified === false) {
      // Outra requisição vinculou a identidade primeiro: libera o RA que não será usado.
      await s.delete(`ra/${ra}`);
      return buscarRaDaIdentidade(s, hash);
    }
    if (email) await indexarEmailIdentidade(s, email, hash);
    if (cpf) await indexarCpfIdentidade(s, cpf, hash);
  }
  return ra;
}

// Vincula um RA que já existe (migração). Não emite número novo.
// Devolve { ok: true, criado } ou { ok: false, motivo } sem gravar nada em caso de conflito.
export async function vincularRaExistente(s, { ra, hash = null, email = null, cpf = null, origem, alunoId = null }) {
  if (!raValido(ra)) return { ok: false, motivo: "formato" };
  const ocupado = await buscarRa(s, ra);
  if (ocupado && (ocupado.hash ?? null) !== hash) return { ok: false, motivo: "ra-em-uso" };
  if (hash) {
    const existente = await buscarRaDaIdentidade(s, hash);
    if (existente && existente !== ra) return { ok: false, motivo: "identidade-com-outro-ra" };
  }
  let criado = false;
  if (!ocupado) {
    const r = await s.setJSON(`ra/${ra}`, { hash, email, origem, alunoId, criado_em: new Date().toISOString() }, { onlyIfNew: true });
    if (r && r.modified === false) return { ok: false, motivo: "ra-em-uso" };
    criado = true;
  }
  if (hash) {
    const r = await s.setJSON(`id/${hash}`, { ra, email }, { onlyIfNew: true });
    if (r && r.modified === false) {
      const atual = await buscarRaDaIdentidade(s, hash);
      if (atual !== ra) return { ok: false, motivo: "identidade-com-outro-ra" };
    }
    if (email) await indexarEmailIdentidade(s, email, hash);
    if (cpf) await indexarCpfIdentidade(s, cpf, hash);
  }
  // A sequência nunca volta a números já usados por RAs importados.
  const n = Number(ra);
  const contador = await s.getWithMetadata("contador", { type: "json" });
  if (!contador || contador.data.n < n) {
    await s.setJSON("contador", { n }, contador ? { onlyIfMatch: contador.etag } : { onlyIfNew: true });
  }
  return { ok: true, criado };
}

// Mesma regra de vincularRaExistente, sem gravar nada. Usada pela simulação da migração.
export async function diagnosticarVinculo(s, { ra, hash = null }) {
  if (!raValido(ra)) return { ok: false, motivo: "formato" };
  const ocupado = await buscarRa(s, ra);
  if (ocupado && (ocupado.hash ?? null) !== hash) return { ok: false, motivo: "ra-em-uso" };
  if (hash) {
    const existente = await buscarRaDaIdentidade(s, hash);
    if (existente && existente !== ra) return { ok: false, motivo: "identidade-com-outro-ra" };
  }
  return { ok: true, acao: ocupado ? "ja-vinculado" : "vincular" };
}
