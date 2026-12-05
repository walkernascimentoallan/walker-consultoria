// PUT/POST ?curso=&arquivo= com o PDF no corpo. Só o responsável pode enviar,
// com Authorization: Bearer <PORTAL_ADMIN_SEGREDO>. O nome do arquivo tem que
// estar no catálogo do curso; o conteúdo tem que ser um PDF.
import { armazenamentoMateriais, validarUpload } from "../lib/portal-lib.mjs";
import { igual } from "../lib/seguranca.mjs";
import { json } from "../lib/portal-http.mjs";
import { createHash } from "node:crypto";
import CATALOGO from "../portal/catalogo.json" with { type: "json" };

export default async (req) => {
  if (req.method !== "PUT" && req.method !== "POST") return json({ ok: false }, 405);

  const esperado = process.env.PORTAL_ADMIN_SEGREDO || "";
  const recebido = (req.headers.get("authorization") || "").replace(/^Bearer /, "");
  if (!esperado || !igual(recebido, esperado)) return json({ ok: false, erro: "não autorizado" }, 401);

  const url = new URL(req.url);
  const cursoId = url.searchParams.get("curso") || "";
  const arquivo = url.searchParams.get("arquivo") || "";
  const bytes = await req.arrayBuffer();

  const erros = validarUpload({ catalogo: CATALOGO, cursoId, arquivo, bytes });
  if (erros.length) return json({ ok: false, erros }, 422);

  await armazenamentoMateriais().set(`${cursoId}/${arquivo}`, bytes);
  const sha256 = createHash("sha256").update(Buffer.from(bytes)).digest("hex");
  return json({ ok: true, curso: cursoId, arquivo, bytes: bytes.byteLength, sha256 });
};

export const config = { path: "/api/portal/admin/material" };
