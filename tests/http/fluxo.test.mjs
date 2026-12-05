// Testes HTTP do Portal do Aluno: executam os handlers reais (webhook, código, sessão,
// materiais, upload) com cookies, assinatura e o AVA. Rodar com: node --test tests/http/fluxo.test.mjs
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createHmac, createHash } from "node:crypto";
import { AMBIENTE, mensagens, carregarAva } from "./ambiente.mjs";
import { limparLojas, conteudoBruto } from "./fake-blobs.mjs";
// Imports dinâmicos: precisam vir depois do hook de Blobs (ver ambiente.mjs)
const { armazenamento, criarSessao, chaveMatricula, limparRegistros, executarLimpeza, ultimasLimpezas, validarSessao, CARENCIA_LIMPEZA_MS, RETENCAO_ACESSO_MS } = await import("../../netlify/lib/portal-lib.mjs");
const { getStore } = await import("@netlify/blobs");
const { chaveAluno } = await import("../../netlify/lib/cert-lib.mjs");

const { default: webhook } = await import("../../netlify/functions/kiwify-webhook.mjs");
const { default: codigo } = await import("../../netlify/functions/portal-codigo.mjs");
const { default: entrar } = await import("../../netlify/functions/portal-entrar.mjs");
const { default: sessao } = await import("../../netlify/functions/portal-sessao.mjs");
const { default: material } = await import("../../netlify/functions/portal-material.mjs");
const { default: adminMaterial } = await import("../../netlify/functions/portal-admin-material.mjs");
const { default: adminLimpeza } = await import("../../netlify/functions/portal-admin-limpeza.mjs");
const { default: limpezaAgendada } = await import("../../netlify/functions/portal-limpeza.mjs");

const ALUNA = { email: "aluna@exemplo.com", cpf: "52998224725" };
const OUTRO = { email: "outra@exemplo.com", cpf: "11144477735" };
const PDF = Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.alloc(2048, 0x41), Buffer.from("\n%%EOF")]);

beforeEach(() => {
  limparLojas();
  mensagens.length = 0;
  process.env.PORTAL_SEGREDO = AMBIENTE.PORTAL_SEGREDO;
  process.env.BREVO_API_KEY = AMBIENTE.BREVO_API_KEY;
});

function req(caminho, { metodo = "GET", corpo, cookie, origem, ip = "10.0.0.1", cabecalhos = {} } = {}) {
  const h = new Headers({ "x-nf-client-connection-ip": ip, ...cabecalhos });
  if (corpo !== undefined) h.set("content-type", "application/json");
  if (cookie) h.set("cookie", cookie);
  if (origem) h.set("origin", origem);
  const body = corpo === undefined ? undefined : typeof corpo === "string" ? corpo : JSON.stringify(corpo);
  return new Request(`https://walkerconsultoria.com.br${caminho}`, { method: metodo, headers: h, body });
}

const compra = (extra = {}) => ({
  order_id: "PED-HTTP-1",
  order_status: "paid",
  webhook_event_type: "order_approved",
  Customer: { email: ALUNA.email, CPF: ALUNA.cpf, full_name: "Aluna Teste" },
  Product: { product_name: "Novo Marco Regulatório na Prática", product_id: "p-nm" },
  ...extra,
});

const assinatura = (bruto) => createHmac("sha1", AMBIENTE.KIWIFY_TOKEN).update(bruto).digest("hex");

async function avisoKiwify(dados, { assinaturaFalsa = false } = {}) {
  const bruto = JSON.stringify(dados);
  const sig = assinaturaFalsa ? "00".repeat(20) : assinatura(bruto);
  return webhook(req(`/api/kiwify?signature=${sig}`, { metodo: "POST", corpo: bruto }));
}

async function pedirCodigo(alvo = ALUNA, ip) {
  return codigo(req("/api/portal/codigo", { metodo: "POST", corpo: alvo, ip, origem: "https://walkerconsultoria.com.br" }));
}

const codigoDoEmail = () => {
  const m = mensagens[mensagens.length - 1];
  return m ? m.texto.match(/é (\d{6})\./)[1] : null;
};

async function loginCompleto(alvo = ALUNA) {
  await pedirCodigo(alvo);
  const resp = await entrar(req("/api/portal/entrar", { metodo: "POST", corpo: { ...alvo, codigo: codigoDoEmail() }, origem: "https://walkerconsultoria.com.br" }));
  assert.equal(resp.status, 200, "login deve funcionar");
  return resp.headers.get("set-cookie").split(";")[0];
}

async function subirPdf(curso = "novo-marco", arquivo = "novo-marco-apostila.pdf", corpo = PDF, token = AMBIENTE.PORTAL_ADMIN_SEGREDO) {
  return adminMaterial(new Request(`https://walkerconsultoria.com.br/api/portal/admin/material?curso=${curso}&arquivo=${arquivo}`, {
    method: "PUT",
    headers: { authorization: `Bearer ${token}` },
    body: corpo,
  }));
}

// ---------- compra e AVA ----------

test("compra aprovada: webhook libera a matrícula e envia ao AVA real", async () => {
  const r = await avisoKiwify(compra());
  assert.equal(r.status, 200);
  const m = JSON.parse(conteudoBruto("portal", chaveMatricula(chaveAluno(ALUNA.email, ALUNA.cpf), "novo-marco")));
  assert.equal(m.situacao, "ativa");
  const ava = await conteudoBruto("ava-matriculas", `matriculas/${chaveAluno(ALUNA.email, ALUNA.cpf)}/novo-marco`);
  assert.ok(ava, "AVA deve ter a matrícula");
  assert.equal(JSON.parse(ava).situacao, "Cursando");
  assert.equal(JSON.parse(ava).disciplinas[0].modulos.length, 4);
});

test("assinatura inválida no webhook: 401 e nada gravado", async () => {
  const r = await avisoKiwify(compra(), { assinaturaFalsa: true });
  assert.equal(r.status, 401);
  assert.equal(conteudoBruto("portal", chaveMatricula(chaveAluno(ALUNA.email, ALUNA.cpf), "novo-marco")), null);
});

test("reembolso e chargeback bloqueiam no portal e no AVA", async () => {
  await avisoKiwify(compra());
  await avisoKiwify(compra({ order_status: "refunded", webhook_event_type: "order_refunded" }));
  const m = JSON.parse(conteudoBruto("portal", chaveMatricula(chaveAluno(ALUNA.email, ALUNA.cpf), "novo-marco")));
  assert.equal(m.situacao, "bloqueada_reembolso");
  const ava = JSON.parse(conteudoBruto("ava-matriculas", `matriculas/${chaveAluno(ALUNA.email, ALUNA.cpf)}/novo-marco`));
  assert.equal(ava.situacao, "Bloqueada");
});

test("reenvio do mesmo aviso não cria nova matrícula nem altera o AVA", async () => {
  const dados = compra();
  await avisoKiwify(dados);
  const antes = conteudoBruto("ava-matriculas", `matriculas/${chaveAluno(ALUNA.email, ALUNA.cpf)}/novo-marco`).toString();
  const r = await avisoKiwify(dados);
  assert.equal(r.status, 200);
  assert.equal(conteudoBruto("ava-matriculas", `matriculas/${chaveAluno(ALUNA.email, ALUNA.cpf)}/novo-marco`).toString(), antes);
});

test("log do webhook não contém e-mail nem CPF", async () => {
  const linhas = [];
  const original = console.log;
  console.log = (...args) => linhas.push(args.join(" "));
  try { await avisoKiwify(compra()); } finally { console.log = original; }
  const registro = linhas.filter((l) => l.startsWith("kiwify-evento")).join("\n");
  assert.ok(registro.includes("order_approved"), "registra o evento");
  assert.equal(registro.includes(ALUNA.email), false);
  assert.equal(registro.includes(ALUNA.cpf), false);
  assert.equal(registro.includes("Aluna Teste"), false);
});

// ---------- login ----------

test("código: resposta igual para quem comprou e para quem não comprou; só quem comprou recebe e-mail", async () => {
  await avisoKiwify(compra());
  const comCompra = await pedirCodigo(ALUNA);
  const semCompra = await pedirCodigo(OUTRO);
  assert.equal(comCompra.status, 200);
  assert.equal(semCompra.status, 200);
  assert.deepEqual(await comCompra.json(), await semCompra.json());
  assert.equal(mensagens.length, 1, "apenas uma mensagem enviada");
  assert.equal(mensagens[0].para, ALUNA.email);
  assert.equal(mensagens[0].remetente, AMBIENTE.PORTAL_REMETENTE);
});

test("código errado: 401; código certo: 200 com cookie HttpOnly, Secure e SameSite=Strict", async () => {
  await avisoKiwify(compra());
  await pedirCodigo(ALUNA);
  const errado = await entrar(req("/api/portal/entrar", { metodo: "POST", corpo: { ...ALUNA, codigo: codigoDoEmail() === "000000" ? "111111" : "000000" }, origem: "https://walkerconsultoria.com.br" }));
  assert.equal(errado.status, 401);
  const certo = await entrar(req("/api/portal/entrar", { metodo: "POST", corpo: { ...ALUNA, codigo: codigoDoEmail() }, origem: "https://walkerconsultoria.com.br" }));
  assert.equal(certo.status, 200);
  const cookie = certo.headers.get("set-cookie");
  assert.match(cookie, /portal_sessao=/);
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /Secure/);
  assert.match(cookie, /SameSite=Strict/);
  assert.match(cookie, /Path=\/api\/portal/);
});

test("código não pode ser reutilizado depois do login", async () => {
  await avisoKiwify(compra());
  await pedirCodigo(ALUNA);
  const c = codigoDoEmail();
  await entrar(req("/api/portal/entrar", { metodo: "POST", corpo: { ...ALUNA, codigo: c } }));
  const de_novo = await entrar(req("/api/portal/entrar", { metodo: "POST", corpo: { ...ALUNA, codigo: c } }));
  assert.equal(de_novo.status, 401);
});

test("cinco erros bloqueiam o código mesmo se for o correto", async () => {
  await avisoKiwify(compra());
  await pedirCodigo(ALUNA);
  const c = codigoDoEmail();
  const palpite = c === "000000" ? "111111" : "000000";
  for (let i = 0; i < 5; i++) {
    await entrar(req("/api/portal/entrar", { metodo: "POST", corpo: { ...ALUNA, codigo: palpite } }));
  }
  const r = await entrar(req("/api/portal/entrar", { metodo: "POST", corpo: { ...ALUNA, codigo: c } }));
  assert.equal(r.status, 401);
});

test("origem de outro site é recusada no pedido de código", async () => {
  const r = await codigo(req("/api/portal/codigo", { metodo: "POST", corpo: ALUNA, origem: "https://site-malicioso.example" }));
  assert.equal(r.status, 403);
  assert.equal(mensagens.length, 0);
});

test("muitos pedidos de código pelo mesmo IP: 429", async () => {
  let ultimo;
  for (let i = 0; i < 6; i++) ultimo = await pedirCodigo(OUTRO, "10.9.9.9");
  assert.equal(ultimo.status, 429);
});

test("sem chave do Brevo: o pedido responde igual e nenhuma mensagem é enviada", async () => {
  await avisoKiwify(compra());
  delete process.env.BREVO_API_KEY;
  try {
    const r = await pedirCodigo(ALUNA);
    assert.equal(r.status, 200);
    assert.equal(mensagens.length, 0);
  } finally {
    process.env.BREVO_API_KEY = AMBIENTE.BREVO_API_KEY;
  }
});

test("sem PORTAL_SEGREDO o portal responde 503", async () => {
  const antes = process.env.PORTAL_SEGREDO;
  delete process.env.PORTAL_SEGREDO;
  try {
    const r = await pedirCodigo(ALUNA);
    assert.equal(r.status, 503);
  } finally {
    process.env.PORTAL_SEGREDO = antes;
  }
});

// ---------- sessão e materiais ----------

test("sessão: lista o curso adquirido com materiais; sem cookie, 401", async () => {
  await avisoKiwify(compra());
  const cookie = await loginCompleto();
  const r = await sessao(req("/api/portal/sessao", { cookie }));
  assert.equal(r.status, 200);
  const corpo = await r.json();
  const nm = corpo.cursos.find((c) => c.id === "novo-marco");
  assert.equal(nm.situacao, "ativa");
  assert.equal(nm.materiais.length, 3);
  assert.equal((await sessao(req("/api/portal/sessao"))).status, 401);
});

test("sessão expirada ou forjada: 401", async () => {
  await avisoKiwify(compra());
  const hash = chaveAluno(ALUNA.email, ALUNA.cpf);
  const expirada = await criarSessao(armazenamento(), hash, AMBIENTE.PORTAL_SEGREDO, Date.now() - 9 * 3600 * 1000);
  assert.equal((await sessao(req("/api/portal/sessao", { cookie: `portal_sessao=${expirada}` }))).status, 401);
  const forjada = await criarSessao(armazenamento(), hash, "outro-segredo");
  assert.equal((await sessao(req("/api/portal/sessao", { cookie: `portal_sessao=${forjada}` }))).status, 401);
});

test("logout limpa o cookie", async () => {
  const r = await sessao(req("/api/portal/sessao", { metodo: "DELETE" }));
  assert.equal(r.status, 200);
  assert.match(r.headers.get("set-cookie"), /Max-Age=0/);
});

test("download sem sessão: 401", async () => {
  const r = await material(req("/api/portal/material?curso=novo-marco&id=apostila"));
  assert.equal(r.status, 401);
});

test("upload: sem o segredo do responsável, 401", async () => {
  const r = await subirPdf("novo-marco", "novo-marco-apostila.pdf", PDF, "errado");
  assert.equal(r.status, 401);
});

test("upload: conteúdo que não é PDF, 422", async () => {
  const r = await subirPdf("novo-marco", "novo-marco-apostila.pdf", Buffer.from("<html>nao</html>"));
  assert.equal(r.status, 422);
});

test("upload: nome fora do catálogo do curso, 422 (sem gravar em caminho livre)", async () => {
  const r = await subirPdf("novo-marco", "../../segredo.pdf", PDF);
  assert.equal(r.status, 422);
  const r2 = await subirPdf("curso-inexistente", "novo-marco-apostila.pdf", PDF);
  assert.equal(r2.status, 422);
});

test("download com matrícula ativa: PDF completo, como anexo", async () => {
  await avisoKiwify(compra());
  const cookie = await loginCompleto();
  assert.equal((await subirPdf()).status, 200);
  const r = await material(req("/api/portal/material?curso=novo-marco&id=apostila", { cookie }));
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("content-type"), "application/pdf");
  assert.match(r.headers.get("content-disposition"), /attachment; filename="novo-marco-apostila.pdf"/);
  assert.equal(r.headers.get("cache-control"), "private, no-store");
  const bytes = Buffer.from(await r.arrayBuffer());
  assert.ok(bytes.equals(PDF), "o arquivo devolvido é o mesmo que foi enviado");
});

test("download de curso não comprado: negado mesmo com o arquivo existente", async () => {
  await avisoKiwify(compra());
  const cookie = await loginCompleto();
  await subirPdf("captacao", "captacao-apostila.pdf", PDF);
  const r = await material(req("/api/portal/material?curso=captacao&id=apostila", { cookie }));
  assert.equal(r.status, 403);
});

test("download de material inexistente no catálogo: 404", async () => {
  await avisoKiwify(compra());
  const cookie = await loginCompleto();
  const r = await material(req("/api/portal/material?curso=novo-marco&id=../../segredo", { cookie }));
  assert.equal(r.status, 404);
});

test("download com matrícula bloqueada por reembolso: negado", async () => {
  await avisoKiwify(compra());
  const cookie = await loginCompleto();
  await subirPdf();
  await avisoKiwify(compra({ order_status: "refunded", webhook_event_type: "order_refunded" }));
  const r = await material(req("/api/portal/material?curso=novo-marco&id=apostila", { cookie }));
  assert.equal(r.status, 403);
});

test("aluno sem compra não consegue entrar, mesmo com um código antigo", async () => {
  const r = await entrar(req("/api/portal/entrar", { metodo: "POST", corpo: { ...OUTRO, codigo: "123456" } }));
  assert.equal(r.status, 401);
});

test("cursos com e sem vídeo coexistem: planejamento aparece com vídeo, não com PDF obrigatório", async () => {
  await avisoKiwify(compra({ order_id: "PED-PLAN", Product: { product_name: "Planejamento Estratégico 80h" }, Customer: { email: ALUNA.email, CPF: ALUNA.cpf, full_name: "Aluna" } }));
  const cookie = await loginCompleto();
  const corpo = await (await sessao(req("/api/portal/sessao", { cookie }))).json();
  const plan = corpo.cursos.find((c) => c.id === "planejamento-estrategico");
  assert.ok(plan, "planejamento deve aparecer");
  assert.ok(plan.materiais.some((m) => m.tipo === "video"));
  const sem = corpo.cursos.find((c) => c.id === "novo-marco");
  assert.equal(sem, undefined, "curso não comprado não aparece");
});

test("a AVA aceita só a assinatura correta (teste direto no handler real)", async () => {
  const handler = await carregarAva();
  const r = await handler(new Request("https://ava.teste/api/matriculas", {
    method: "POST",
    headers: { "x-carimbo": String(Date.now()), "x-assinatura": "00".repeat(32) },
    body: JSON.stringify({ alunoRef: "a".repeat(64), cursoId: "novo-marco", situacao: "ativa" }),
  }));
  assert.equal(r.status, 401);
});

// ---------- eventos independentes (recusa, assinatura, histórico) ----------

test("compra recusada pelo webhook: não cria matrícula nem envia ao AVA, mas registra a tentativa", async () => {
  const r = await avisoKiwify(compra({ order_status: "refused", webhook_event_type: "order_rejected", order_id: "PED-REC" }));
  assert.equal(r.status, 200);
  assert.equal(conteudoBruto("portal", chaveMatricula(chaveAluno(ALUNA.email, ALUNA.cpf), "novo-marco")), null);
  assert.equal(conteudoBruto("ava-matriculas", `matriculas/${chaveAluno(ALUNA.email, ALUNA.cpf)}/novo-marco`), null);
  const { acao } = await import("../../netlify/lib/portal-lib.mjs").then((m) => ({ acao: m.classificarEvento({ webhook_event_type: "order_rejected" }) }));
  assert.equal(acao, "registrar_recusa");
});

test("assinatura cancelada não bloqueia uma compra à vista ativa", async () => {
  await avisoKiwify(compra());
  await avisoKiwify({ order_id: "PED-HTTP-1", order_status: "canceled", webhook_event_type: "subscription_canceled", Customer: { email: ALUNA.email, CPF: ALUNA.cpf }, Product: { product_name: "Novo Marco Regulatório na Prática" } });
  const m = JSON.parse(conteudoBruto("portal", chaveMatricula(chaveAluno(ALUNA.email, ALUNA.cpf), "novo-marco")));
  assert.equal(m.situacao, "ativa");
});

test("histórico por aluno guarda cada evento sem dados pessoais", async () => {
  await avisoKiwify(compra());
  await avisoKiwify(compra({ order_status: "refunded", webhook_event_type: "order_refunded" }));
  const { chaveAluno: ca } = await import("../../netlify/lib/cert-lib.mjs");
  const prefixo = `historico-eventos/${ca(ALUNA.email, ALUNA.cpf)}/novo-marco/`;
  const { getStore } = await import("./fake-blobs.mjs");
  const mapa = getStore({ name: "portal" })._mapa;
  const chaves = [...mapa.keys()].filter((k) => k.startsWith(prefixo));
  assert.equal(chaves.length, 2, "um registro por evento");
  const textos = chaves.map((k) => mapa.get(k).valor.toString()).join("\n");
  assert.ok(textos.includes("order_refunded"));
  assert.ok(textos.includes("order_approved"));
  assert.equal(textos.includes(ALUNA.email), false);
  assert.equal(textos.includes(ALUNA.cpf), false);
});

test("aprovação posterior do mesmo pedido não reativa matrícula bloqueada por reembolso", async () => {
  await avisoKiwify(compra());
  await avisoKiwify(compra({ order_status: "refunded", webhook_event_type: "order_refunded" }));
  await avisoKiwify(compra());
  const m = JSON.parse(conteudoBruto("portal", chaveMatricula(chaveAluno(ALUNA.email, ALUNA.cpf), "novo-marco")));
  assert.equal(m.situacao, "bloqueada_reembolso");
});

test("download bloqueado logo após chargeback, mesmo com sessão ainda válida", async () => {
  await avisoKiwify(compra());
  const cookie = await loginCompleto();
  await subirPdf();
  assert.equal((await material(req("/api/portal/material?curso=novo-marco&id=apostila", { cookie }))).status, 200);
  await avisoKiwify(compra({ order_status: "chargedback", webhook_event_type: "chargeback" }));
  const r = await material(req("/api/portal/material?curso=novo-marco&id=apostila", { cookie }));
  assert.equal(r.status, 403, "o cookie continua assinado, mas o acesso depende da matrícula");
  const s = await sessao(req("/api/portal/sessao", { cookie }));
  const corpo = await s.json();
  assert.equal(corpo.cursos.find((c) => c.id === "novo-marco").materiais.length, 0, "materiais somem da área do aluno");
});

test("o PDF não fica em nenhuma URL pública: o caminho do blob não é servido pelo site", async () => {
  await subirPdf();
  const { getStore } = await import("./fake-blobs.mjs");
  assert.ok(getStore({ name: "materiais" })._mapa.has("novo-marco/novo-marco-apostila.pdf"));
  const r = await material(req("/api/portal/material?curso=novo-marco&id=apostila"));
  assert.equal(r.status, 401, "sem sessão, nada é entregue");
});

// ---------- sessão revogável, limites de envio ----------

// Gera um CPF válido a partir de 9 dígitos (para testar o limite por e-mail com CPFs diferentes)
function cpfComBase(base) {
  const dv = (digitos) => {
    const pesos = digitos.map((_, i) => digitos.length + 1 - i);
    const soma = digitos.reduce((t, d, i) => t + d * pesos[i], 0);
    const r = (soma * 10) % 11;
    return r === 10 ? 0 : r;
  };
  const d = base.split("").map(Number);
  const d1 = dv(d);
  const d2 = dv([...d, d1]);
  return [...d, d1, d2].join("");
}

test("logout revoga no servidor: o cookie copiado deixa de abrir sessão e materiais", async () => {
  await avisoKiwify(compra());
  const cookie = await loginCompleto();
  const antes = await sessao(req("/api/portal/sessao", { cookie }));
  assert.equal(antes.status, 200);
  const saida = await sessao(req("/api/portal/sessao", { metodo: "DELETE", origem: "https://walkerconsultoria.com.br", cookie }));
  assert.equal(saida.status, 200);
  assert.equal((await sessao(req("/api/portal/sessao", { cookie }))).status, 401, "cookie copiado após o logout");
  const baixar = await material(req("/api/portal/material?curso=novo-marco&id=apostila", { cookie }));
  assert.equal(baixar.status, 401, "download também nega após o logout");
});

test("logout de outro site é recusado (403) e não revoga a sessão", async () => {
  await avisoKiwify(compra());
  const cookie = await loginCompleto();
  const r = await sessao(req("/api/portal/sessao", { metodo: "DELETE", origem: "https://site-malicioso.example", cookie }));
  assert.equal(r.status, 403);
  assert.equal((await sessao(req("/api/portal/sessao", { cookie }))).status, 200);
});

test("intervalo mínimo: segundo pedido seguido para o mesmo aluno não envia outro e-mail", async () => {
  await avisoKiwify(compra());
  await pedirCodigo(ALUNA, "10.1.1.1");
  const segundo = await pedirCodigo(ALUNA, "10.1.1.2");
  assert.equal(segundo.status, 200);
  assert.equal(mensagens.length, 1, "um único e-mail dentro do intervalo");
});

test("limite por e-mail: após três códigos na hora, o quarto não é enviado, mesmo com CPF diferente", async () => {
  // Quatro compras com o mesmo e-mail e CPFs diferentes: cada aluno teria direito a um código
  const cpfs = [ALUNA.cpf, cpfComBase("123456789"), cpfComBase("987654321"), cpfComBase("246813579")];
  for (let i = 0; i < cpfs.length; i++) {
    await avisoKiwify(compra({ order_id: `PED-LIM-${i}`, Customer: { email: ALUNA.email, CPF: cpfs[i], full_name: "Aluna Teste" } }));
  }
  for (let i = 0; i < cpfs.length; i++) {
    const r = await pedirCodigo({ email: ALUNA.email, cpf: cpfs[i] }, `10.2.2.${i + 1}`);
    assert.equal(r.status, 200, "a resposta é sempre a mesma");
    assert.deepEqual(await r.json(), { ok: true, mensagem: "Se os dados corresponderem a uma compra ativa, enviaremos um código para o seu e-mail." });
  }
  assert.equal(mensagens.length, 3, "três envios na hora para o mesmo e-mail; o quarto é barrado");
});

test("origem de prévia de branch do próprio site é aceita; de outro site netlify, não", async () => {
  await avisoKiwify(compra());
  const ok = await pedirCodigo(ALUNA);
  assert.notEqual(ok.status, 403);
  const deBranch = await codigo(req("/api/portal/codigo", { metodo: "POST", corpo: ALUNA, origem: "https://portal-aluno--walkerconsultoria.netlify.app" }));
  assert.equal(deBranch.status, 200, "prévia de branch do site");
  const deOutro = await codigo(req("/api/portal/codigo", { metodo: "POST", corpo: ALUNA, origem: "https://outro--sitealheio.netlify.app" }));
  assert.equal(deOutro.status, 403, "site Netlify de outra pessoa");
});

// ---------- limpeza de registros ----------

const DIA = CARENCIA_LIMPEZA_MS;
const chavesDe = (loja, prefixo) => [...loja._mapa.keys()].filter((k) => k.startsWith(prefixo));

test("limpeza: sessões vigentes e revogadas na carência ficam; depois da carência, saem", async () => {
  await avisoKiwify(compra());
  const s = armazenamento();
  const hash = chaveAluno(ALUNA.email, ALUNA.cpf);
  const vigente = await criarSessao(s, hash, AMBIENTE.PORTAL_SEGREDO);
  const antiga = await criarSessao(s, hash, AMBIENTE.PORTAL_SEGREDO, Date.now() - 20 * 3600 * 1000);
  const deslogada = await loginCompleto();
  await sessao(req("/api/portal/sessao", { metodo: "DELETE", origem: "https://walkerconsultoria.com.br", cookie: deslogada }));
  assert.equal(chavesDe(s, "sessoes/").length, 3);

  // Logo após o logout: a sessão revogada ainda está na carência
  const cedo = await limparRegistros(s, Date.now(), getStore({ name: "limites" }));
  assert.equal(cedo.sessoes_removidas, 0, "nada sai durante a carência");
  assert.equal(chavesDe(s, "sessoes/").length, 3, "os três registros continuam");
  assert.ok(await validarSessao(s, vigente, AMBIENTE.PORTAL_SEGREDO), "a vigente segue válida");

  // Dois dias depois: sessões antigas e revogadas saem; a vigente só sai se já expirou (8 h)
  const depois = await limparRegistros(s, Date.now() + 2 * DIA, getStore({ name: "limites" }));
  assert.equal(depois.sessoes_removidas, 3, "as três saíram: expiradas ou revogadas há mais de 24 h");
  assert.equal(await validarSessao(s, vigente, AMBIENTE.PORTAL_SEGREDO), null);
  assert.equal(await validarSessao(s, antiga, AMBIENTE.PORTAL_SEGREDO), null);
});

test("limpeza: sessão vigente continua válida após a limpeza", async () => {
  await avisoKiwify(compra());
  const cookie = await loginCompleto();
  await limparRegistros(armazenamento(), Date.now(), getStore({ name: "limites" }));
  assert.equal((await sessao(req("/api/portal/sessao", { cookie }))).status, 200);
});

test("limpeza: cookie de sessão revogada continua recusado depois que o registro some", async () => {
  await avisoKiwify(compra());
  const cookie = await loginCompleto();
  await sessao(req("/api/portal/sessao", { metodo: "DELETE", origem: "https://walkerconsultoria.com.br", cookie }));
  await limparRegistros(armazenamento(), Date.now() + 2 * DIA, getStore({ name: "limites" }));
  assert.equal((await sessao(req("/api/portal/sessao", { cookie }))).status, 401);
});

test("limpeza: eventos, acessos e histórico de auditoria não são removidos", async () => {
  await avisoKiwify(compra());
  const cookie = await loginCompleto();
  await material(req("/api/portal/material?curso=novo-marco&id=apostila", { cookie }));
  const s = armazenamento();
  const antes = { eventos: chavesDe(s, "eventos/").length, historico: chavesDe(s, "historico-eventos/").length, matriculas: chavesDe(s, "matriculas/").length };
  const acessosAntes = chavesDe(s, "acessos/").length;
  assert.ok(antes.eventos >= 1 && antes.historico >= 1 && antes.matriculas >= 1);
  await limparRegistros(s, Date.now() + 30 * DIA, getStore({ name: "limites" }));
  assert.equal(chavesDe(s, "eventos/").length, antes.eventos);
  assert.equal(chavesDe(s, "historico-eventos/").length, antes.historico);
  assert.equal(chavesDe(s, "matriculas/").length, antes.matriculas);
  assert.equal(chavesDe(s, "acessos/").length, acessosAntes);
});

test("monitoramento: cada execução registra data, duração e contagens, sem dados pessoais", async () => {
  await avisoKiwify(compra());
  await loginCompleto();
  const s = armazenamento();
  const agora = Date.now() + 2 * DIA;
  const primeira = await executarLimpeza({ s, limites: getStore({ name: "limites" }), origem: "manual", agora });
  const segunda = await executarLimpeza({ s, limites: getStore({ name: "limites" }), origem: "agendada", agora: agora + 1000 });
  assert.equal(primeira.status, "ok");
  assert.equal(primeira.origem, "manual");
  assert.equal(primeira.sessoes_removidas, 1);
  assert.equal(typeof primeira.duracao_ms, "number");
  assert.equal(segunda.sessoes_removidas, 0, "segunda execução não remove nada");
  const resumos = chavesDe(s, "auditoria/limpeza/");
  assert.equal(resumos.length, 2, "um resumo por execução");
  const texto = resumos.map((k) => conteudoBruto("portal", k).toString()).join("\n");
  assert.equal(texto.includes(ALUNA.email), false, "e-mail fora do monitoramento");
  assert.equal(texto.includes(ALUNA.cpf), false, "CPF fora do monitoramento");
  assert.equal(texto.includes("Aluna Teste"), false, "nome fora do monitoramento");
  const lista = await ultimasLimpezas(s);
  assert.equal(lista.length, 2);
  assert.equal(lista[0].origem, "agendada", "o mais recente vem primeiro");
});

test("falha na limpeza: é registrada como erro, sem dados pessoais e sem derrubar a função", async () => {
  await avisoKiwify(compra());
  await loginCompleto();
  const real = armazenamento();
  const quebrado = { ...real, list: real.list, get: real.get, setJSON: real.setJSON,
    delete: async () => { const e = new Error("falha simulada com " + ALUNA.email); e.name = "FalhaDeExclusao"; throw e; } };
  const r = await executarLimpeza({ s: quebrado, origem: "manual", agora: Date.now() + 2 * DIA });
  assert.equal(r.status, "erro");
  assert.equal(r.erro, "FalhaDeExclusao");
  const texto = JSON.stringify(await ultimasLimpezas(real));
  assert.equal(texto.includes(ALUNA.email), false, "mensagem de erro não vaza o e-mail");
  assert.match(texto, /FalhaDeExclusao/);
});

test("simulação: conta o que seria removido e não apaga nada", async () => {
  await avisoKiwify(compra());
  await loginCompleto();
  const s = armazenamento();
  const sessoesAntes = chavesDe(s, "sessoes/").length;
  const r = await executarLimpeza({ s, origem: "manual", simular: true, agora: Date.now() + 2 * DIA });
  assert.equal(r.simulacao, true);
  assert.equal(r.sessoes_removidas, 1);
  assert.equal(chavesDe(s, "sessoes/").length, sessoesAntes, "nada foi apagado");
});

test("retenção de acessos: some depois de 180 dias, não antes", async () => {
  await subirPdf();
  await avisoKiwify(compra());
  const cookie = await loginCompleto();
  await material(req("/api/portal/material?curso=novo-marco&id=apostila", { cookie }));
  const s = armazenamento();
  const acessos = chavesDe(s, "acessos/").length;
  assert.ok(acessos >= 1);
  await limparRegistros(s, Date.now() + 30 * DIA, getStore({ name: "limites" }));
  assert.equal(chavesDe(s, "acessos/").length, acessos, "dentro de 180 dias fica");
  await limparRegistros(s, Date.now() + RETENCAO_ACESSO_MS + DIA, getStore({ name: "limites" }));
  assert.equal(chavesDe(s, "acessos/").length, 0, "após 180 dias sai");
});

test("limpeza: contadores de limite antigos saem; os recentes ficam", async () => {
  const limites = getStore({ name: "limites" });
  await limites.setJSON("portal-entrar/10.0.0.9/1", { n: 1, t: Date.now() });
  await limites.setJSON("portal-entrar/10.0.0.8/1", { n: 1, t: Date.now() - 3 * DIA });
  await limparRegistros(armazenamento(), Date.now(), limites);
  assert.ok(await limites.get("portal-entrar/10.0.0.9/1", { type: "json" }), "recente fica");
  assert.equal(await limites.get("portal-entrar/10.0.0.8/1", { type: "json" }), null, "antigo sai");
});

test("limpeza repetida não altera matrículas, pagamentos, reembolsos, chargebacks nem histórico (portal e AVA)", async () => {
  const ALUNO2 = { email: "aluna@exemplo.com", cpf: cpfComBase("192837465") };
  // Aprovada, reembolsada, com chargeback, recusada e cancelada; todas no mesmo aluno
  await avisoKiwify(compra({ order_id: "PED-GP", Product: { product_name: "Gestão de Polos" } }));
  await avisoKiwify(compra({ order_id: "PED-GP", order_status: "refunded", webhook_event_type: "order_refunded", Product: { product_name: "Gestão de Polos" } }));
  await avisoKiwify(compra({ order_id: "PED-CAP", Product: { product_name: "Captação de Recursos" } }));
  await avisoKiwify(compra({ order_id: "PED-CAP", order_status: "chargedback", webhook_event_type: "chargeback", Product: { product_name: "Captação de Recursos" } }));
  await avisoKiwify(compra({ order_id: "PED-NM", order_status: "refused", webhook_event_type: "order_rejected", Product: { product_name: "Novo Marco Regulatório" } }));
  await avisoKiwify(compra({ order_id: "PED-NM-OK", Customer: { email: ALUNO2.email, CPF: ALUNO2.cpf, full_name: "Outra Pessoa" } }));

  const s = armazenamento();
  const ava = getStore({ name: "ava-matriculas" });
  const retrato = () => {
    const pegar = (loja, prefixos) => [...loja._mapa.entries()]
      .filter(([k]) => prefixos.some((p) => k.startsWith(p)))
      .map(([k, v]) => [k, v.valor.toString()])
      .sort((a, b) => a[0].localeCompare(b[0]));
    return JSON.stringify({
      matriculas: pegar(s, ["matriculas/"]),
      eventos: pegar(s, ["eventos/"]),
      historico: pegar(s, ["historico-eventos/"]),
      ava: pegar(ava, ["matriculas/"]),
    });
  };
  const antes = retrato();
  assert.ok(antes.includes("bloqueada_reembolso"), "reembolso registrado");
  assert.ok(antes.includes("bloqueada_chargeback"), "chargeback registrado");
  assert.ok(antes.includes("PED-NM"), "recusa registrada no histórico");

  for (const dias of [2, 30, 90, 200, 400, 400]) {
    await executarLimpeza({ s, limites: getStore({ name: "limites" }), origem: "manual", agora: Date.now() + dias * DIA });
    assert.equal(retrato(), antes, `após limpeza com ${dias} dias, nada muda nas matrículas, pagamentos e histórico`);
  }
  // O histórico de matrícula no AVA também segue igual
  const ajustes = await ava.get(`matriculas/${chaveAluno(ALUNA.email, ALUNA.cpf)}/captacao`, { type: "json" });
  assert.equal(ajustes.situacao, "Bloqueada", "AVA continua bloqueado por chargeback");
});

test("limpeza manual: exige o segredo do responsável; simula, executa e lista monitoramento", async () => {
  const sem = await adminLimpeza(new Request("https://walkerconsultoria.com.br/api/portal/admin/limpeza", { method: "POST" }));
  assert.equal(sem.status, 401);
  const errado = await adminLimpeza(new Request("https://walkerconsultoria.com.br/api/portal/admin/limpeza", { method: "POST", headers: { authorization: "Bearer errado" } }));
  assert.equal(errado.status, 401);
  const cabecalho = { authorization: `Bearer ${AMBIENTE.PORTAL_ADMIN_SEGREDO}` };
  await avisoKiwify(compra());
  await loginCompleto();
  const sim = await adminLimpeza(new Request("https://walkerconsultoria.com.br/api/portal/admin/limpeza?simular=1", { method: "POST", headers: cabecalho }));
  assert.equal(sim.status, 200);
  const corpoSim = await sim.json();
  assert.equal(corpoSim.registro.simulacao, true);
  const real = await adminLimpeza(new Request("https://walkerconsultoria.com.br/api/portal/admin/limpeza", { method: "POST", headers: cabecalho }));
  assert.equal(real.status, 200);
  const lista = await (await adminLimpeza(new Request("https://walkerconsultoria.com.br/api/portal/admin/limpeza", { headers: cabecalho }))).json();
  assert.equal(lista.ok, true);
  assert.equal(lista.execucoes.length, 2);
  assert.ok(lista.execucoes.every((e) => typeof e.duracao_ms === "number" && e.em && e.status));
  assert.equal(JSON.stringify(lista).includes(ALUNA.email), false);
});

test("limpeza agendada grava o resultado e não expõe dados", async () => {
  await avisoKiwify(compra());
  await loginCompleto();
  const r = await limpezaAgendada();
  assert.equal(r.status, 204);
  const lista = await ultimasLimpezas(armazenamento());
  assert.equal(lista[0].origem, "agendada");
});
