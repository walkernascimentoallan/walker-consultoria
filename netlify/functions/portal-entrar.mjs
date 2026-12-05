// POST {email, cpf, codigo}: confere o código e abre a sessão em cookie HttpOnly.
import { createHash } from "node:crypto";
import { EMAIL_RE, limitar, limitarChave, origemValida } from "../lib/seguranca.mjs";
import { chaveAluno, cpfValido, normEmail, soDigitos } from "../lib/cert-lib.mjs";
import {
  armazenamento, ativas, conferirCodigo, criarSessao, HORAS_SESSAO, matriculasDo,
} from "../lib/portal-lib.mjs";
import { json } from "../lib/portal-http.mjs";
import CATALOGO from "../portal/catalogo.json" with { type: "json" };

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

  const email = normEmail(corpo.email);
  const cpf = soDigitos(corpo.cpf);
  const codigo = soDigitos(corpo.codigo);
  if (!EMAIL_RE.test(email) || !cpfValido(cpf) || codigo.length !== 6) {
    return json({ ok: false, erro: "Dados inválidos ou código incorreto." }, 401);
  }

  const emailRef = createHash("sha256").update(email).digest("hex");
  if (!(await limitarChave("portal-entrar-email", emailRef, 20, 900))) {
    return json({ ok: false, erro: "muitas tentativas. Aguarde alguns minutos." }, 429);
  }

  const s = armazenamento();
  const alunoHash = chaveAluno(email, cpf);
  const conferido = await conferirCodigo(s, alunoHash, codigo, segredo);
  if (!conferido.ok) {
    return json({ ok: false, erro: "Código incorreto, expirado ou esgotado. Solicite um novo código." }, 401);
  }

  const liberadas = ativas(await matriculasDo(s, alunoHash, Object.keys(CATALOGO.cursos)));
  if (!liberadas.length) {
    return json({ ok: false, erro: "Não encontramos uma compra ativa para estes dados." }, 403);
  }

  const token = await criarSessao(s, alunoHash, segredo);
  return json({ ok: true }, 200, {
    "set-cookie": `portal_sessao=${token}; Path=/api/portal; HttpOnly; Secure; SameSite=Strict; Max-Age=${HORAS_SESSAO * 3600}`,
  });
};

export const config = { path: "/api/portal/entrar" };
