// Área do Aluno como aplicativo: manifesto, ícones e service worker.
// O service worker roda aqui num ambiente simulado (self, caches, fetch) com o arquivo real.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const raiz = new URL("../static/aluno/", import.meta.url);
const manifesto = JSON.parse(readFileSync(new URL("manifest.webmanifest", raiz), "utf8"));
const pagina = readFileSync(new URL("index.html", raiz), "utf8");

function tamanhoPng(caminho) {
  const b = readFileSync(new URL(caminho.replace(/^\/aluno\//, ""), raiz));
  assert.equal(b.toString("ascii", 1, 4), "PNG", `${caminho} não é PNG`);
  return `${b.readUInt32BE(16)}x${b.readUInt32BE(20)}`;
}

test("manifesto: campos de instalação, escopo restrito à área do aluno e ícones com o tamanho declarado", () => {
  assert.equal(manifesto.start_url, "/aluno/");
  assert.equal(manifesto.scope, "/aluno/");
  assert.equal(manifesto.display, "standalone");
  assert.ok(manifesto.name && manifesto.short_name.length <= 12);
  for (const tam of ["192x192", "512x512"]) {
    assert.ok(manifesto.icons.some((i) => i.sizes === tam && i.purpose === "any"), `ícone ${tam}`);
    assert.ok(manifesto.icons.some((i) => i.sizes === tam && i.purpose === "maskable"), `ícone maskable ${tam}`);
  }
  for (const i of manifesto.icons) assert.equal(tamanhoPng(i.src), i.sizes);
});

test("página: manifesto ligado e service worker registrado no escopo /aluno/", () => {
  assert.match(pagina, /<link rel="manifest" href="\/aluno\/manifest.webmanifest">/);
  assert.match(pagina, /serviceWorker\.register\("\/aluno\/sw\.js", \{ scope: "\/aluno\/" \}\)/);
  assert.match(pagina, /name="theme-color"/);
});

function carregarSw({ online = true } = {}) {
  const ouvintes = {};
  const guardado = new Map();
  const pedidosRede = [];
  const cache = {
    addAll: async (lista) => lista.forEach((u) => guardado.set(u, `cache:${u}`)),
    put: async (chave, resp) => guardado.set(typeof chave === "string" ? chave : new URL(chave.url).pathname, resp.corpo),
  };
  const contexto = {
    URL,
    self: { location: { origin: "https://walkerconsultoria.com.br" }, addEventListener: (t, f) => (ouvintes[t] = f), skipWaiting: async () => {}, clients: { claim: async () => {} } },
    caches: {
      open: async () => cache,
      keys: async () => ["aluno-v0", "aluno-v1", "outro-site"],
      delete: async (k) => guardado.set(`apagado:${k}`, true),
      match: async (req) => {
        const k = typeof req === "string" ? req : new URL(req.url).pathname;
        return guardado.has(k) ? { corpo: guardado.get(k), doCache: true } : undefined;
      },
    },
    fetch: async (req) => {
      pedidosRede.push(req.url);
      if (!online) throw new Error("sem rede");
      return { ok: true, corpo: `rede:${new URL(req.url).pathname}`, clone() { return this; } };
    },
  };
  contexto.self.caches = contexto.caches;
  vm.createContext(contexto);
  vm.runInContext(readFileSync(new URL("sw.js", raiz), "utf8"), contexto);
  const disparar = async (tipo, evento) => { await ouvintes[tipo](evento); };
  const buscar = (url, method = "GET") => {
    let resposta = null;
    const evento = { request: { url: `https://walkerconsultoria.com.br${url}`, method }, respondWith: (p) => (resposta = p) };
    ouvintes.fetch(evento);
    return resposta;
  };
  return { disparar, buscar, guardado, pedidosRede };
}

test("service worker: instala só a estrutura da página e apaga versões antigas dele (não de outros caches)", async () => {
  const sw = carregarSw();
  await sw.disparar("install", { waitUntil: (p) => p });
  assert.deepEqual([...sw.guardado.keys()].sort(), ["/aluno/", "/aluno/icones/icone-192.png", "/aluno/icones/icone-512.png", "/aluno/manifest.webmanifest"]);
  await sw.disparar("activate", { waitUntil: (p) => p });
  assert.ok(sw.guardado.has("apagado:aluno-v0"));
  assert.equal(sw.guardado.has("apagado:outro-site"), false);
  assert.equal(sw.guardado.has("apagado:aluno-v1"), false);
});

test("service worker: nunca intercepta nem guarda /api/ (sessão, notas, provas, materiais) nem pedidos que não são GET", () => {
  const sw = carregarSw();
  for (const u of ["/api/portal/sessao", "/api/portal/academico", "/api/portal/provas", "/api/portal/material?curso=x&id=y"]) {
    assert.equal(sw.buscar(u), null, `${u} não deve passar pelo service worker`);
  }
  assert.equal(sw.buscar("/aluno/", "POST"), null);
  assert.equal(sw.buscar("/sistema/"), null, "fora do escopo da área do aluno");
  assert.equal(sw.pedidosRede.length, 0);
});

test("service worker: com rede busca a página nova; sem rede devolve a última guardada", async () => {
  const comRede = carregarSw();
  const r1 = await comRede.buscar("/aluno/");
  assert.equal(r1.corpo, "rede:/aluno/");
  const semRede = carregarSw({ online: false });
  await semRede.disparar("install", { waitUntil: (p) => p });
  const r2 = await semRede.buscar("/aluno/");
  assert.equal(r2.doCache, true);
  assert.equal(r2.corpo, "cache:/aluno/");
});
