// Testes da emissão de certificado: gabarito fora do navegador, limite de tentativas,
// resposta que não revela compra, limite por IP e emissão legítima dos três cursos.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { criarTratador } from "../netlify/functions/certificado.mjs";
import { chaveAluno } from "../netlify/lib/cert-lib.mjs";

const CERT = JSON.parse(readFileSync(fileURLToPath(new URL("../content/certificacao.json", import.meta.url)), "utf8"));
const CURSOS = CERT.cursos.filter((c) => c.ativo);

// Armazenamento em memória que imita a API @netlify/blobs 8.x:
// setJSON não aceita opções condicionais (são ignoradas) e não retorna { modified }.
// get(key, {type:"json"}) devolve o objeto; list({prefix}) devolve { blobs: [{ key }] }.
class MemoriaBlobs {
  constructor() { this.m = new Map(); }
  async get(k) { const e = this.m.get(k); return e ? structuredClone(e) : null; }
  async setJSON(k, data) { this.m.set(k, structuredClone(data)); }
  async list({ prefix = "" } = {}) {
    return { blobs: [...this.m.keys()].filter((k) => k.startsWith(prefix)).sort().map((key) => ({ key })) };
  }
  chaves() { return [...this.m.keys()]; }
}

// CPF com dígitos verificadores válidos
function cpfValido(base) {
  const d = base.split("").map(Number);
  const dv = (n) => { let s = 0; for (let i = 0; i < n; i++) s += d[i] * (n + 1 - i); const r = (s * 10) % 11; return r === 10 ? 0 : r; };
  d.push(dv(9)); d.push(dv(10));
  return d.join("");
}

// Gabarito de teste (não é o real): posição i tem a resposta i % opções
function gabaritoTeste() {
  const g = {};
  for (const c of CURSOS) g[c.id] = c.perguntas.map((q, i) => i % q.opcoes.length);
  return JSON.stringify(g);
}
const ENV_OK = { CERT_GABARITO: gabaritoTeste() };

const pedido = (corpo) => ({
  url: "https://walkerconsultoria.com.br/api/certificado",
  method: "POST",
  headers: new Headers({ "content-type": "application/json" }),
  json: async () => corpo,
});
const req = (corpo) => new Request("https://walkerconsultoria.com.br/api/certificado", {
  method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(corpo),
});

let contadorIp = 0;
const novoIp = () => `10.0.0.${++contadorIp}`;

function cenario(env = ENV_OK, agora = () => Date.parse("2026-12-05T15:00:00Z")) {
  const s = new MemoriaBlobs();
  const tratar = criarTratador({ s, env, agora });
  return { s, tratar };
}

async function comprar(s, email, cpf, curso, situacao = "ativo") {
  await s.setJSON(`alunos/${chaveAluno(email, cpf)}/${curso}`, { situacao, pedido: "TESTE" });
}

function corpoEmissao(curso, email, cpf, respostas) {
  return { curso: curso.id, email, cpf, nome: "Aluno Teste da Silva", respostas };
}

async function enviar(tratar, corpo, ip = novoIp()) {
  const r = await tratar(req(corpo), { ip });
  return { status: r.status, body: await r.json() };
}

const acertar = (curso) => curso.perguntas.map((q, i) => i % q.opcoes.length);
const errar = (curso) => curso.perguntas.map((q, i) => (i % q.opcoes.length + 1) % q.opcoes.length);

// ---------- 1. Gabarito fora do navegador e do repositório ----------

test("o JSON versionado não tem nenhum campo de resposta correta", () => {
  const fontes = readFileSync(fileURLToPath(new URL("../content/certificacao.json", import.meta.url)), "utf8");
  assert.equal(/"resposta"/.test(fontes), false);
});

test("o JSON público do build (perguntas e opções) não traz resposta", () => {
  for (const c of CURSOS) {
    const publico = { perguntas: c.perguntas.map((q) => ({ pergunta: q.pergunta, opcoes: q.opcoes })) };
    assert.equal(JSON.stringify(publico).includes('"resposta"'), false);
  }
});

test("resposta da emissão e da consulta não expõe o gabarito", async () => {
  const { s, tratar } = cenario();
  const email = "vazamento@teste.com", cpf = cpfValido("12345678909".slice(0, 9));
  const curso = CURSOS[0];
  await comprar(s, email, cpf, curso.id);
  const r = await enviar(tratar, corpoEmissao(curso, email, cpf, acertar(curso)));
  assert.equal(r.body.ok, true);
  const texto = JSON.stringify(r.body);
  assert.equal(texto.includes("resposta"), false);
  // nenhuma letra/índice do gabarito aparece como campo de resposta
  assert.equal(Object.keys(r.body.certificado).some((k) => /resp|gabar|correta/i.test(k)), false);
  const consulta = await tratar(new Request(`https://x/api/certificado?n=${r.body.certificado.numero}&c=${r.body.certificado.codigo}`), {});
  assert.equal(JSON.stringify(await consulta.json()).includes("resposta"), false);
});

test("sem variável CERT_GABARITO a emissão fica fechada e não gasta tentativa", async () => {
  const { s, tratar } = cenario({});
  const email = "semgab@teste.com", cpf = cpfValido("111222333");
  const curso = CURSOS[0];
  await comprar(s, email, cpf, curso.id);
  const r = await enviar(tratar, corpoEmissao(curso, email, cpf, acertar(curso)));
  assert.equal(r.status, 503);
  assert.equal(s.chaves().some((k) => k.startsWith("tentativas/")), false);
});

// ---------- 2. Limite de tentativas no servidor ----------

test("limite de tentativas: 5 por compra, a sexta é recusada", async () => {
  const { s, tratar } = cenario();
  const email = "limite@teste.com", cpf = cpfValido("222333444");
  const curso = CURSOS[0];
  await comprar(s, email, cpf, curso.id);
  const restantes = [];
  for (let i = 0; i < 5; i++) {
    const r = await enviar(tratar, corpoEmissao(curso, email, cpf, errar(curso)));
    assert.equal(r.status, 200);
    assert.equal(r.body.reprovado, true);
    restantes.push(r.body.restantes);
  }
  assert.deepEqual(restantes, [4, 3, 2, 1, 0]);
  const sexta = await enviar(tratar, corpoEmissao(curso, email, cpf, acertar(curso)));
  assert.equal(sexta.status, 403);
  assert.match(sexta.body.erro, /tentativas/);
});

test("o limite vale mesmo quando a prova certa vem na última tentativa", async () => {
  const { s, tratar } = cenario();
  const email = "ultima@teste.com", cpf = cpfValido("333444555");
  const curso = CURSOS[0];
  await comprar(s, email, cpf, curso.id);
  for (let i = 0; i < 4; i++) await enviar(tratar, corpoEmissao(curso, email, cpf, errar(curso)));
  const quinta = await enviar(tratar, corpoEmissao(curso, email, cpf, acertar(curso)));
  assert.equal(quinta.body.ok, true);
});

// ---------- 3. Sem revelar se existe compra ----------

test("sem compra e compra estornada recebem a mesma resposta", async () => {
  const { s, tratar } = cenario();
  const curso = CURSOS[0];
  const cpfA = cpfValido("444555666"), cpfB = cpfValido("555666777");
  await comprar(s, "estornado@teste.com", cpfB, curso.id, "estornado");
  const semCompra = await enviar(tratar, corpoEmissao(curso, "nunca@teste.com", cpfA, acertar(curso)));
  const estornada = await enviar(tratar, corpoEmissao(curso, "estornado@teste.com", cpfB, acertar(curso)));
  assert.equal(semCompra.status, 403);
  assert.equal(estornada.status, 403);
  assert.deepEqual(semCompra.body, estornada.body);
});

test("a resposta de quem não comprou não contém pistas da compra", async () => {
  const { tratar } = cenario();
  const curso = CURSOS[0];
  const r = await enviar(tratar, corpoEmissao(curso, "ninguem@teste.com", cpfValido("666777888"), acertar(curso)));
  const texto = JSON.stringify(r.body).toLowerCase();
  assert.equal(texto.includes("não encontramos"), false);
  assert.equal(texto.includes("estorn"), false);
});

test("respostas erradas não mostram quantos acertos a pessoa teve", async () => {
  const { s, tratar } = cenario();
  const email = "semcontagem@teste.com", cpf = cpfValido("777888999");
  const curso = CURSOS[0];
  await comprar(s, email, cpf, curso.id);
  const r = await enviar(tratar, corpoEmissao(curso, email, cpf, errar(curso)));
  assert.equal("acertos" in r.body, false);
  assert.equal(/acertou \d/.test(r.body.erro || ""), false);
});

// ---------- 4. Limite por IP ----------

test("limite por IP: depois de 30 pedidos na hora, o 31º é recusado sem gastar tentativa", async () => {
  const { s, tratar } = cenario();
  const ip = "192.0.2.9";
  const invalido = { curso: "nao-existe", email: "a@b.c", cpf: "", nome: "A B" };
  for (let i = 0; i < 30; i++) {
    const r = await tratar(req(invalido), { ip });
    assert.equal(r.status, 400);
  }
  const trinta_e_um = await tratar(req(invalido), { ip });
  assert.equal(trinta_e_um.status, 429);
  assert.equal(s.chaves().some((k) => k.startsWith("tentativas/")), false);
});

// ---------- 5. Emissão legítima dos três cursos ----------

for (const curso of CURSOS) {
  test(`emissão legítima: ${curso.titulo}`, async () => {
    const { s, tratar } = cenario();
    const email = `${curso.id}@teste.com`, cpf = cpfValido(`${curso.id.length}12345`.padEnd(9, "7").slice(0, 9));
    await comprar(s, email, cpf, curso.id);
    const r = await enviar(tratar, corpoEmissao(curso, email, cpf, acertar(curso)));
    assert.equal(r.status, 200);
    assert.equal(r.body.ok, true);
    assert.match(r.body.certificado.numero, new RegExp(`^${CERT.prefixo}-2026-\\d{4}$`));
    assert.equal(r.body.certificado.curso, curso.titulo);
    assert.equal(r.body.certificado.situacao, "valido");
    // segunda chamada devolve o mesmo certificado, sem nova emissão
    const de_novo = await enviar(tratar, corpoEmissao(curso, email, cpf, errar(curso)));
    assert.equal(de_novo.body.jaEmitido, true);
    assert.equal(de_novo.body.certificado.numero, r.body.certificado.numero);
  });
}

test("nota abaixo do mínimo não emite certificado", async () => {
  const { s, tratar } = cenario();
  const email = "reprovado@teste.com", cpf = cpfValido("888999000");
  const curso = CURSOS[0];
  await comprar(s, email, cpf, curso.id);
  const acertos = Math.max(0, CERT.nota_minima - 1);
  const respostas = errar(curso).map((x, i) => (i < acertos ? acertar(curso)[i] : x));
  const r = await enviar(tratar, corpoEmissao(curso, email, cpf, respostas));
  assert.equal(r.body.ok, false);
  assert.equal(r.body.reprovado, true);
  assert.equal(s.chaves().some((k) => k.startsWith("cert/")), false);
});

test("a certidão emitida guarda a contagem de acertos internamente", async () => {
  const { s, tratar } = cenario();
  const email = "interno@teste.com", cpf = cpfValido("999000111");
  const curso = CURSOS[0];
  await comprar(s, email, cpf, curso.id);
  const r = await enviar(tratar, corpoEmissao(curso, email, cpf, acertar(curso)));
  const gravado = await s.get(`cert/${r.body.certificado.numero}`, { type: "json" });
  assert.equal(gravado.acertos, curso.perguntas.length);
});

test("concorrência: 12 tentativas em paralelo, no máximo 5 são avaliadas (falha fechada)", async () => {
  const { s, tratar } = cenario();
  const email = "paralelo@teste.com", cpf = cpfValido("123123123");
  const curso = CURSOS[0];
  await comprar(s, email, cpf, curso.id);
  const resultados = await Promise.all(
    Array.from({ length: 12 }, () => enviar(tratar, corpoEmissao(curso, email, cpf, errar(curso))))
  );
  const avaliadas = resultados.filter((r) => r.body.reprovado === true).length;
  const barradas = resultados.filter((r) => r.status === 403).length;
  assert.ok(avaliadas <= 5, `avaliadas=${avaliadas}`);
  assert.equal(avaliadas + barradas, 12);
});
