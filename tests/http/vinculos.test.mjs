// Vínculo acadêmico, RA nas matrículas, compras, relatório de dependência e alteração cadastral.
// Rodar com: node --test tests/http/vinculos.test.mjs
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { AMBIENTE, mensagens } from "./ambiente.mjs";
import { limparLojas } from "./fake-blobs.mjs";

const { getStore } = await import("@netlify/blobs");
const { chaveAluno } = await import("../../netlify/lib/cert-lib.mjs");
const ra = await import("../../netlify/lib/ra.mjs");
const vinc = await import("../../netlify/lib/vinculo-academico.mjs");
const { migrarRas } = await import("../../netlify/lib/migracao-ra.mjs");
const { gerarRelatorio } = await import("../../netlify/lib/relatorio-identidade.mjs");
const { default: dados } = await import("../../netlify/functions/dados.mjs");
const { default: webhook } = await import("../../netlify/functions/kiwify-webhook.mjs");
const { default: codigo } = await import("../../netlify/functions/portal-codigo.mjs");
const { default: entrar } = await import("../../netlify/functions/portal-entrar.mjs");
const { default: sessao } = await import("../../netlify/functions/portal-sessao.mjs");
const { default: relatorioEp } = await import("../../netlify/functions/admin-relatorio-identidade.mjs");
const { default: alterarEp } = await import("../../netlify/functions/admin-alterar-identidade.mjs");

const ORIGEM = "https://walkerconsultoria.com.br";
const ANA = { nome: "Ana Aluna", email: "ana@exemplo.com", cpf: "52998224725" };
const BIA = { nome: "Bia Aluna", email: "bia@exemplo.com", cpf: "11144477735" };
const CAIO = { nome: "Caio Aluno", email: "caio@exemplo.com", cpf: "12345678909" };
const NOVO_EMAIL = "ana.nova@exemplo.com";
const CPF_NOVO = "98765432100";

beforeEach(() => {
  limparLojas();
  mensagens.length = 0;
  process.env.PORTAL_SEGREDO = AMBIENTE.PORTAL_SEGREDO;
  process.env.KIWIFY_TOKEN = AMBIENTE.KIWIFY_TOKEN;
  process.env.CERT_SALT = AMBIENTE.CERT_SALT;
});

const sistema = () => getStore({ name: "sistema", consistency: "strong" });
const identidades = () => ra.lojaIdentidades();
const portal = () => getStore({ name: "portal", consistency: "strong" });
const certificados = () => getStore({ name: "certificados", consistency: "strong" });

function req(caminho, { metodo = "GET", corpo, cookie, origem, ip = "10.2.0.1" } = {}) {
  const h = new Headers({ "x-nf-client-connection-ip": ip });
  if (corpo !== undefined) h.set("content-type", "application/json");
  if (cookie) h.set("cookie", cookie);
  if (origem) h.set("origin", origem);
  return new Request(`https://walkerconsultoria.com.br${caminho}`, {
    method: metodo, headers: h, body: corpo === undefined ? undefined : typeof corpo === "string" ? corpo : JSON.stringify(corpo),
  });
}
const contexto = (email, roles) => ({ clientContext: { user: { email, app_metadata: { roles } } } });
const admin = () => contexto("dono@walkerconsultoria.test", ["proprietario"]);
const secretaria = () => contexto("sec@walkerconsultoria.test", ["secretaria"]);
const operar = (ctx, corpo) => dados(req("/api/dados", { metodo: "POST", corpo }), ctx);

async function curso(id, nivel) {
  const r = await operar(admin(), { op: "set", col: "cursos", id, data: {
    nome: `Curso ${id}`, nivel, disciplinas: [{ id: `d-${id}`, nome: "Disciplina", ch: 10 }],
  } });
  assert.equal(r.status, 200);
}
async function aluno(id, pessoa, cursoId, extra = {}) {
  const r = await operar(admin(), { op: "set", col: "alunos", id, data: {
    nome: pessoa.nome, matricula: `M-${id}`, cursoId, periodo: 1, status: "Ativo",
    email: pessoa.email, cpf: pessoa.cpf, ...extra,
  } });
  assert.equal(r.status, 200, `aluno: ${await r.clone().text()}`);
  return r;
}
async function matricula(id, alunoId, cursoId, situacao = "Cursando") {
  const r = await operar(admin(), { op: "set", col: "matriculas", id, data: {
    alunoId, disciplinaId: `d-${cursoId}`, periodoLetivo: "2026.1", situacao,
  } });
  assert.equal(r.status, 200, `matrícula: ${await r.clone().text()}`);
}

const produto = (nome) => ({ "Novo Marco": "Novo Marco Regulatório na Prática", "Gestão de Polos": "Gestão de Polos EAD" })[nome] || nome;
async function comprar(pessoa, pedido, nomeProduto = "Novo Marco", evento = "order_approved", status = "paid") {
  const corpo = JSON.stringify({
    order_id: pedido, order_status: status, webhook_event_type: evento,
    Customer: { email: pessoa.email, CPF: pessoa.cpf, full_name: pessoa.nome },
    Product: { product_name: produto(nomeProduto), product_id: "p" },
  });
  const sig = createHmac("sha1", AMBIENTE.KIWIFY_TOKEN).update(corpo).digest("hex");
  const r = await webhook(req(`/api/kiwify?signature=${sig}`, { metodo: "POST", corpo, ip: "10.2.0.9" }));
  assert.equal(r.status, 200, `compra: ${await r.clone().text()}`);
}

const hashDe = (p) => chaveAluno(p.email, p.cpf);
const liberarPedido = (hash) => portal().delete(`codigos-pedidos/${hash}`);
const ultimoCodigo = () => mensagens[mensagens.length - 1].texto.match(/é (\d{6})\./)[1];

// Pede código para o identificador. Devolve o código enviado, ou null se nada foi enviado.
async function pedirCodigo(identificador, hash) {
  await liberarPedido(hash);
  const antes = mensagens.length;
  await codigo(req("/api/portal/codigo", { metodo: "POST", corpo: { identificador }, origem: ORIGEM }));
  return mensagens.length === antes ? null : ultimoCodigo();
}
// Entra com o identificador. Devolve o cookie de sessão, ou null.
async function entrarCom(identificador, hash) {
  const c = await pedirCodigo(identificador, hash);
  if (!c) return null;
  const r = await entrar(req("/api/portal/entrar", { metodo: "POST", corpo: { identificador, codigo: c }, origem: ORIGEM }));
  if (r.status !== 200) return null;
  return (r.headers.get("set-cookie") || "").split(";")[0];
}
const sessaoDe = async (cookie) => (await sessao(req("/api/portal/sessao", { cookie }))).json();

// ---------- vínculo de graduação ----------

test("graduação: cadastro Ativo com matrícula Cursando em curso de graduação libera o acesso", async () => {
  await curso("tstcgrad", "Graduação");
  await aluno("tstag1", ANA, "tstcgrad");
  await matricula("tstmg1", "tstag1", "tstcgrad");
  const cookie = await entrarCom(ANA.email, hashDe(ANA));
  assert.ok(cookie, "entrou");
  const s = await sessaoDe(cookie);
  assert.equal(s.acessos.graduacao, true);
  assert.deepEqual(s.acessos.cursosLivres, []);
});

test("curso livre: cadastro Ativo em curso livre, sem compra, não libera o portal", async () => {
  await curso("tstclivre", "Curso livre");
  await aluno("tstal1", ANA, "tstclivre");
  await matricula("tstml1", "tstal1", "tstclivre");
  assert.equal(await pedirCodigo(ANA.email, hashDe(ANA)), null);
});

test("sem matrícula ativa (Aprovado) não libera, mesmo com cadastro Ativo em graduação", async () => {
  await curso("tstcgrad2", "Graduação");
  await aluno("tstag2", ANA, "tstcgrad2");
  await matricula("tstmg2", "tstag2", "tstcgrad2", "Aprovado");
  assert.equal(await pedirCodigo(ANA.email, hashDe(ANA)), null);
});

test("Pós-graduação e Progressão Parcial também liberam", async () => {
  await curso("tstcpos", "Pós-graduação");
  await aluno("tstap1", BIA, "tstcpos");
  await matricula("tstmp1", "tstap1", "tstcpos", "Progressão Parcial");
  assert.ok(await pedirCodigo(BIA.email, hashDe(BIA)));
});

test("Desligado ou Trancado perde o acesso", async () => {
  await curso("tstcgrad3", "Graduação");
  await aluno("tstag3", ANA, "tstcgrad3");
  await matricula("tstmg3", "tstag3", "tstcgrad3");
  assert.ok(await pedirCodigo(ANA.email, hashDe(ANA)));
  await operar(admin(), { op: "update", col: "alunos", id: "tstag3", data: { status: "Trancado" } });
  assert.equal(await pedirCodigo(ANA.email, hashDe(ANA)), null);
});

test("excluir a matrícula retira o acesso", async () => {
  await curso("tstcgrad4", "Graduação");
  await aluno("tstag4", ANA, "tstcgrad4");
  await matricula("tstmg4", "tstag4", "tstcgrad4");
  await operar(admin(), { op: "delete", col: "matriculas", id: "tstmg4" });
  assert.equal(await pedirCodigo(ANA.email, hashDe(ANA)), null);
});

test("mudar o curso do aluno para curso livre retira o acesso de graduação", async () => {
  await curso("tstcgrad5", "Graduação");
  await curso("tstclivre5", "Curso livre");
  await aluno("tstag5", ANA, "tstcgrad5");
  await matricula("tstmg5", "tstag5", "tstcgrad5");
  await operar(admin(), { op: "update", col: "alunos", id: "tstag5", data: { cursoId: "tstclivre5" } });
  assert.equal(await pedirCodigo(ANA.email, hashDe(ANA)), null);
});

test("mudar o nível do curso para Curso livre retira o acesso (recalcula alunos do curso)", async () => {
  await curso("tstcgrad6", "Graduação");
  await aluno("tstag6", ANA, "tstcgrad6");
  await matricula("tstmg6", "tstag6", "tstcgrad6");
  await operar(admin(), { op: "update", col: "cursos", id: "tstcgrad6", data: { nivel: "Curso livre" } });
  assert.equal(await pedirCodigo(ANA.email, hashDe(ANA)), null);
});

test("índice e varredura completa dão o mesmo resultado nos mesmos estados", async () => {
  await curso("tstcgrad7", "Graduação");
  await curso("tstclivre7", "Curso livre");
  await aluno("tstag7", ANA, "tstcgrad7");
  await aluno("tstal7", BIA, "tstclivre7");
  await matricula("tstmg7", "tstag7", "tstcgrad7");
  await matricula("tstml7", "tstal7", "tstclivre7");
  const casos = [[hashDe(ANA), true], [hashDe(BIA), false], [hashDe(CAIO), false]];
  const s = sistema();
  for (const [h, esperado] of casos) {
    assert.equal(await vinc.temVinculoGraduacao(s, h), esperado, "varredura");
  }
  await s.setJSON("indice/pronto", { em: "teste" });
  for (const [h, esperado] of casos) {
    assert.equal(await vinc.temVinculoGraduacao(s, h), esperado, "índice");
  }
});

test("sessão mostra origens separadas: curso livre comprado e graduação", async () => {
  await curso("tstcgrad8", "Graduação");
  await aluno("tstag8", ANA, "tstcgrad8");
  await matricula("tstmg8", "tstag8", "tstcgrad8");
  await comprar(ANA, "PED-8");
  const cookie = await entrarCom(ANA.email, hashDe(ANA));
  const s = await sessaoDe(cookie);
  assert.equal(s.acessos.graduacao, true);
  assert.deepEqual(s.acessos.cursosLivres, ["novo-marco"]);
});

// ---------- RA nas matrículas ----------

test("a matrícula da Gestão herda o RA do aluno", async () => {
  await curso("tstcra1", "Graduação");
  await aluno("tstara1", ANA, "tstcra1");
  await matricula("tstmra1", "tstara1", "tstcra1");
  const raAluno = (await sistema().get("alunos/tstara1", { type: "json" })).ra;
  assert.match(raAluno, /^\d{8}$/);
  assert.equal((await sistema().get("matriculas/tstmra1", { type: "json" })).ra, raAluno);
});

test("a compra grava o RA na matrícula do portal", async () => {
  await comprar(ANA, "PED-R1");
  const raAna = await ra.buscarRaDaIdentidade(identidades(), hashDe(ANA));
  assert.equal((await portal().get(`matriculas/${hashDe(ANA)}/novo-marco`, { type: "json" })).ra, raAna);
});

test("segundo curso comprado pela mesma pessoa usa o mesmo RA", async () => {
  await comprar(ANA, "PED-R2a", "Novo Marco");
  const raAna = await ra.buscarRaDaIdentidade(identidades(), hashDe(ANA));
  await comprar(ANA, "PED-R2b", "Gestão de Polos");
  assert.equal(await ra.buscarRaDaIdentidade(identidades(), hashDe(ANA)), raAna);
  assert.equal((await portal().get(`matriculas/${hashDe(ANA)}/gestao-polos`, { type: "json" })).ra, raAna);
});

test("dois cadastros da Gestão da mesma pessoa (dois cursos) compartilham o RA sem conflito na migração", async () => {
  await curso("tstcdup1", "Graduação");
  await curso("tstcdup2", "Graduação");
  await aluno("tstadup1", ANA, "tstcdup1");
  await aluno("tstadup2", ANA, "tstcdup2");
  const ra1 = (await sistema().get("alunos/tstadup1", { type: "json" })).ra;
  const ra2 = (await sistema().get("alunos/tstadup2", { type: "json" })).ra;
  assert.equal(ra1, ra2, "mesma identidade, mesmo RA");
  const alunos = [
    { id: "tstadup1", ...(await sistema().get("alunos/tstadup1", { type: "json" })) },
    { id: "tstadup2", ...(await sistema().get("alunos/tstadup2", { type: "json" })) },
  ];
  const { relatorio } = await migrarRas({ identidades: identidades(), alunos, aplicar: false });
  assert.equal(relatorio.conflitos.length, 0);
});

test("mesmo RA em cadastros de pessoas diferentes continua sendo conflito", async () => {
  const alunos = [
    { id: "x1", nome: "Ana", email: ANA.email, cpf: ANA.cpf, ra: "00000050", status: "Ativo" },
    { id: "x2", nome: "Bia", email: BIA.email, cpf: BIA.cpf, ra: "00000050", status: "Ativo" },
  ];
  const { relatorio } = await migrarRas({ identidades: identidades(), alunos, aplicar: false });
  assert.equal(relatorio.conflitos.length, 1);
  assert.equal(relatorio.conflitos[0].motivo, "ra-duplicado-na-gestao");
});

// ---------- compras ----------

test("compra recusada não cria RA", async () => {
  await comprar(BIA, "PED-N1", "Novo Marco", "order_rejected", "refused");
  assert.equal(await identidades().get(`id/${hashDe(BIA)}`, { type: "json" }), null);
});

test("estorno de comprador novo não cria RA", async () => {
  await comprar(BIA, "PED-N2", "Novo Marco", "order_refunded", "refunded");
  assert.equal(await identidades().get(`id/${hashDe(BIA)}`, { type: "json" }), null);
});

test("CPF é indexado por HMAC: nenhuma chave guarda o CPF em texto", async () => {
  await comprar(ANA, "PED-C1");
  const { blobs } = await identidades().list({ prefix: "" });
  const chaves = blobs.map((b) => b.key);
  assert.ok(chaves.some((k) => k.startsWith("cpf/")), "índice de CPF existe");
  for (const k of chaves) assert.equal(k.includes(ANA.cpf), false, k);
});

test("o mesmo CPF com dois e-mails vira duplicidade no relatório", async () => {
  await comprar(ANA, "PED-C2a");
  await comprar({ ...ANA, email: "outra@exemplo.com" }, "PED-C2b");
  const r = await gerarRelatorio({ identidades: identidades(), portal: portal(), sistema: sistema(), catalogoIds: [] });
  assert.equal(r.duplicidades.cpfAmbiguo, 1);
});

// ---------- relatório de dependência ----------

test("relatório conta usos do acesso anterior e não contém CPF nem e-mail", async () => {
  await comprar(ANA, "PED-REL1");
  const raAna = await ra.buscarRaDaIdentidade(identidades(), hashDe(ANA));
  // Login pelo acesso anterior (e-mail + CPF)
  await liberarPedido(hashDe(ANA));
  await codigo(req("/api/portal/codigo", { metodo: "POST", corpo: { email: ANA.email, cpf: ANA.cpf }, origem: ORIGEM }));
  const c = ultimoCodigo();
  const r = await entrar(req("/api/portal/entrar", { metodo: "POST", corpo: { email: ANA.email, cpf: ANA.cpf, codigo: c }, origem: ORIGEM }));
  assert.equal(r.status, 200);
  const rel = await gerarRelatorio({ identidades: identidades(), portal: portal(), sistema: sistema(), catalogoIds: ["novo-marco"] });
  assert.equal(rel.acessoAnterior.usaramNos30Dias, 1);
  assert.equal(rel.identidades.comRa >= 1, true);
  assert.equal(raAna !== null, true);
  const texto = JSON.stringify(rel);
  for (const v of [ANA.cpf, ANA.email]) assert.equal(texto.includes(v), false);
});

test("relatório aponta compradores antigos sem RA", async () => {
  // Compra feita antes do RA: matrícula sem identidade associada
  await portal().setJSON(`matriculas/${hashDe(CAIO)}/novo-marco`, { situacao: "ativa", pedido: "OLD" });
  const rel = await gerarRelatorio({ identidades: identidades(), portal: portal(), sistema: sistema(), catalogoIds: [] });
  assert.equal(rel.compradoresDoPortal.semRa, 1);
  assert.equal(rel.condicoesParaRetirarAcessoAnterior.atendidas, false);
});

test("endpoint do relatório: secretaria é recusada; administrador recebe contagens sem dados pessoais", async () => {
  assert.equal((await relatorioEp(req("/api/admin/relatorio-identidade"), secretaria())).status, 403);
  const r = await relatorioEp(req("/api/admin/relatorio-identidade"), admin());
  assert.equal(r.status, 200);
  const texto = await r.text();
  assert.equal(texto.includes(ANA.cpf), false);
});

// ---------- alteração cadastral ----------

async function alterar(corpo, ctx = admin()) {
  return alterarEp(req("/api/admin/alterar-identidade", { metodo: "POST", corpo }), ctx);
}

test("alteração: dados inválidos e RA inexistente são recusados sem gravar nada", async () => {
  await comprar(ANA, "PED-A1");
  const raAna = await ra.buscarRaDaIdentidade(identidades(), hashDe(ANA));
  assert.equal((await alterar({ ra: "00009999", novoEmail: NOVO_EMAIL, novoCpf: CPF_NOVO, etapa: "planejar" })).status, 422);
  assert.equal((await alterar({ ra: raAna, novoEmail: "naoemail", novoCpf: CPF_NOVO, etapa: "planejar" })).status, 422);
  assert.equal((await alterar({ ra: raAna, novoEmail: ANA.email, novoCpf: ANA.cpf, etapa: "planejar" })).status, 422);
  assert.equal(mensagens.length, 0);
});

test("alteração nunca cria segunda identidade: novo e-mail e CPF de outro cadastro são recusados", async () => {
  await comprar(ANA, "PED-A2a");
  await comprar(BIA, "PED-A2b");
  const raAna = await ra.buscarRaDaIdentidade(identidades(), hashDe(ANA));
  // Dados idênticos aos de Bia: já existe identidade
  const r1 = await alterar({ ra: raAna, novoEmail: BIA.email, novoCpf: BIA.cpf, etapa: "planejar" });
  assert.equal((await r1.json()).motivo, "identidade-existente");
  // E-mail de Bia com outro CPF: e-mail em uso
  const r2 = await alterar({ ra: raAna, novoEmail: BIA.email, novoCpf: CAIO.cpf, etapa: "planejar" });
  assert.equal((await r2.json()).motivo, "email-em-uso");
  // CPF de Bia com outro e-mail: CPF em uso
  const r3 = await alterar({ ra: raAna, novoEmail: NOVO_EMAIL, novoCpf: BIA.cpf, etapa: "planejar" });
  assert.equal((await r3.json()).motivo, "cpf-em-uso");
  assert.equal(mensagens.length, 0, "nenhum código foi enviado");
});

test("alteração com matrícula no portal fica bloqueada (realocação no AVA pendente)", async () => {
  await comprar(ANA, "PED-A3");
  const raAna = await ra.buscarRaDaIdentidade(identidades(), hashDe(ANA));
  const r = await alterar({ ra: raAna, novoEmail: NOVO_EMAIL, novoCpf: CPF_NOVO, etapa: "planejar" });
  const corpo = await r.json();
  assert.equal(corpo.plano.podeAplicar, false);
  assert.ok(corpo.plano.bloqueios.includes("exige-realocacao-ava"));
  const aplicar = await alterar({ ra: raAna, novoEmail: NOVO_EMAIL, novoCpf: CPF_NOVO, etapa: "aplicar", codigoAtual: "000000", codigoNovo: "000000" });
  assert.equal(aplicar.status, 422);
  assert.equal(await ra.buscarRaDaIdentidade(identidades(), hashDe(ANA)), raAna, "nada mudou");
});

test("alteração de aluno de graduação: confirma nos dois e-mails, troca a identidade e mantém o RA", async () => {
  await curso("tstcmud", "Graduação");
  await aluno("tstamud", ANA, "tstcmud");
  await matricula("tstmmud", "tstamud", "tstcmud");
  const raAna = (await sistema().get("alunos/tstamud", { type: "json" })).ra;
  // Estado inicial: a identidade do RA existe (login cria o vínculo se necessário)
  await ra.vincularRaExistente(identidades(), { ra: raAna, hash: hashDe(ANA), email: ANA.email, cpf: ANA.cpf, origem: "gestao", alunoId: "tstamud" });
  const cookieAntigo = await entrarCom(ANA.email, hashDe(ANA));
  assert.ok(cookieAntigo);
  mensagens.length = 0;

  const plano = await alterar({ ra: raAna, novoEmail: NOVO_EMAIL, novoCpf: ANA.cpf, etapa: "planejar" });
  assert.equal(plano.status, 200);
  assert.equal(mensagens.length, 2, "código para o e-mail atual e para o novo");
  assert.equal(mensagens[0].para, ANA.email);
  assert.equal(mensagens[1].para, NOVO_EMAIL);
  const [codAtual, codNovo] = [mensagens[0], mensagens[1]].map((m) => m.texto.match(/é (\d{6})\./)[1]);

  // Código errado não altera nada
  const errado = await alterar({ ra: raAna, novoEmail: NOVO_EMAIL, novoCpf: ANA.cpf, etapa: "aplicar", codigoAtual: "000001", codigoNovo: codNovo });
  assert.equal(errado.status, 401);
  assert.equal(await ra.buscarRaDaIdentidade(identidades(), hashDe(ANA)), raAna);

  const ok = await alterar({ ra: raAna, novoEmail: NOVO_EMAIL, novoCpf: ANA.cpf, etapa: "aplicar", codigoAtual: codAtual, codigoNovo: codNovo });
  assert.equal(ok.status, 200);

  const novoHash = chaveAluno(NOVO_EMAIL, ANA.cpf);
  // RA mantido e apontando para a identidade nova; identidade antiga removida
  assert.equal((await identidades().get(`ra/${raAna}`, { type: "json" })).hash, novoHash);
  assert.equal(await identidades().get(`id/${hashDe(ANA)}`, { type: "json" }), null);
  assert.equal(await ra.buscarRaDaIdentidade(identidades(), novoHash), raAna);
  // Login pelo e-mail antigo deixou de funcionar; pelo novo e pelo RA funciona
  assert.equal(await pedirCodigo(ANA.email, hashDe(ANA)), null);
  assert.ok(await entrarCom(NOVO_EMAIL, novoHash));
  assert.ok(await entrarCom(raAna, novoHash));
  // Sessão antiga deixa de valer
  assert.equal((await sessao(req("/api/portal/sessao", { cookie: cookieAntigo }))).status, 401);
  // Cadastro da Gestão atualizado e índice acompanhando
  assert.equal((await sistema().get("alunos/tstamud", { type: "json" })).email, NOVO_EMAIL);
  assert.equal(await vinc.temVinculoGraduacao(sistema(), novoHash), true);
  assert.equal(await vinc.temVinculoGraduacao(sistema(), hashDe(ANA)), false);
  // Auditoria sem dados pessoais
  const logs = (await sistema().list({ prefix: "log/" })).blobs.map((b) => b.key).filter((k) => k.includes("alterar-identidade"));
  assert.equal(logs.length, 1);
  const texto = JSON.stringify(await sistema().get(logs[0], { type: "json" }));
  assert.equal(texto.includes(ANA.cpf) || texto.includes(NOVO_EMAIL), false);
});

test("alteração: aluno sem permissão é recusado", async () => {
  await comprar(ANA, "PED-A4");
  const raAna = await ra.buscarRaDaIdentidade(identidades(), hashDe(ANA));
  assert.equal((await alterar({ ra: raAna, novoEmail: NOVO_EMAIL, novoCpf: CPF_NOVO, etapa: "planejar" }, secretaria())).status, 403);
});

// ---------- migração: RA nas matrículas (simulação e aplicação) ----------

test("migração: preenchimento do RA nas matrículas simula sem gravar e aplica quando autorizado", async () => {
  const { preencherRaNasMatriculas } = await import("../../netlify/lib/migracao-ra.mjs");
  // Dados anteriores ao RA: aluno com RA, matrícula sem RA (Gestão) e compra sem RA (portal)
  const idRa = "00000077";
  await ra.vincularRaExistente(identidades(), { ra: idRa, hash: hashDe(BIA), email: BIA.email, cpf: BIA.cpf, origem: "gestao" });
  await sistema().setJSON("alunos/tstalegado", { nome: BIA.nome, matricula: "L1", cursoId: "tstcgradlg", periodo: 1, status: "Ativo", email: BIA.email, cpf: BIA.cpf, ra: idRa });
  await sistema().setJSON("matriculas/tstmlegado", { alunoId: "tstalegado", disciplinaId: "d", periodoLetivo: "2026.1", situacao: "Cursando" });
  await portal().setJSON(`matriculas/${hashDe(BIA)}/novo-marco`, { situacao: "ativa", pedido: "OLD" });

  const simulacao = await preencherRaNasMatriculas({ identidades: identidades(), sistema: sistema(), portal: portal(), aplicar: false });
  assert.equal(simulacao.gestao.semRa, 1);
  assert.equal(simulacao.portal.semRa, 1);
  assert.equal((await sistema().get("matriculas/tstmlegado", { type: "json" })).ra, undefined, "simulação não gravou");

  const aplicado = await preencherRaNasMatriculas({ identidades: identidades(), sistema: sistema(), portal: portal(), aplicar: true });
  assert.equal(aplicado.gestao.preenchidas, 1);
  assert.equal(aplicado.portal.preenchidas, 1);
  assert.equal((await sistema().get("matriculas/tstmlegado", { type: "json" })).ra, idRa);
  assert.equal((await portal().get(`matriculas/${hashDe(BIA)}/novo-marco`, { type: "json" })).ra, idRa);
});
