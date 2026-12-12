// Service worker da Área do Aluno (escopo /aluno/).
// Guarda em cache só a estrutura da página (HTML, manifesto e ícones) para abrir sem conexão.
// Nunca guarda respostas de /api/: notas, sessão, materiais e provas vêm sempre do servidor.
// Página: rede primeiro; sem rede, a última versão guardada.
const VERSAO = "aluno-v1";
const ESTRUTURA = [
  "/aluno/",
  "/aluno/manifest.webmanifest",
  "/aluno/icones/icone-192.png",
  "/aluno/icones/icone-512.png",
];

self.addEventListener("install", (evento) => {
  evento.waitUntil(caches.open(VERSAO).then((c) => c.addAll(ESTRUTURA)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (evento) => {
  evento.waitUntil(
    caches.keys()
      .then((chaves) => Promise.all(chaves.filter((k) => k.startsWith("aluno-") && k !== VERSAO).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

function deveTratar(pedido) {
  if (pedido.method !== "GET") return false;
  const url = new URL(pedido.url);
  if (url.origin !== self.location.origin) return false;
  if (url.pathname.startsWith("/api/")) return false;
  return url.pathname === "/aluno/" || url.pathname === "/aluno/index.html" || ESTRUTURA.includes(url.pathname);
}

self.addEventListener("fetch", (evento) => {
  const pedido = evento.request;
  if (!deveTratar(pedido)) return;
  evento.respondWith(
    fetch(pedido)
      .then((resposta) => {
        if (resposta.ok) {
          const copia = resposta.clone();
          caches.open(VERSAO).then((c) => c.put(new URL(pedido.url).pathname === "/aluno/index.html" ? "/aluno/" : pedido, copia));
        }
        return resposta;
      })
      .catch(() => caches.match(new URL(pedido.url).pathname === "/aluno/index.html" ? "/aluno/" : pedido))
  );
});
