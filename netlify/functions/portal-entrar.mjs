// POST {identificador, codigo} (RA ou e-mail) ou {email, cpf, codigo} (conta anterior).
// Confere o código e abre a sessão em cookie HttpOnly. O RA sozinho nunca abre sessão.
import { createHash } from "node:crypto";
import { EMAIL_RE, limitar, limitarChave, origemValida } from "../lib/seguranca.mjs";
import { chaveAluno, cpfValido, normEmail, soDigitos } from "../lib/cert-lib.mjs";
import {
  armazenamento, ativas, conferirCodigo, criarSessao, HORAS_SESSAO, matriculasDo,
} from "../lib/portal-lib.mjs";
import { json } from "../lib/portal-http.mjs";
import { lojaSistema, resolverIdentificador } from "../lib/acesso-identificador.mjs";
import { atribuirRa, lojaIdentidades } from "../lib/ra.mjs";
import { temVinculoGraduacao } from "../lib/vinculo-academico.mjs";
import { registrarUsoLegado } from "../lib/relatorio-identidade.mjs";
import CATALOGO from "../portal/catalogo.json" with { type: "json" };

const FALHA = "Código incorreto, expirado ou esgotado. Solicite um novo código.";

export default async (req) => {
  if (req.method !== "POST") return json({ ok: false }, 405);
  if (!origemValida(req)) return json({ ok: false, erro: "origem" }, 403);
  const segredo = process.env.PORTAL_SEGREDO || "";
  if (!segredo) return json({ ok: false, erro: "portal não configurado" }, 503);
  if (!(await limitar(req, "portal-entrar", 10, 900))) {
    return json({ ok: false, erro: "muitas tentativas. Aguarde alguns minutos." }, 429);
  }

  let corpo;
  try { corpo = await req.json(); } catch { return json({ ok: false, erro: "dados inválidos" }, 400); }

  const codigo = soDigitos(corpo.codigo);
  if (codigo.length !== 6) return json({ ok: false, erro: "Dados inválidos ou código incorreto." }, 401);

  const identificador = typeof corpo.identificador === "string" ? corpo.identificador.trim() : "";
  const identidades = lojaIdentidades();
  let identidade = null;
  let legado = false;
  let chaveLimite;
  if (identificador) {
    chaveLimite = identificador.toLowerCase();
    identidade = await resolverIdentificador(identidades, identificador);
  } else {
    const email = normEmail(corpo.email);
    const cpf = soDigitos(corpo.cpf);
    if (!EMAIL_RE.test(email) || !cpfValido(cpf)) {
      return json({ ok: false, erro: "Dados inválidos ou código incorreto." }, 401);
    }
    chaveLimite = email;
    identidade = { hash: chaveAluno(email, cpf), email, via: "cpf" };
    legado = true;
  }
  if (!identidade) return json({ ok: false, erro: FALHA }, 401);

  const ref = createHash("sha256").update(chaveLimite).digest("hex");
  if (!(await limitarChave("portal-entrar-ident", ref, 20, 900))) {
    return json({ ok: false, erro: "muitas tentativas. Aguarde alguns minutos." }, 429);
  }

  const s = armazenamento();
  const conferido = await conferirCodigo(s, identidade.hash, codigo, segredo);
  if (!conferido.ok) return json({ ok: false, erro: FALHA }, 401);

  const liberadas = ativas(await matriculasDo(s, identidade.hash, Object.keys(CATALOGO.cursos)));
  if (!liberadas.length && !(await temVinculoGraduacao(lojaSistema(), identidade.hash))) {
    return json({ ok: false, erro: "Não encontramos um acesso ativo para estes dados." }, 403);
  }

  // Conta anterior ao login por RA: ao entrar com sucesso, recebe RA e passa a aceitar RA e e-mail.
  if (legado) {
    await atribuirRa(identidades, { hash: identidade.hash, email: identidade.email, cpf: soDigitos(corpo.cpf), origem: "portal" });
    // Registra o uso do acesso anterior (sem dados pessoais): alimenta o relatório de dependência
    await registrarUsoLegado(identidades, identidade.hash);
  }

  const token = await criarSessao(s, identidade.hash, segredo);
  return json({ ok: true }, 200, {
    "set-cookie": `portal_sessao=${token}; Path=/api/portal; HttpOnly; Secure; SameSite=Strict; Max-Age=${HORAS_SESSAO * 3600}`,
  });
};

export const config = { path: "/api/portal/entrar" };
