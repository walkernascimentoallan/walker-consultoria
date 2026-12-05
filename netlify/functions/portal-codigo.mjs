// POST {email, cpf}: se houver matrícula ativa, envia um código de acesso por e-mail.
// A resposta é sempre a mesma, para não revelar quem comprou.
import { createHash } from "node:crypto";
import { EMAIL_RE, limitar, limitarChave, origemValida } from "../lib/seguranca.mjs";
import { chaveAluno, cpfValido, normEmail, soDigitos } from "../lib/cert-lib.mjs";
import {
  armazenamento, ativas, emitirCodigo, matriculasDo, podeEnviarCodigo,
} from "../lib/portal-lib.mjs";
import { json } from "../lib/portal-http.mjs";
import { enviarCodigo } from "../lib/portal-email.mjs";
import CATALOGO from "../portal/catalogo.json" with { type: "json" };

const MENSAGEM = "Se os dados corresponderem a uma compra ativa, enviaremos um código para o seu e-mail.";

export default async (req) => {
  if (req.method !== "POST") return json({ ok: false }, 405);
  if (!origemValida(req)) return json({ ok: false, erro: "origem" }, 403);
  const segredo = process.env.PORTAL_SEGREDO || "";
  if (!segredo) return json({ ok: false, erro: "portal não configurado" }, 503);
  if (!(await limitar(req, "portal-codigo", 5, 900))) {
    return json({ ok: false, erro: "muitas tentativas. Aguarde alguns minutos." }, 429);
  }

  let corpo;
  try { corpo = await req.json(); } catch { return json({ ok: false, erro: "dados inválidos" }, 400); }

  const email = normEmail(corpo.email);
  const cpf = soDigitos(corpo.cpf);
  if (!EMAIL_RE.test(email) || !cpfValido(cpf)) return json({ ok: true, mensagem: MENSAGEM });

  // Limite por e-mail (independente do IP) e intervalo mínimo por aluno.
  // Quando um limite barra, a resposta é a mesma: não há código novo e nada é revelado.
  const emailRef = createHash("sha256").update(email).digest("hex");
  if (!(await limitarChave("portal-codigo-email", emailRef, 3, 3600))) {
    return json({ ok: true, mensagem: MENSAGEM });
  }

  const s = armazenamento();
  const alunoHash = chaveAluno(email, cpf);
  if (!(await podeEnviarCodigo(s, alunoHash))) return json({ ok: true, mensagem: MENSAGEM });

  const liberadas = ativas(await matriculasDo(s, alunoHash, Object.keys(CATALOGO.cursos)));
  if (liberadas.length) {
    const codigo = await emitirCodigo(s, alunoHash, segredo);
    try {
      await enviarCodigo(email, codigo);
    } catch (e) {
      console.error("portal: envio do código falhou", e.message);
    }
  }
  return json({ ok: true, mensagem: MENSAGEM });
};

export const config = { path: "/api/portal/codigo" };
