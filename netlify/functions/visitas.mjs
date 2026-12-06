import { loja } from "../lib/lojas.mjs";
import { limitar } from "../lib/seguranca.mjs";

export default async (req, context) => {
  const store = loja("contador", context, {});
  const url = new URL(req.url);
  let n = Number(await store.get("visitas")) || 0;
  if (url.searchParams.get("inc") === "1" && req.method === "POST" && (await limitar(req, "visita", 60, 3600, context))) {
    n += 1;
    await store.set("visitas", String(n));
  }
  return new Response(JSON.stringify({ visitas: n }), {
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
};

export const config = { path: "/api/visitas" };
