// Testes de segurança do Portal do Aluno. Rodar com: node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { assinaturaKiwifyOk, chaveAluno } from "../netlify/lib/cert-lib.mjs";
import {
  acessoAoMaterial, classificarEvento, emitirCodigo, conferirCodigo,
  gerarCodigo, criarSessao, validarSessao, processarCompra, matriculasDo,
} from "../netlify/lib/portal-lib.mjs";
import CATALOGO from "../netlify/portal/catalogo.json" with { type: "json" };

const TOKEN_KIWIFY = "token-de-teste-kiwify";
const SEGREDO = "segredo-de-teste-do-portal";
const EMAIL = "aluno@exemplo.com";
const CPF = "529.982.247-25";
const IDS = Object.keys(CATALOGO.cursos);

class Armazenamento {
  constructor() { this.dados = new Map(); this.versao = 0; }
  async get(chave) { const e = this.dados.get(chave); return e ? structuredClone(e.valor) : null; }
  async getWithMetadata(chave) {
    const e = this.dados.get(chave);
    return e ? { data: structuredClone(e.valor), etag: e.etag } : null;
  }
  async setJSON(chave, valor, opcoes = {}) {
    const atual = this.dados.get(chave);
    if (opcoes.onlyIfNew && atual) return { modified: false };
    if (opcoes.onlyIfMatch !== undefined && (!atual || atual.etag !== opcoes.onlyIfMatch)) return { modified: false };
    this.versao += 1;
    this.dados.set(chave, { valor: structuredClone(valor), etag: String(this.versao) });
    return { modified: true };
  }
  async delete(chave) { this.dados.delete(chave); }
}

const compra = {
  order_id: "PED-SEC-1",
  webhook_event_type: "order_approved",
  order_status: "paid",
  Customer: { email: EMAIL, CPF: CPF, full_name: "Ana Souza" },
  Product: { product_name: "Novo Marco Regulatório na Prática", product_id: "abc" },
};

test("assinatura do webhook: HMAC-SHA1 do corpo cru com o token", () => {
  process.env.KIWIFY_TOKEN = TOKEN_KIWIFY;
  const bruto = JSON.stringify(compra);
  const assinatura = createHmac("sha1", TOKEN_KIWIFY).update(bruto).digest("hex");
  assert.equal(assinaturaKiwifyOk(bruto, assinatura), true);
  assert.equal(assinaturaKiwifyOk(bruto.replace("Ana", "Eva"), assinatura), false, "corpo alterado");
  assert.equal(assinaturaKiwifyOk(bruto, "00".repeat(20)), false, "assinatura falsa");
  assert.equal(assinaturaKiwifyOk(bruto, null), false, "sem assinatura");
  assert.equal(assinaturaKiwifyOk(bruto, assinatura.slice(0, 10)), false, "tamanho diferente");
});

test("sem token configurado, nenhuma assinatura é aceita", () => {
  const antes = process.env.KIWIFY_TOKEN;
  delete process.env.KIWIFY_TOKEN;
  try {
    const bruto = JSON.stringify(compra);
    const assinatura = createHmac("sha1", "").update(bruto).digest("hex");
    assert.equal(assinaturaKiwifyOk(bruto, assinatura), false);
  } finally {
    if (antes !== undefined) process.env.KIWIFY_TOKEN = antes;
  }
});

test("nenhum dado pessoal em texto aberto no armazenamento (CPF e e-mail)", async () => {
  const s = new Armazenamento();
  await processarCompra(s, { bruto: JSON.stringify(compra), dados: compra, curso: { id: "novo-marco" }, email: EMAIL, cpf: CPF.replace(/\D/g, "") });
  const tudo = JSON.stringify([...s.dados.values()].map((e) => e.valor));
  assert.equal(tudo.includes(CPF.replace(/\D/g, "")), false, "CPF digitado em texto");
  assert.equal(tudo.includes(CPF), false, "CPF formatado em texto");
  assert.equal(tudo.includes(EMAIL), false, "e-mail em texto");
  assert.equal(tudo.includes("529982"), false, "trecho do CPF em texto");
});

test("sessão: cookie adulterado é recusado mesmo com exp válido", async () => {
  const s = new Armazenamento();
  const hashAluno = chaveAluno(EMAIL, CPF);
  const token = await criarSessao(s, hashAluno, SEGREDO);
  const [sid, exp, mac] = token.split(".");
  assert.equal(await validarSessao(s, `${"a".repeat(64)}.${exp}.${mac}`, SEGREDO), null, "trocou o identificador");
  assert.equal(await validarSessao(s, `${sid}.${Number(exp) + 1000}.${mac}`, SEGREDO), null, "trocou a expiração");
  assert.equal(await validarSessao(s, `${sid}.${exp}`, SEGREDO), null, "faltou assinatura");
  assert.equal(await validarSessao(s, `${sid}.${exp}.${mac}.extra`, SEGREDO), null, "partes a mais");
  assert.equal(await validarSessao(s, `x.${exp}.${mac}`, SEGREDO), null, "identificador malformado");
});

test("sessão: sem segredo configurado, nenhuma sessão é aceita", async () => {
  const s = new Armazenamento();
  const token = await criarSessao(s, chaveAluno(EMAIL, CPF), SEGREDO);
  assert.equal(await validarSessao(s, token, ""), null);
  assert.equal(await validarSessao(s, token, undefined), null);
});

test("download: parâmetros fora do catálogo são recusados (sem caminho livre)", async () => {
  const s = new Armazenamento();
  await processarCompra(s, { bruto: JSON.stringify(compra), dados: compra, curso: { id: "novo-marco" }, email: EMAIL, cpf: CPF.replace(/\D/g, "") });
  const lista = await matriculasDo(s, chaveAluno(EMAIL, CPF), IDS);
  assert.equal(acessoAoMaterial(lista, "../novo-marco", CATALOGO, "apostila").motivo, "curso");
  assert.equal(acessoAoMaterial(lista, "novo-marco", CATALOGO, "../../segredo").motivo, "material");
  assert.equal(acessoAoMaterial(lista, "novo-marco", CATALOGO, "__proto__").motivo, "material");
  assert.equal(acessoAoMaterial(lista, "constructor", CATALOGO, "apostila").motivo, "curso");
});

test("download: o nome do arquivo vem só do catálogo, nunca do pedido", () => {
  const lista = [{ cursoId: "novo-marco", situacao: "ativa" }];
  const r = acessoAoMaterial(lista, "novo-marco", CATALOGO, "apostila");
  assert.equal(r.material.arquivo, "novo-marco-apostila.pdf");
});

test("código: reemitir invalida o código anterior", async () => {
  const s = new Armazenamento();
  const alunoHash = chaveAluno(EMAIL, CPF);
  const primeiro = await emitirCodigo(s, alunoHash, SEGREDO);
  const segundo = await emitirCodigo(s, alunoHash, SEGREDO);
  if (primeiro !== segundo) {
    assert.equal((await conferirCodigo(s, alunoHash, primeiro, SEGREDO)).ok, false);
  }
  assert.equal((await conferirCodigo(s, alunoHash, segundo, SEGREDO)).ok, true);
});

test("código: o hash guardado não revela o código", async () => {
  const s = new Armazenamento();
  const alunoHash = chaveAluno(EMAIL, CPF);
  const codigo = await emitirCodigo(s, alunoHash, SEGREDO);
  const guardado = JSON.stringify(s.dados.get(`codigos/${alunoHash}`).valor);
  assert.equal(guardado.includes(codigo), false);
});

test("código: formato de 6 dígitos", () => {
  for (let i = 0; i < 200; i++) assert.match(gerarCodigo(), /^\d{6}$/);
});

test("código: sem segredo, o hash não é reproduzível por quem não conhece o segredo", async () => {
  const s = new Armazenamento();
  const alunoHash = chaveAluno(EMAIL, CPF);
  const codigo = await emitirCodigo(s, alunoHash, SEGREDO);
  const hashDoSistema = s.dados.get(`codigos/${alunoHash}`).valor.hash;
  const tentativaSemSegredo = createHmac("sha256", "chute").update(`${alunoHash}|${codigo}`).digest("hex");
  assert.notEqual(hashDoSistema, tentativaSemSegredo);
});

test("evento desconhecido não altera matrícula existente", async () => {
  const s = new Armazenamento();
  await processarCompra(s, { bruto: JSON.stringify(compra), dados: compra, curso: { id: "novo-marco" }, email: EMAIL, cpf: CPF.replace(/\D/g, "") });
  const antes = JSON.stringify([...s.dados.values()].map((e) => e.valor));
  const estranho = { ...compra, order_id: "PED-OUTRO", webhook_event_type: "evento_novo", order_status: "algo" };
  await processarCompra(s, { bruto: JSON.stringify(estranho), dados: estranho, curso: { id: "novo-marco" }, email: EMAIL, cpf: CPF.replace(/\D/g, "") });
  const m = await s.get(`matriculas/${chaveAluno(EMAIL, CPF)}/novo-marco`);
  assert.equal(m.pedido, "PED-SEC-1");
  assert.equal(m.situacao, "ativa");
  assert.ok(antes.length > 0);
});

test("classificação: valor desconhecido nunca libera nem bloqueia", () => {
  assert.equal(classificarEvento({ webhook_event_type: "xyz", order_status: "xyz" }), "atualizar");
});
