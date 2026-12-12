// Gestão: registro dos códigos de histórico e diploma em /api/verificar, e regra do diploma.
// Falha corrigida em 12/12/2026: a tela chamava /api/verificar sem o token da conta individual,
// e a rota (que exige conta da equipe) recusava, impedindo a emissão do histórico e do diploma.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { AMBIENTE } from "./ambiente.mjs";
import { limparLojas } from "./fake-blobs.mjs";

const { default: verificar } = await import("../../netlify/functions/verificar.mjs");
const pagina = readFileSync(new URL("../../static/sistema/index.html", import.meta.url), "utf8");
const ORIGEM = "https://walkerconsultoria.com.br";

beforeEach(() => { limparLojas(); Object.assign(process.env, AMBIENTE); });

const registrar = (ctx, corpo = { codigo: "ABCD1234EFGH", nome: "Aluno", matricula: "M1", curso: "Curso" }) =>
  verificar(new Request(`${ORIGEM}/api/verificar`, { method: "POST", headers: { "content-type": "application/json", origin: ORIGEM, "x-nf-client-connection-ip": "10.7.0.1" }, body: JSON.stringify(corpo) }), ctx);
const equipe = (roles) => ({ clientContext: { user: { email: "sec@walkerconsultoria.test", app_metadata: { roles } } } });

test("verificar: registrar código exige conta individual da equipe", async () => {
  assert.equal((await registrar({})).status, 401, "sem conta (era o que a tela enviava)");
  assert.equal((await registrar(equipe(["secretaria"]))).status, 200);
  const consulta = await verificar(new Request(`${ORIGEM}/api/verificar?codigo=ABCD1234EFGH`, { headers: { "x-nf-client-connection-ip": "10.7.0.2" } }));
  assert.equal((await consulta.json()).valido, true);
});

test("tela da Gestão: histórico e diploma registram o código com o token da conta (pedir), sem fetch direto", () => {
  assert.equal(/fetch\(\s*['"]\/api\/verificar['"]/.test(pagina), false, "nenhum fetch direto sem token");
  const usos = pagina.match(/pedir\('POST', '\/api\/verificar'/g) || [];
  assert.equal(usos.length, 2, "histórico e diploma");
  assert.match(pagina, /authorization: 'Bearer ' \+ token/, "pedir envia o token");
});

test("tela da Gestão: curso livre não emite diploma", () => {
  assert.match(pagina, /curso\.nivel === 'Curso livre'\) return `/, "tela mostra o bloqueio");
  assert.match(pagina, /if \(curso && curso\.nivel === 'Curso livre'\) \{ showMsg\('Curso livre emite certificado, não diploma\.'\); return; \}/, "emissão recusada antes de abrir a janela");
});

test("tela da Gestão: link para o painel do Portal do Aluno", () => {
  assert.match(pagina, /href="\/gestao-portal\/"/);
});

test("tela da Gestão: no celular as tabelas rolam dentro da área (sem estourar a largura da página)", () => {
  assert.match(pagina, /@media \(max-width:600px\)\{\s*#main table\{display:block;max-width:100%;overflow-x:auto/);
});
