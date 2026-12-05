// Utilidades de segurança compartilhadas pelas funções do site.
import { getStore } from "@netlify/blobs";
import { timingSafeEqual } from "node:crypto";

export const HOSTS_DO_SITE = [
  "walkerconsultoria.com.br",
  "www.walkerconsultoria.com.br",
  "aluno.walkerconsultoria.com.br", // Portal do Aluno (após o DNS)
];

// Cabeçalhos de CORS restritos ao próprio site (nada de "*")
export const CORS_SITE = {
  "access-control-allow-origin": "https://walkerconsultoria.com.br",
  "access-control-allow-headers": "authorization, content-type",
  "access-control-allow-methods": "GET, POST, OPTIONS",
  vary: "origin",
};

// Comparação em tempo constante (evita vazar o token por diferença de tempo)
export function igual(a, b) {
  const x = Buffer.from(String(a || ""));
  const y = Buffer.from(String(b || ""));
  if (!x.length || x.length !== y.length) return false;
  return timingSafeEqual(x, y);
}

export function ipDe(req) {
  return (
    req.headers.get("x-nf-client-connection-ip") ||
    (req.headers.get("x-forwarded-for") || "").split(",")[0].trim() ||
    "desconhecido"
  );
}

// Limite de requisições por IP em uma janela de tempo.
// Aproximado (sem transação): serve para frear abuso, não para contar com exatidão.
export async function limitar(req, nome, max, janelaSeg) {
  const bucket = Math.floor(Date.now() / (janelaSeg * 1000));
  const s = getStore({ name: "limites", consistency: "strong" });
  const chave = `${nome}/${ipDe(req)}/${bucket}`;
  const atual = (await s.get(chave, { type: "json" })) || { n: 0 };
  if (atual.n >= max) return false;
  await s.setJSON(chave, { n: atual.n + 1 });
  return true;
}

// Aceita requisições sem cabeçalho Origin e as que vêm do próprio site (ou de prévias do Netlify).
// Bloqueia páginas de outros sites chamando a função pelo navegador do visitante.
export function origemValida(req) {
  const origem = req.headers.get("origin");
  if (!origem) return true;
  try {
    const host = new URL(origem).hostname;
    return HOSTS_DO_SITE.includes(host) || /^deploy-preview-\d+--walkerconsultoria\.netlify\.app$/.test(host);
  } catch {
    return false;
  }
}

// Texto limpo: remove caracteres de controle, apara espaços e limita o tamanho
export function texto(valor, max) {
  return String(valor ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, max);
}

export const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,24}$/;
