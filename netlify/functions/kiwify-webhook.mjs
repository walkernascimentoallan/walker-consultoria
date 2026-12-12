// Recebe os avisos da Kiwify (compra aprovada, reembolso, chargeback)
// e mantém a lista de alunos que podem emitir certificado.
import { store, somaStats, chaveAluno, chaveCpf, cursoDoProduto, assinaturaKiwifyOk, json, cpfValido, normEmail, soDigitos } from "../lib/cert-lib.mjs";
import { armazenamento, classificarEvento, cursoDoProdutoPortal, processarCompra } from "../lib/portal-lib.mjs";
import { enviarAva } from "../lib/ava-cliente.mjs";
import { atribuirRa, buscarRaDaIdentidade, lojaIdentidades } from "../lib/ra.mjs";
import { garantirPessoa } from "../lib/pessoas.mjs";
import { getStore } from "@netlify/blobs";
import { sanitizar } from "../lib/log-seguro.mjs";
import { registrarFalha } from "../lib/portal-gestao.mjs";
import { createHash } from "node:crypto";
import CATALOGO_PORTAL from "../portal/catalogo.json" with { type: "json" };

export default async (req) => {
  if (req.method !== "POST") return json({ ok: false }, 405);
  const raw = await req.text();
  const url = new URL(req.url);
  const assinaturaOk = assinaturaKiwifyOk(raw, url.searchParams.get("signature"));
  console.log("kiwify webhook: assinatura", assinaturaOk ? "valida" : "invalida");
  if (!assinaturaOk) return json({ ok: false, erro: "assinatura" }, 401);

  let d;
  try { d = JSON.parse(raw); } catch { return json({ ok: false }, 400); }
  // Registro sem dados pessoais, para conferir os eventos reais nos logs da Netlify
  console.log("kiwify-evento", JSON.stringify(sanitizar(d)));
  const cli = d.Customer || d.customer || {};
  const prod = d.Product || d.product || {};
  const email = cli.email, cpf = cli.CPF || cli.cpf || cli.document;
  const curso = cursoDoProduto(prod.product_name || prod.name, prod.product_id || prod.id);
  // Portal do Aluno: matrícula, bloqueios e idempotência. Falha aqui devolve 500 para a Kiwify reenviar.
  const cursoPortal = cursoDoProdutoPortal(CATALOGO_PORTAL, prod.product_name || prod.name);
  if (cursoPortal && email && cpfValido(soDigitos(cpf))) {
    try {
      // RA na compra aprovada: o mesmo RA da Gestão, se o aluno já existir; senão, um novo.
      // Recusa, estorno e assinatura não emitem RA; só consultam o que já existir.
      const hash = chaveAluno(normEmail(email), soDigitos(cpf));
      const aprovada = classificarEvento(d) === "ativar";
      const ra = aprovada
        ? await atribuirRa(lojaIdentidades(), { hash, email: normEmail(email), cpf: soDigitos(cpf), origem: "portal" })
        : await buscarRaDaIdentidade(lojaIdentidades(), hash);
      // Pessoa de referência: criada só na primeira compra aprovada; depois, nunca alterada pela Kiwify
      const sistema = getStore({ name: "sistema", consistency: "strong" });
      if (ra && aprovada) await garantirPessoa(sistema, { ra, nome: cli.full_name, email, cpf });
      const pessoa = ra ? await sistema.get(`pessoas/${ra}`, { type: "json" }) : null;
      await processarCompra(armazenamento(), {
        bruto: raw, dados: d, curso: cursoPortal, email: normEmail(email), cpf: soDigitos(cpf), ra,
        nomeCadastro: pessoa ? pessoa.nome : null,
        sincronizar: enviarAva,
      });
    } catch (e) {
      console.error("portal: falha ao processar compra", e.message);
      // Registro para o painel da Gestão (sem dados pessoais). Pendente até o reenvio da Kiwify dar certo.
      try {
        await registrarFalha(armazenamento(), {
          idEvento: createHash("sha256").update(raw).digest("hex"), curso: cursoPortal.id,
          acao: classificarEvento(d), pedido: String(d.order_id || ""), motivo: e.message,
        });
      } catch (_) { /* o registro da falha nunca impede a resposta 500 */ }
      return json({ ok: false, erro: "portal" }, 500);
    }
  }

  // Certificados: só para os cursos com prova
  if (!email || !cpf || !curso) return json({ ok: true, ignorado: true, portal: Boolean(cursoPortal) });

  const s = store();
  const chave = `alunos/${chaveAluno(email, cpf)}/${curso.id}`;
  const status = String(d.order_status || d.webhook_event_type || "").toLowerCase();
  const estorno = /refund|reembols|chargeback|chargedback/.test(status);

  if (estorno) {
    await s.setJSON(chave, { situacao: "estornado", pedido: d.order_id, em: new Date().toISOString() });
    // cancela certificado já emitido para este aluno/curso
    const idx = await s.get(`emitidos/${chaveCpf(cpf)}/${curso.id}`, { type: "json" });
    if (idx && idx.numero) {
      const c = await s.get(`cert/${idx.numero}`, { type: "json" });
      if (c) { c.situacao = "cancelado"; await s.setJSON(`cert/${idx.numero}`, c); }
    }
    return json({ ok: true, cancelado: true });
  }
  if (/paid|approved|aprovad/.test(status)) {
    const antes = await s.get(chave, { type: "json" });
    if (!antes) await somaStats(curso.id, "alunos");
    await s.setJSON(chave, { situacao: "ativo", pedido: d.order_id, nome: cli.full_name || "", em: new Date().toISOString() });
    return json({ ok: true, registrado: true });
  }
  return json({ ok: true, ignorado: true });
};

export const config = { path: "/api/kiwify" };
