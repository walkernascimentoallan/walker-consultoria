// Envio do código de acesso pelo Brevo (API transacional).
// Precisa de BREVO_API_KEY e PORTAL_REMETENTE (e-mail remetente já verificado no Brevo).
import { MINUTOS_CODIGO } from "./portal-lib.mjs";

export async function enviarCodigo(email, codigo) {
  const chave = process.env.BREVO_API_KEY;
  const remetente = process.env.PORTAL_REMETENTE;
  if (!chave || !remetente) throw new Error("envio de e-mail do portal não configurado");

  const r = await fetch("https://api.brevo.com/v3/smtp/email", {
    method: "POST",
    headers: { "api-key": chave, "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({
      sender: { name: "Walker Consultoria Educacional", email: remetente },
      to: [{ email }],
      subject: "Seu código de acesso ao Portal do Aluno",
      textContent:
        `Seu código de acesso é ${codigo}.\n` +
        `Ele vale por ${MINUTOS_CODIGO} minutos. Se não foi você quem pediu, ignore esta mensagem.`,
    }),
  });
  if (!r.ok) throw new Error(`falha no envio de e-mail (${r.status})`);
}
