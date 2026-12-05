// POST {identificador, codigo?} onde identificador = RA ou e-mail cadastrado.
// Se a identidade tiver compra ativa ou aluno "Ativo" na Gestão, envia um código para o e-mail CADASTRADO.
// Compatibilidade: POST {email, cpf} (contas anteriores ao login por RA), com a mesma regra.
// A resposta é sempre a mesma, para não revelar quem existe.
import { createHash } from "node:crypto";
import { EMAIL_RE, limitar, limitarChave, origemValida } from "../lib/seguranca.mjs";
import { chaveAluno, cpfValido, normEmail, soDigitos } from "../lib/cert-lib.mjs";
import {
  armazenamento, ativas, emitirCodigo, matriculasDo, podeEnviarCodigo,
} from "../lib/portal-lib.mjs";
import { json } from "../lib/portal-http.mjs";
import { enviarCodigo } from "../lib/portal-email.mjs";
import { lojaSistema, resolverIdentificador } from "../lib/acesso-identificador.mjs";
import { temVinculoGraduacao } from "../lib/vinculo-academico.mjs";
import { lojaIdentidades } from "../lib/ra.mjs";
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

  const identificador = typeof corpo.identificador === "string" ? corpo.identificador.trim() : "";
  let identidade = null;
  let chaveLimite;
  if (identificador) {
    chaveLimite = identificador.toLowerCase();
    identidade = await resolverIdentificador(lojaIdentidades(), identificador);
  } else {
    // Compatibilidade: e-mail + CPF, só para conta anterior ao login por RA.
    const email = normEmail(corpo.email);
    const cpf = soDigitos(corpo.cpf);
    if (EMAIL_RE.test(email) && cpfValido(cpf)) {
      chaveLimite = email;
      identidade = { hash: chaveAluno(email, cpf), email, via: "cpf" };
    }
  }
  if (!identidade || !chaveLimite) return json({ ok: true, mensagem: MENSAGEM });

  // Limite por identificador (independente do IP) e intervalo mínimo por aluno.
  const ref = createHash("sha256").update(chaveLimite).digest("hex");
  if (!(await limitarChave("portal-codigo-ident", ref, 3, 3600))) {
    return json({ ok: true, mensagem: MENSAGEM });
  }

  const s = armazenamento();
  if (!(await podeEnviarCodigo(s, identidade.hash))) return json({ ok: true, mensagem: MENSAGEM });

  const liberadas = ativas(await matriculasDo(s, identidade.hash, Object.keys(CATALOGO.cursos)));
  // Curso livre comprado, ou vínculo de graduação ativo (cadastro Ativo + matrícula em curso de graduação)
  const acesso = liberadas.length > 0 || (await temVinculoGraduacao(lojaSistema(), identidade.hash));
  if (acesso) {
    const codigo = await emitirCodigo(s, identidade.hash, segredo);
    try {
      await enviarCodigo(identidade.email, codigo);
    } catch (e) {
      console.error("portal: envio do código falhou", e.message);
    }
  }
  return json({ ok: true, mensagem: MENSAGEM });
};

export const config = { path: "/api/portal/codigo" };
