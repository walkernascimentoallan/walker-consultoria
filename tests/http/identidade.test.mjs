// Testes da identificação por RA: regras do RA, Gestão, login por RA ou e-mail, isolamento,
// migração e integração portal–AVA (usa o handler real do sga-ava quando disponível).
// Rodar com: node --test tests/http/identidade.test.mjs
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createHmac, createHash } from "node:crypto";
import { AMBIENTE, mensagens, carregarAva } from "./ambiente.mjs";
import { limparLojas, conteudoBruto } from "./fake-blobs.mjs";

const { getStore } = await import("@netlify/blobs");
const { createHmac: _h } = await import("node:crypto");
const { chaveAluno } = await import("../../netlify/lib/cert-lib.mjs");
const ra = await import("../../netlify/lib/ra.mjs");
const { migrarRas } = await import("../../netlify/lib/migracao-ra.mjs");
const { resolverIdentificador } = await import("../../netlify/lib/acesso-identificador.mjs");
const { default: dados } = await import("../../netlify/functions/dados.mjs");
const { default: webhook } = await import("../../netlify/functions/kiwify-webhook.mjs");
const { default: codigo } = await import("../../netlify/functions/portal-codigo.mjs");
const { default: entrar } = await import("../../netlify/functions/portal-entrar.mjs");
const { default: sessao } = await import("../../netlify/functions/portal-sessao.mjs");
const { default: migrar } = await import("../../netlify/functions/admin-migrar-ra.mjs");

const { atribuirRa, vincularRaExistente, buscarRa, buscarRaDaIdentidade, lojaIdentidades, RA_RE } = ra;
const ORIGEM = "https://walkerconsultoria.com.br";
const ANA = { nome: "Ana Aluna", email: "ana@exemplo.com", cpf: "52998224725" };
const BIA = { nome: "Bia Aluna", email: "bia@exemplo.com", cpf: "11144477735" };
const CAIO = { nome: "Caio Aluno", email: "caio@exemplo.com", cpf: "12345678909" };
const MENSAGEM_PADRAO = "Se os dados corresponderem a uma compra ativa, enviaremos um código para o seu e-mail.";

beforeEach(() => {
  limparLojas();
  mensagens.length = 0;
  process.env.PORTAL_SEGREDO = AMBIENTE.PORTAL_SEGREDO;
  process.env.KIWIFY_TOKEN = AMBIENTE.KIWIFY_TOKEN;
  process.env.CERT_SALT = AMBIENTE.CERT_SALT;
});

const sistema = () => getStore({ name: "sistema", consistency: "strong" });
const identidades = () => lojaIdentidades();
const portal = () => getStore({ name: "portal", consistency: "strong" });

function req(caminho, { metodo = "GET", corpo, cookie, origem, ip = "10.1.0.1" } = {}) {
  const h = new Headers({ "x-nf-client-connection-ip": ip });
  if (corpo !== undefined) h.set("content-type", "application/json");
  if (cookie) h.set("cookie", cookie);
  if (origem) h.set("origin", origem);
  const body = corpo === undefined ? undefined : typeof corpo === "string" ? corpo : JSON.stringify(corpo);
  return new Request(`https://walkerconsultoria.com.br${caminho}`, { method: metodo, headers: h, body });
}

const contexto = (email, roles) => ({ clientContext: { user: { email, app_metadata: { roles } } } });
const admin = () => contexto("dono@walkerconsultoria.test", ["proprietario"]);
const secretaria = () => contexto("sec@walkerconsultoria.test", ["secretaria"]);

const operar = (ctx, corpo) => dados(req("/api/dados", { metodo: "POST", corpo }), ctx);

async function cursoBase() {
  const r = await operar(admin(), { op: "set", col: "cursos", id: "cursoc1", data: {
    nome: "Curso Teste", nivel: "Curso livre", disciplinas: [{ id: "d1", nome: "Disciplina", ch: 10 }],
  } });
  assert.equal(r.status, 200);
}

async function alunoGestao(id, pessoa, extra = {}, ctx = admin()) {
  return operar(ctx, { op: "set", col: "alunos", id, data: {
    nome: pessoa.nome, matricula: `M-${id}`, cursoId: "cursoc1", periodo: 1, status: "Ativo",
    email: pessoa.email, cpf: pessoa.cpf, ...extra,
  } });
}

const compra = (pessoa, pedido = "PED-1") => ({
  order_id: pedido, order_status: "paid", webhook_event_type: "order_approved",
  Customer: { email: pessoa.email, CPF: pessoa.cpf, full_name: pessoa.nome },
  Product: { product_name: "Novo Marco Regulatório na Prática", product_id: "p-nm" },
});

async function comprar(pessoa, pedido) {
  const bruto = JSON.stringify(compra(pessoa, pedido));
  const sig = createHmac("sha1", AMBIENTE.KIWIFY_TOKEN).update(bruto).digest("hex");
  const r = await webhook(req(`/api/kiwify?signature=${sig}`, { metodo: "POST", corpo: bruto }));
  assert.equal(r.status, 200, `compra recusada: ${await r.clone().text()}`);
  return r;
}

async function pedirCodigo(corpo) {
  return codigo(req("/api/portal/codigo", { metodo: "POST", corpo, origem: ORIGEM }));
}
const ultimoCodigo = () => {
  const m = mensagens[mensagens.length - 1];
  return m ? m.texto.match(/é (\d{6})\./)[1] : null;
};
async function entrarCom(corpo, codigoTexto) {
  return entrar(req("/api/portal/entrar", { metodo: "POST", corpo: { ...corpo, codigo: codigoTexto }, origem: ORIGEM }));
}
const cookieDe = (r) => (r.headers.get("set-cookie") || "").split(";")[0];

// ---------- regras do RA ----------

test("RAs são de 8 dígitos, distintos, mesmo com emissões simultâneas", async () => {
  const s = identidades();
  const pessoas = Array.from({ length: 20 }, (_, i) => `hash-${i}`);
  const emitidos = await Promise.all(pessoas.map((h) => atribuirRa(s, { hash: h, origem: "portal" })));
  assert.equal(new Set(emitidos).size, 20, "nenhum RA repetido");
  for (const r of emitidos) assert.match(r, /^\d{8}$/);
});

test("a mesma identidade sempre recebe o mesmo RA, inclusive em chamadas simultâneas", async () => {
  const s = identidades();
  const [a, b, c] = await Promise.all([1, 2, 3].map(() => atribuirRa(s, { hash: "mesmo", origem: "portal" })));
  assert.equal(a, b);
  assert.equal(b, c);
  assert.equal(await atribuirRa(s, { hash: "mesmo", origem: "portal" }), a);
});

test("RA importado não é reemitido pela sequência", async () => {
  const s = identidades();
  const importado = await vincularRaExistente(s, { ra: "00000001", hash: "h-antigo", origem: "gestao" });
  assert.equal(importado.ok, true);
  const novo = await atribuirRa(s, { hash: "h-novo", origem: "portal" });
  assert.notEqual(novo, "00000001");
});

test("formatos inválidos de RA são recusados sem gravar nada", async () => {
  const s = identidades();
  for (const v of ["RA1001", "1234567", "123456789", "0000000A", "00000000", "", null]) {
    const r = await vincularRaExistente(s, { ra: v, hash: "h", origem: "gestao" });
    assert.equal(r.ok, false, String(v));
    assert.equal(r.motivo, "formato");
  }
  assert.equal(RA_RE.test("00000001"), true);
  assert.equal(await s.get("id/h", { type: "json" }), null);
});

test("um RA já usado por outra identidade não é vinculado de novo", async () => {
  const s = identidades();
  await vincularRaExistente(s, { ra: "00000007", hash: "h-A", origem: "gestao" });
  const r = await vincularRaExistente(s, { ra: "00000007", hash: "h-B", origem: "gestao" });
  assert.deepEqual(r, { ok: false, motivo: "ra-em-uso" });
  assert.equal((await buscarRa(s, "00000007")).hash, "h-A");
  assert.equal(await s.get("id/h-B", { type: "json" }), null);
});

// ---------- Gestão ----------

test("aluno criado na Gestão recebe RA do servidor e ignora o RA enviado pelo navegador", async () => {
  await cursoBase();
  const r = await operar(admin(), { op: "set", col: "alunos", id: "alunoa1", data: {
    nome: ANA.nome, matricula: "M1", cursoId: "cursoc1", periodo: 1, status: "Ativo", ra: "99999999", email: ANA.email, cpf: ANA.cpf,
  } });
  assert.equal(r.status, 200);
  const gravado = await sistema().get("alunos/alunoa1", { type: "json" });
  assert.match(gravado.ra, /^\d{8}$/);
  assert.notEqual(gravado.ra, "99999999");
  // Código de matrícula é gerado pelo servidor (1º curso = RA); o código enviado pelo navegador é ignorado
  assert.equal(gravado.matricula, gravado.ra, "código de matrícula gerado pelo servidor");
});

test("atualização do aluno não troca o RA, mesmo que o navegador envie outro", async () => {
  await cursoBase();
  await alunoGestao("alunoa1", ANA);
  const original = (await sistema().get("alunos/alunoa1", { type: "json" })).ra;
  await operar(admin(), { op: "update", col: "alunos", id: "alunoa1", data: { nome: "Ana Renomeada", ra: "00000042" } });
  const depois = await sistema().get("alunos/alunoa1", { type: "json" });
  assert.equal(depois.ra, original);
  // Nome só muda pela edição explícita da pessoa: matrícula não renomeia a pessoa
  assert.equal(depois.nome, ANA.nome);
});

test("RA é o mesmo na Gestão e na compra, em qualquer ordem", async () => {
  await cursoBase();
  // Compra primeiro
  await comprar(ANA, "PED-A");
  const raCompra = await buscarRaDaIdentidade(identidades(), chaveAluno(ANA.email, ANA.cpf));
  await alunoGestao("alunoa1", ANA);
  assert.equal((await sistema().get("alunos/alunoa1", { type: "json" })).ra, raCompra);
  // Gestão primeiro
  await alunoGestao("alunoa2", BIA);
  const raGestao = (await sistema().get("alunos/alunoa2", { type: "json" })).ra;
  await comprar(BIA, "PED-B");
  assert.equal(await buscarRaDaIdentidade(identidades(), chaveAluno(BIA.email, BIA.cpf)), raGestao);
});

test("secretaria cadastra aluno, mas o RA continua sendo emitido pelo servidor", async () => {
  await cursoBase();
  const r = await operar(secretaria(), { op: "set", col: "alunos", id: "alunoa3", data: {
    nome: CAIO.nome, matricula: "M3", cursoId: "cursoc1", periodo: 1, status: "Ativo", ra: "12345678", email: CAIO.email, cpf: CAIO.cpf,
  } });
  assert.equal(r.status, 200);
  assert.notEqual((await sistema().get("alunos/alunoa3", { type: "json" })).ra, "12345678");
});

// ---------- login por RA ou e-mail ----------

test("login por RA envia o código ao e-mail cadastrado", async () => {
  await comprar(ANA, "PED-L1");
  const ra1 = await buscarRaDaIdentidade(identidades(), chaveAluno(ANA.email, ANA.cpf));
  const r = await pedirCodigo({ identificador: ra1 });
  assert.equal(r.status, 200);
  assert.equal(mensagens.length, 1);
  assert.equal(mensagens[0].para, ANA.email);
});

test("RA sozinho não abre sessão: sem o código, o login é recusado", async () => {
  await comprar(ANA, "PED-L2");
  const ra1 = await buscarRaDaIdentidade(identidades(), chaveAluno(ANA.email, ANA.cpf));
  await pedirCodigo({ identificador: ra1 });
  const r = await entrarCom({ identificador: ra1 }, "000000");
  assert.equal(r.status, 401);
  assert.equal(r.headers.get("set-cookie"), null);
});

test("código correto com RA abre sessão e a sessão mostra o RA do próprio aluno", async () => {
  await comprar(ANA, "PED-L3");
  const ra1 = await buscarRaDaIdentidade(identidades(), chaveAluno(ANA.email, ANA.cpf));
  await pedirCodigo({ identificador: ra1 });
  const r = await entrarCom({ identificador: ra1 }, ultimoCodigo());
  assert.equal(r.status, 200);
  const cookie = cookieDe(r);
  const s = await sessao(req("/api/portal/sessao", { cookie }));
  const corpo = await s.json();
  assert.equal(corpo.ra, ra1);
});

test("login por e-mail cadastrado funciona com código", async () => {
  await comprar(ANA, "PED-L4");
  await pedirCodigo({ identificador: ANA.email });
  const r = await entrarCom({ identificador: ANA.email }, ultimoCodigo());
  assert.equal(r.status, 200);
});

test("RA inexistente e e-mail desconhecido recebem a mesma resposta, sem enviar nada", async () => {
  await comprar(ANA, "PED-L5");
  const existe = await pedirCodigo({ identificador: "00009999" });
  const naoExiste = await pedirCodigo({ identificador: "naoexiste@exemplo.com" });
  assert.equal(existe.status, naoExiste.status);
  assert.deepEqual(await existe.json(), await naoExiste.json());
  assert.equal(mensagens.length, 0);
});

test("e-mail usado por duas identidades não serve para login; o RA de cada um continua valendo", async () => {
  await comprar(ANA, "PED-L6");
  await comprar({ ...BIA, email: ANA.email }, "PED-L7");
  await pedirCodigo({ identificador: ANA.email });
  assert.equal(mensagens.length, 0, "login por e-mail ambíguo não envia código");
  const raBia = await buscarRaDaIdentidade(identidades(), chaveAluno(ANA.email, BIA.cpf));
  await pedirCodigo({ identificador: raBia });
  assert.equal(mensagens.length, 1);
});

test("o código é guardado de forma protegida, não em texto aberto", async () => {
  await comprar(ANA, "PED-L8");
  await pedirCodigo({ identificador: ANA.email });
  const codigoEnviado = ultimoCodigo();
  const guardados = [...(portal()._mapa || new Map()).entries()];
  const bruto = JSON.stringify(guardados.map(([k, v]) => [k, v.valor ? v.valor.toString() : v]));
  assert.equal(bruto.includes(codigoEnviado), false);
});

test("CPF não aparece em respostas, mensagens de login nem na sessão", async () => {
  await comprar(ANA, "PED-L9");
  const resp = await pedirCodigo({ identificador: ANA.email });
  assert.equal((await resp.text()).includes(ANA.cpf), false);
  const r = await entrarCom({ identificador: ANA.email }, ultimoCodigo());
  assert.equal((await r.text()).includes(ANA.cpf), false);
  const s = await sessao(req("/api/portal/sessao", { cookie: cookieDe(r) }));
  assert.equal((await s.text()).includes(ANA.cpf), false);
  assert.equal(mensagens.some((m) => m.texto.includes(ANA.cpf)), false);
});

test("conta anterior ao RA (e-mail + CPF) entra e recebe RA na primeira vez", async () => {
  await comprar(ANA, "PED-L10");
  assert.equal(await buscarRaDaIdentidade(identidades(), chaveAluno(ANA.email, ANA.cpf)) === null, false);
  // Simula conta anterior: remove o vínculo de RA e o índice de e-mail, como era antes desta mudança
  const s = identidades();
  const h = chaveAluno(ANA.email, ANA.cpf);
  await s.delete(`id/${h}`);
  await pedirCodigo({ email: ANA.email, cpf: ANA.cpf });
  const r = await entrarCom({ email: ANA.email, cpf: ANA.cpf }, ultimoCodigo());
  assert.equal(r.status, 200);
  assert.match(await buscarRaDaIdentidade(s, h), /^\d{8}$/);
  // Depois disso, o login por RA passa a funcionar (intervalo entre códigos é respeitado: aguarda liberação no teste)
  const ra1 = await buscarRaDaIdentidade(s, h);
  await portal().delete(`codigos-pedidos/${h}`);
  const antes = mensagens.length;
  await pedirCodigo({ identificador: ra1 });
  assert.equal(mensagens.length, antes + 1, "novo código enviado");
  assert.equal((await entrarCom({ identificador: ra1 }, ultimoCodigo())).status, 200);
});

test("aluno da Gestão só entra com vínculo de graduação: Ativo, curso de graduação e matrícula em curso", async () => {
  await operar(admin(), { op: "set", col: "cursos", id: "cursograd", data: {
    nome: "Graduação Teste", nivel: "Graduação", disciplinas: [{ id: "dgrad", nome: "Disciplina", ch: 10 }],
  } });
  await operar(admin(), { op: "set", col: "alunos", id: "alunograd", data: {
    nome: ANA.nome, matricula: "G-1", cursoId: "cursograd", periodo: 1, status: "Ativo", email: ANA.email, cpf: ANA.cpf,
  } });
  // Cadastro Ativo sem matrícula: não recebe código
  await pedirCodigo({ identificador: ANA.email });
  assert.equal(mensagens.length, 0, "Ativo sem matrícula não recebe código");
  // Com matrícula em curso: recebe e entra (libera o intervalo entre pedidos, como no teste de conta anterior)
  await portal().delete("codigos-pedidos/" + chaveAluno(ANA.email, ANA.cpf));
  await operar(admin(), { op: "set", col: "matriculas", id: "matgrad", data: {
    alunoId: "alunograd", disciplinaId: "dgrad", periodoLetivo: "2026.1", situacao: "Cursando",
  } });
  await pedirCodigo({ identificador: ANA.email });
  assert.equal(mensagens.length, 1, "Ativo com matrícula Cursando recebe código");
  assert.equal((await entrarCom({ identificador: ANA.email }, ultimoCodigo())).status, 200);

  // Trancado não recebe código, mesmo com matrícula
  await operar(admin(), { op: "update", col: "alunos", id: "alunograd", data: { status: "Trancado" } });
  await portal().delete("codigos-pedidos/" + chaveAluno(ANA.email, ANA.cpf));
  const antes = mensagens.length;
  await pedirCodigo({ identificador: ANA.email });
  assert.equal(mensagens.length, antes, "trancado não recebe código");
});

// ---------- isolamento ----------

test("sessão de um aluno nunca devolve o RA de outro aluno", async () => {
  await comprar(ANA, "PED-I1");
  await comprar(BIA, "PED-I2");
  const raAna = await buscarRaDaIdentidade(identidades(), chaveAluno(ANA.email, ANA.cpf));
  const raBia = await buscarRaDaIdentidade(identidades(), chaveAluno(BIA.email, BIA.cpf));
  await pedirCodigo({ identificador: ANA.email });
  const cookieAna = cookieDe(await entrarCom({ identificador: ANA.email }, ultimoCodigo()));
  const corpo = await (await sessao(req("/api/portal/sessao", { cookie: cookieAna }))).json();
  assert.equal(corpo.ra, raAna);
  assert.notEqual(corpo.ra, raBia);
});

test("conhecer o RA de outro aluno não dá acesso: sem o código, não há sessão", async () => {
  await comprar(ANA, "PED-I3");
  await comprar(BIA, "PED-I4");
  const raBia = await buscarRaDaIdentidade(identidades(), chaveAluno(BIA.email, BIA.cpf));
  await pedirCodigo({ identificador: raBia });
  const r = await entrarCom({ identificador: raBia }, "123456");
  assert.equal(r.status, 401);
  const s = await sessao(req("/api/portal/sessao"));
  assert.equal(s.status, 401);
});

test("código enviado para o RA de B não serve para entrar como A", async () => {
  await comprar(ANA, "PED-I5");
  await comprar(BIA, "PED-I6");
  const raBia = await buscarRaDaIdentidade(identidades(), chaveAluno(BIA.email, BIA.cpf));
  await pedirCodigo({ identificador: raBia });
  const codigoDeBia = ultimoCodigo();
  const r = await entrarCom({ identificador: ANA.email }, codigoDeBia);
  assert.equal(r.status, 401, "código de outro aluno não vale para A");
});

// ---------- migração ----------

test("simulação da migração não grava nada", async () => {
  await cursoBase();
  await sistema().setJSON("alunos/m1", { nome: "Legado", matricula: "L1", cursoId: "cursoc1", email: ANA.email, cpf: ANA.cpf, ra: "00000010", status: "Ativo" });
  await sistema().setJSON("alunos/m2", { nome: "Sem RA", matricula: "L2", cursoId: "cursoc1", email: BIA.email, cpf: BIA.cpf, status: "Ativo" });
  const antes = JSON.stringify([...sistema()._mapa.keys()]);
  const { relatorio, gravar } = await migrarRas({
    identidades: identidades(),
    alunos: [
      { id: "m1", ...(await sistema().get("alunos/m1", { type: "json" })) },
      { id: "m2", ...(await sistema().get("alunos/m2", { type: "json" })) },
    ],
    aplicar: false,
  });
  assert.equal(relatorio.total, 2);
  assert.equal(relatorio.vinculados, 1);
  assert.equal(relatorio.emitidos, 1);
  assert.deepEqual(gravar, []);
  assert.equal(identidades()._mapa.size, 0, "identidades intocadas");
  assert.equal(JSON.stringify([...sistema()._mapa.keys()]), antes);
});

test("migração preserva RA válido existente e só emite para quem não tem RA", async () => {
  const alunos = [
    { id: "m1", nome: "Ana", email: ANA.email, cpf: ANA.cpf, ra: "00000010", status: "Ativo" },
    { id: "m2", nome: "Bia", email: BIA.email, cpf: BIA.cpf, status: "Ativo" },
  ];
  const { relatorio, gravar } = await migrarRas({ identidades: identidades(), alunos, aplicar: true });
  assert.equal(relatorio.vinculados, 1);
  assert.equal(relatorio.emitidos, 1);
  assert.equal(gravar.length, 1);
  assert.equal(gravar[0].alunoId, "m2");
  assert.equal(await buscarRaDaIdentidade(identidades(), chaveAluno(ANA.email, ANA.cpf)), "00000010");
  assert.match(gravar[0].ra, /^\d{8}$/);
  assert.notEqual(gravar[0].ra, "00000010");
});

test("migração não corrige conflito: RA duplicado na Gestão vai para o relatório", async () => {
  const alunos = [
    { id: "m1", nome: "Ana", email: ANA.email, cpf: ANA.cpf, ra: "00000020", status: "Ativo" },
    { id: "m2", nome: "Bia", email: BIA.email, cpf: BIA.cpf, ra: "00000020", status: "Ativo" },
  ];
  const { relatorio, gravar } = await migrarRas({ identidades: identidades(), alunos, aplicar: true });
  assert.equal(relatorio.conflitos.length, 1);
  assert.equal(relatorio.conflitos[0].alunoId, "m2");
  assert.equal(relatorio.conflitos[0].motivo, "ra-duplicado-na-gestao");
  assert.deepEqual(gravar, [], "o conflito não recebe RA novo nem é alterado");
});

test("migração não troca RA de identidade que já tem outro RA", async () => {
  await comprar(ANA, "PED-M1");
  const raCompra = await buscarRaDaIdentidade(identidades(), chaveAluno(ANA.email, ANA.cpf));
  const alunos = [{ id: "m1", nome: "Ana", email: ANA.email, cpf: ANA.cpf, ra: "00000099", status: "Ativo" }];
  const { relatorio } = await migrarRas({ identidades: identidades(), alunos, aplicar: true });
  assert.equal(relatorio.conflitos[0].motivo, "identidade-com-outro-ra");
  assert.equal(await buscarRaDaIdentidade(identidades(), chaveAluno(ANA.email, ANA.cpf)), raCompra);
});

test("relatório da migração não contém CPF nem e-mail", async () => {
  const alunos = [
    { id: "m1", nome: "Ana", email: ANA.email, cpf: ANA.cpf, status: "Ativo" },
    { id: "m2", nome: "Bia", email: BIA.email, cpf: BIA.cpf, ra: "00000020", status: "Ativo" },
    { id: "m3", nome: "Caio", email: CAIO.email, cpf: CAIO.cpf, ra: "00000020", status: "Ativo" },
  ];
  const { relatorio } = await migrarRas({ identidades: identidades(), alunos, aplicar: true });
  const texto = JSON.stringify(relatorio);
  for (const v of [ANA.cpf, BIA.cpf, CAIO.cpf, ANA.email, BIA.email, CAIO.email]) assert.equal(texto.includes(v), false);
});

test("endpoint de migração: secretaria é recusada; administrador simula e aplica", async () => {
  await cursoBase();
  await alunoGestao("alunoa1", ANA);
  const naoAdmin = await migrar(req("/api/admin/migrar-ra", { metodo: "POST", corpo: { aplicar: false } }), secretaria());
  assert.equal(naoAdmin.status, 403);
  const semLogin = await migrar(req("/api/admin/migrar-ra", { metodo: "POST", corpo: { aplicar: false } }), {});
  assert.equal(semLogin.status, 401);
  const simulou = await migrar(req("/api/admin/migrar-ra", { metodo: "POST", corpo: {} }), admin());
  assert.equal((await simulou.json()).aplicado, false);
  const aplicou = await migrar(req("/api/admin/migrar-ra", { metodo: "POST", corpo: { aplicar: true } }), admin());
  const corpo = await aplicou.json();
  assert.equal(corpo.aplicado, true);
  const registros = [...sistema()._mapa.keys()].filter((k) => k.startsWith("log/"));
  assert.ok(registros.some((k) => k.includes("migrar-ra")), "migração registrada no log");
});

// ---------- integração portal–AVA ----------

const SEGREDO_AVA = AMBIENTE.PORTAL_AVA_SEGREDO;
async function enviarAva(evento) {
  const handler = await carregarAva();
  const corpo = JSON.stringify(evento);
  const carimbo = String(Date.now());
  const assinatura = createHmac("sha256", SEGREDO_AVA).update(`${carimbo}.${corpo}`).digest("hex");
  return handler(new Request(`${AMBIENTE.AVA_URL}/api/matriculas`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-carimbo": carimbo, "x-assinatura": assinatura },
    body: corpo,
  }));
}

test("compra envia o RA ao AVA; a matrícula no AVA fica vinculada ao RA", async () => {
  await comprar(ANA, "PED-AVA1");
  const raAna = await buscarRaDaIdentidade(identidades(), chaveAluno(ANA.email, ANA.cpf));
  const ava = getStore({ name: "ava-matriculas", consistency: "strong" });
  const indice = await ava.get(`ra/${raAna}`, { type: "json" });
  assert.equal(indice.alunoRef, chaveAluno(ANA.email, ANA.cpf));
  const matricula = await ava.get(`matriculas/${chaveAluno(ANA.email, ANA.cpf)}/novo-marco`, { type: "json" });
  assert.equal(matricula.ra, raAna);
});

test("AVA recusa (409) associar a um segundo aluno um RA já vinculado", async () => {
  await comprar(ANA, "PED-AVA2");
  const raAna = await buscarRaDaIdentidade(identidades(), chaveAluno(ANA.email, ANA.cpf));
  const r = await enviarAva({
    alunoRef: chaveAluno(BIA.email, BIA.cpf), cursoId: "novo-marco", situacao: "ativa", pedido: "PED-X", ra: raAna,
  });
  assert.equal(r.status, 409);
  const ava = getStore({ name: "ava-matriculas", consistency: "strong" });
  assert.equal(await ava.get(`matriculas/${chaveAluno(BIA.email, BIA.cpf)}/novo-marco`, { type: "json" }), null);
});

test("AVA recusa RA com formato inválido (422) e aceita evento sem RA (compatibilidade)", async () => {
  const invalido = await enviarAva({ alunoRef: chaveAluno(ANA.email, ANA.cpf), cursoId: "novo-marco", situacao: "ativa", pedido: "P", ra: "RA1" });
  assert.equal(invalido.status, 422);
  const semRa = await enviarAva({ alunoRef: chaveAluno(CAIO.email, CAIO.cpf), cursoId: "novo-marco", situacao: "ativa", pedido: "P2" });
  assert.equal(semRa.status, 200);
});

test("AVA mantém a assinatura: evento sem HMAC válido é recusado", async () => {
  const handler = await carregarAva();
  const r = await handler(new Request(`${AMBIENTE.AVA_URL}/api/matriculas`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-carimbo": String(Date.now()), "x-assinatura": "00".repeat(32) },
    body: JSON.stringify({ alunoRef: chaveAluno(ANA.email, ANA.cpf), cursoId: "novo-marco", situacao: "ativa", pedido: "X", ra: "00000001" }),
  }));
  assert.equal(r.status, 401);
});

test("o mesmo RA reenviado pela mesma compra é idempotente (sem conflito)", async () => {
  await comprar(ANA, "PED-AVA3");
  const raAna = await buscarRaDaIdentidade(identidades(), chaveAluno(ANA.email, ANA.cpf));
  const r = await enviarAva({
    alunoRef: chaveAluno(ANA.email, ANA.cpf), cursoId: "novo-marco", situacao: "ativa", pedido: "PED-AVA3", ra: raAna,
  });
  assert.equal(r.status, 200);
});
