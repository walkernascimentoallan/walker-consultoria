// Testes do Portal do Aluno. Rodar com: node --test tests/
// O armazenamento é simulado em memória com a mesma interface do Netlify Blobs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chaveAluno, cpfValido } from "../netlify/lib/cert-lib.mjs";
import {
  acessoAoMaterial, classificarEvento, conferirCodigo, cursoDoProdutoPortal,
  criarSessao, emitirCodigo, matriculasDo, ativas, processarCompra, proximoEstado,
  revogarSessao, validarSessao, podeEnviarCodigo, INTERVALO_CODIGO_SEG,
} from "../netlify/lib/portal-lib.mjs";
import CATALOGO from "../netlify/portal/catalogo.json" with { type: "json" };

const SEGREDO = "segredo-de-teste-do-portal";
const EMAIL = "aluno@exemplo.com";
const CPF = "529.982.247-25";
const CPF_OUTRO = "111.444.777-35";
const IDS = Object.keys(CATALOGO.cursos);
const NOVO_MARCO = { id: "novo-marco" };
const CAPTACAO = { id: "captacao" };

class Armazenamento {
  constructor() { this.dados = new Map(); this.versao = 0; this.falhas = new Set(); }
  async get(chave) { const e = this.dados.get(chave); return e ? structuredClone(e.valor) : null; }
  async getWithMetadata(chave) {
    const e = this.dados.get(chave);
    return e ? { data: structuredClone(e.valor), etag: e.etag } : null;
  }
  async setJSON(chave, valor, opcoes = {}) {
    for (const prefixo of this.falhas) {
      if (chave.startsWith(prefixo)) { this.falhas.delete(prefixo); throw new Error("falha temporária simulada"); }
    }
    const atual = this.dados.get(chave);
    if (opcoes.onlyIfNew && atual) return { modified: false };
    if (opcoes.onlyIfMatch !== undefined && (!atual || atual.etag !== opcoes.onlyIfMatch)) return { modified: false };
    this.versao += 1;
    this.dados.set(chave, { valor: structuredClone(valor), etag: String(this.versao) });
    return { modified: true };
  }
  async delete(chave) { this.dados.delete(chave); }
}

const aviso = (status, extra = {}) => ({
  order_id: "PED-1",
  order_status: status,
  Customer: { email: EMAIL, CPF: CPF, full_name: "Ana Souza" },
  Product: { product_name: "Novo Marco Regulatório na Prática" },
  ...extra,
});

async function enviar(s, dados, curso = NOVO_MARCO, cpf = CPF) {
  const bruto = JSON.stringify(dados);
  return processarCompra(s, { bruto, dados, curso, email: EMAIL, cpf });
}

const matriculaDe = (s, curso = NOVO_MARCO, email = EMAIL, cpf = CPF) =>
  s.get(`matriculas/${chaveAluno(email, cpf)}/${curso.id}`);

test("1. compra aprovada libera acesso", async () => {
  const s = new Armazenamento();
  const r = await enviar(s, aviso("paid"));
  assert.equal(r.duplicado, false);
  const m = await matriculaDe(s);
  assert.equal(m.situacao, "ativa");
  assert.equal(m.nome, "Ana Souza");
  assert.ok(m.adquirido_em);
  assert.equal((await matriculasDo(s, chaveAluno(EMAIL, CPF), IDS)).length, 1);
});

test("2. compra duplicada não cria nova matrícula nem duplica histórico", async () => {
  const s = new Armazenamento();
  await enviar(s, aviso("paid"));
  // Mesmo corpo reenviado
  const repetido = await enviar(s, aviso("paid"));
  assert.equal(repetido.duplicado, true);
  // Mesmo pedido com outro corpo (outro carimbo de tempo): não reativa nem anota de novo
  const outro = await enviar(s, aviso("paid", { webhook_event_type: "order_approved", extra: 1 }));
  assert.equal(outro.duplicado, false);
  const m = await matriculaDe(s);
  assert.equal(m.situacao, "ativa");
  assert.equal(m.historico.length, 1);
});

test("3. compra recusada não cria matrícula, registra a tentativa e não libera acesso", async () => {
  const s = new Armazenamento();
  const r = await enviar(s, aviso("refused", { webhook_event_type: "order_rejected" }));
  assert.equal(r.acao, "registrar_recusa");
  assert.equal(await matriculaDe(s), null);
  assert.equal(ativas(await matriculasDo(s, chaveAluno(EMAIL, CPF), IDS)).length, 0);
  const historico = [...s.dados.keys()].filter((k) => k.startsWith(`historico-eventos/${chaveAluno(EMAIL, CPF)}/novo-marco/`));
  assert.equal(historico.length, 1, "a tentativa fica registrada");
});

test("3b. recusa não altera uma matrícula ativa de outro pedido", async () => {
  const s = new Armazenamento();
  await enviar(s, aviso("paid"));
  await enviar(s, { ...aviso("refused", { webhook_event_type: "order_rejected" }), order_id: "PED-RECUSADO" });
  const m = await matriculaDe(s);
  assert.equal(m.situacao, "ativa");
  assert.equal(m.pedido, "PED-1");
});

test("4. reembolso bloqueia o acesso e impede reativação pelo mesmo pedido", async () => {
  const s = new Armazenamento();
  await enviar(s, aviso("paid"));
  await enviar(s, aviso("refunded"));
  assert.equal((await matriculaDe(s)).situacao, "bloqueada_reembolso");
  // Aviso de aprovação antigo chegando depois não reabre o acesso
  await enviar(s, aviso("paid", { extra: "reenvio" }));
  assert.equal((await matriculaDe(s)).situacao, "bloqueada_reembolso");
});

test("5. chargeback bloqueia o acesso", async () => {
  const s = new Armazenamento();
  await enviar(s, aviso("paid"));
  await enviar(s, aviso("chargedback"));
  assert.equal((await matriculaDe(s)).situacao, "bloqueada_chargeback");
});

test("5b. reembolso de pedido antigo não mexe em compra nova", async () => {
  const s = new Armazenamento();
  await enviar(s, aviso("paid"));
  await enviar(s, { ...aviso("paid"), order_id: "PED-2" });
  await enviar(s, aviso("refunded")); // PED-1 reembolsado
  const m = await matriculaDe(s);
  assert.equal(m.situacao, "ativa");
  assert.equal(m.pedido, "PED-2");
});

test("6. aluno com dois cursos vê os dois", async () => {
  const s = new Armazenamento();
  await enviar(s, aviso("paid"));
  await enviar(s, { ...aviso("paid"), order_id: "PED-9", Product: { product_name: "Captação de Recursos" } }, CAPTACAO);
  const lista = await matriculasDo(s, chaveAluno(EMAIL, CPF), IDS);
  assert.deepEqual(lista.map((m) => m.cursoId).sort(), ["captacao", "novo-marco"]);
  assert.equal(ativas(lista).length, 2);
});

test("7. aluno com um curso não acessa o material de outro", async () => {
  const s = new Armazenamento();
  await enviar(s, aviso("paid"));
  const lista = await matriculasDo(s, chaveAluno(EMAIL, CPF), IDS);
  assert.equal(acessoAoMaterial(lista, "novo-marco", CATALOGO, "apostila").ok, true);
  const outro = acessoAoMaterial(lista, "captacao", CATALOGO, "apostila");
  assert.equal(outro.ok, false);
  assert.equal(outro.motivo, "sem_matricula");
});

test("8. e-mail incorreto não encontra matrícula (e não recebe código)", async () => {
  const s = new Armazenamento();
  await enviar(s, aviso("paid"));
  const lista = await matriculasDo(s, chaveAluno("outro@exemplo.com", CPF), IDS);
  assert.equal(ativas(lista).length, 0);
});

test("9. CPF divergente não encontra matrícula e CPF inválido é recusado", async () => {
  const s = new Armazenamento();
  await enviar(s, aviso("paid"));
  const lista = await matriculasDo(s, chaveAluno(EMAIL, CPF_OUTRO), IDS);
  assert.equal(ativas(lista).length, 0);
  assert.equal(cpfValido("123.456.789-00"), false);
});

test("10. download sem matrícula é negado", async () => {
  const r = acessoAoMaterial([], "novo-marco", CATALOGO, "apostila");
  assert.equal(r.ok, false);
  assert.equal(r.motivo, "sem_matricula");
});

test("11. download com matrícula ativa é liberado para o material certo", async () => {
  const s = new Armazenamento();
  await enviar(s, aviso("paid"));
  const lista = await matriculasDo(s, chaveAluno(EMAIL, CPF), IDS);
  const r = acessoAoMaterial(lista, "novo-marco", CATALOGO, "banco");
  assert.equal(r.ok, true);
  assert.equal(r.material.arquivo, "novo-marco-banco.pdf");
  // Material inexistente no catálogo é recusado
  assert.equal(acessoAoMaterial(lista, "novo-marco", CATALOGO, "inventado").motivo, "material");
});

test("12. falha temporária: a Kiwify reenvia e o resultado final é o correto", async () => {
  const s = new Armazenamento();
  s.falhas.add("matriculas/");
  await assert.rejects(() => enviar(s, aviso("paid")), /falha temporária/);
  // Nada foi marcado como processado, então o reenvio é aplicado
  const r = await enviar(s, aviso("paid"));
  assert.equal(r.duplicado, false);
  assert.equal((await matriculaDe(s)).situacao, "ativa");
});

test("13. webhook reenviado com o mesmo corpo não altera nada", async () => {
  const s = new Armazenamento();
  await enviar(s, aviso("paid"));
  const antes = await matriculaDe(s);
  const r = await enviar(s, aviso("paid"));
  assert.equal(r.duplicado, true);
  assert.deepEqual(await matriculaDe(s), antes);
});

test("14. rota protegida sem sessão válida é negada", async () => {
  const s = new Armazenamento();
  assert.equal(await validarSessao(s, "", SEGREDO), null);
  assert.equal(await validarSessao(s, undefined, SEGREDO), null);
  const token = await criarSessao(s, chaveAluno(EMAIL, CPF), SEGREDO);
  assert.equal(await validarSessao(s, token, "outro-segredo"), null, "assinatura de outro segredo");
  const falso = token.replace(/.$/, (c) => (c === "a" ? "b" : "a"));
  assert.equal(await validarSessao(s, falso, SEGREDO), null, "assinatura adulterada");
  const expirado = await criarSessao(s, chaveAluno(EMAIL, CPF), SEGREDO, Date.now() - 9 * 3600 * 1000);
  assert.equal(await validarSessao(s, expirado, SEGREDO), null, "sessão expirada");
  assert.ok(await validarSessao(s, token, SEGREDO));
});

test("sessão: logout revoga no servidor e o cookie copiado deixa de valer", async () => {
  const s = new Armazenamento();
  const token = await criarSessao(s, chaveAluno(EMAIL, CPF), SEGREDO);
  assert.ok(await validarSessao(s, token, SEGREDO));
  assert.equal(await revogarSessao(s, token, SEGREDO), true);
  assert.equal(await validarSessao(s, token, SEGREDO), null, "cookie copiado após o logout");
  assert.equal(await revogarSessao(s, token, SEGREDO), false, "revogar de novo não faz nada");
});

test("sessão: revogação exige assinatura válida (não derruba sessão alheia)", async () => {
  const s = new Armazenamento();
  const token = await criarSessao(s, chaveAluno(EMAIL, CPF), SEGREDO);
  assert.equal(await revogarSessao(s, token, "outro-segredo"), false);
  assert.ok(await validarSessao(s, token, SEGREDO), "sessão continua válida");
});

test("sessão: o cookie só vale enquanto o registro do servidor existir", async () => {
  const s = new Armazenamento();
  const token = await criarSessao(s, chaveAluno(EMAIL, CPF), SEGREDO);
  s.dados.clear();
  assert.equal(await validarSessao(s, token, SEGREDO), null, "registro apagado");
});

test("pedido de código: intervalo mínimo por aluno, e volta a valer depois do intervalo", async () => {
  const s = new Armazenamento();
  const alunoHash = chaveAluno(EMAIL, CPF);
  const t0 = 1_000_000;
  assert.equal(await podeEnviarCodigo(s, alunoHash, t0), true);
  assert.equal(await podeEnviarCodigo(s, alunoHash, t0 + 5000), false, "dentro do intervalo");
  assert.equal(await podeEnviarCodigo(s, alunoHash, t0 + INTERVALO_CODIGO_SEG * 1000), true);
});

test("código de acesso: correto abre, errado conta tentativas, expira e não pode ser reutilizado", async () => {
  const s = new Armazenamento();
  const alunoHash = chaveAluno(EMAIL, CPF);
  const codigo = await emitirCodigo(s, alunoHash, SEGREDO);
  const palpite = codigo === "000000" ? "111111" : "000000";
  assert.equal((await conferirCodigo(s, alunoHash, palpite, SEGREDO)).motivo, "incorreto");
  assert.equal((await conferirCodigo(s, alunoHash, codigo, SEGREDO)).ok, true);
  assert.equal((await conferirCodigo(s, alunoHash, codigo, SEGREDO)).ok, false, "código usado");

  const s2 = new Armazenamento();
  const c2 = await emitirCodigo(s2, alunoHash, SEGREDO);
  const errado = c2 === "000000" ? "111111" : "000000";
  for (let i = 0; i < 5; i++) await conferirCodigo(s2, alunoHash, errado, SEGREDO);
  assert.equal((await conferirCodigo(s2, alunoHash, c2, SEGREDO)).motivo, "bloqueado");

  const s3 = new Armazenamento();
  const c3 = await emitirCodigo(s3, alunoHash, SEGREDO, Date.now() - 20 * 60000);
  assert.equal((await conferirCodigo(s3, alunoHash, c3, SEGREDO)).motivo, "expirado");
});

test("classificação dos avisos da Kiwify (valores da documentação oficial)", () => {
  // Pares documentados: webhook_event_type + order_status
  assert.equal(classificarEvento({ webhook_event_type: "order_approved", order_status: "paid" }), "ativar");
  assert.equal(classificarEvento({ webhook_event_type: "order_refunded", order_status: "refunded" }), "bloquear_reembolso");
  assert.equal(classificarEvento({ webhook_event_type: "chargeback", order_status: "chargedback" }), "bloquear_chargeback");
  assert.equal(classificarEvento({ webhook_event_type: "order_rejected", order_status: "refused" }), "registrar_recusa");
  assert.equal(classificarEvento({ webhook_event_type: "subscription_late" }), "registrar_assinatura");
  assert.equal(classificarEvento({ webhook_event_type: "billet_created", order_status: "waiting_payment" }), "atualizar");
  // Assinatura cancelada registra o cancelamento da recorrência, sem bloquear nem cancelar a compra
  assert.equal(classificarEvento({ webhook_event_type: "subscription_canceled" }), "registrar_assinatura_cancelada");
  // Sem webhook_event_type, cai no order_status
  assert.equal(classificarEvento({ order_status: "paid" }), "ativar");
  assert.equal(classificarEvento({}), "atualizar");
});

test("reembolso chega como order_refunded e bloqueia a matrícula", async () => {
  const s = new Armazenamento();
  const compra = { order_id: "PED-7", webhook_event_type: "order_approved", order_status: "paid", Customer: { email: EMAIL, CPF: CPF, full_name: "Ana" }, Product: { product_name: "Novo Marco Regulatório" } };
  await enviar(s, compra);
  await enviar(s, { ...compra, webhook_event_type: "order_refunded", order_status: "refunded" });
  assert.equal((await matriculaDe(s)).situacao, "bloqueada_reembolso");
});

test("assinatura cancelada depois de chargeback não reabre nem cancela a compra à vista", async () => {
  const s = new Armazenamento();
  const compra = { order_id: "PED-8", webhook_event_type: "order_approved", order_status: "paid", Customer: { email: EMAIL, CPF: CPF, full_name: "Ana" }, Product: { product_name: "Novo Marco Regulatório" } };
  await enviar(s, compra);
  await enviar(s, { ...compra, webhook_event_type: "chargeback", order_status: "chargedback" });
  await enviar(s, { ...compra, webhook_event_type: "subscription_canceled", order_status: undefined });
  assert.equal((await matriculaDe(s)).situacao, "bloqueada_chargeback");
});

test("produto da Kiwify é associado ao curso do portal", () => {
  assert.equal(cursoDoProdutoPortal(CATALOGO, "Captação de Recursos para Instituições de Ensino").id, "captacao");
  assert.equal(cursoDoProdutoPortal(CATALOGO, "Planejamento Estratégico 80h").id, "planejamento-estrategico");
  assert.equal(cursoDoProdutoPortal(CATALOGO, "E-book A Universidade do Futuro"), null);
});

test("regra pura: atualização de nome não cria matrícula", () => {
  assert.equal(proximoEstado(null, { acao: "atualizar", pedido: "X", nome: "Ana", agora: "t" }), null);
});

test("AVA recebe o estado da matrícula, só com hash do aluno", async () => {
  const s = new Armazenamento();
  const enviados = [];
  const sincronizar = async (ev) => { enviados.push(ev); return { ok: true }; };
  const d = aviso("paid");
  await processarCompra(s, { bruto: JSON.stringify(d), dados: d, curso: NOVO_MARCO, email: EMAIL, cpf: CPF, sincronizar });
  assert.equal(enviados.length, 1);
  assert.equal(enviados[0].situacao, "ativa");
  assert.equal(enviados[0].alunoRef, chaveAluno(EMAIL, CPF));
  const texto = JSON.stringify(enviados[0]);
  assert.equal(texto.includes(EMAIL), false);
  assert.equal(texto.includes(CPF.replace(/\D/g, "")), false);
});

test("falha no AVA: a compra não é marcada como processada e o reenvio completa a sincronização", async () => {
  const s = new Armazenamento();
  let falhar = true;
  const chamadas = [];
  const sincronizar = async (ev) => {
    chamadas.push(ev);
    if (falhar) throw new Error("AVA indisponível");
  };
  const d = aviso("paid");
  const bruto = JSON.stringify(d);
  await assert.rejects(() => processarCompra(s, { bruto, dados: d, curso: NOVO_MARCO, email: EMAIL, cpf: CPF, sincronizar }), /AVA indisponível/);
  assert.equal(await s.get(`eventos/${createHash("sha256").update(bruto).digest("hex")}`), null, "marcador não pode existir");

  falhar = false;
  const r = await processarCompra(s, { bruto, dados: d, curso: NOVO_MARCO, email: EMAIL, cpf: CPF, sincronizar });
  assert.equal(r.duplicado, false, "reenvio não pode ser tratado como duplicado");
  assert.equal(chamadas.length, 2);
  assert.equal(chamadas[1].situacao, "ativa");
  const depois = await processarCompra(s, { bruto, dados: d, curso: NOVO_MARCO, email: EMAIL, cpf: CPF, sincronizar });
  assert.equal(depois.duplicado, true);
});
