// POST /api/admin/migrar-ra  {aplicar: false}  (padrão: só simula)
// Só administrador ou proprietário. Não corrige conflitos: eles aparecem no relatório.
import { getStore } from "@netlify/blobs";
import { identificar, pode } from "../lib/equipe.mjs";
import { lojaIdentidades } from "../lib/ra.mjs";
import { migrarRas, preencherPessoas, preencherRaNasMatriculas } from "../lib/migracao-ra.mjs";
import { reconstruirIndice, marcarIndicePronto } from "../lib/vinculo-academico.mjs";
import { armazenamento } from "../lib/portal-lib.mjs";

const json = (status, corpo) =>
  new Response(JSON.stringify(corpo), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });

export default async (req, context) => {
  if (req.method !== "POST") return json(405, { ok: false });
  const identidade = identificar(context);
  if (!identidade) return json(401, { ok: false, erro: "não autorizado" });
  if (!pode(identidade, "configurar")) return json(403, { ok: false, erro: "sem permissão" });

  let corpo;
  try { corpo = await req.json(); } catch { corpo = {}; }
  const aplicar = corpo.aplicar === true;

  const sistema = getStore({ name: "sistema", consistency: "strong" });
  const { blobs } = await sistema.list({ prefix: "alunos/" });
  const alunos = await Promise.all(
    blobs.map(async (b) => ({ ...(await sistema.get(b.key, { type: "json" })), id: b.key.slice("alunos/".length) })),
  );

  const { relatorio, gravar } = await migrarRas({ identidades: lojaIdentidades(), alunos, aplicar });

  let matriculasAplicadas = null;
  if (aplicar) {
    for (const { alunoId, ra } of gravar) {
      const atual = alunos.find((a) => a.id === alunoId);
      const { id: _id, ...registro } = atual;
      await sistema.setJSON(`alunos/${alunoId}`, { ...registro, ra });
    }
    // Pessoa (um RA) para matrículas antigas; depois, o RA nas matrículas
    await preencherPessoas({ sistema, aplicar: true });
    // Matrículas recebem o RA depois que os alunos já têm o seu
    matriculasAplicadas = await preencherRaNasMatriculas({ identidades: lojaIdentidades(), sistema, portal: armazenamento(), aplicar: true });
    // Índice de acesso à graduação, reconstruído a partir dos cadastros. Só então ele passa a ser usado.
    const indice = await reconstruirIndice(sistema);
    await marcarIndicePronto(sistema);
    const agora = new Date().toISOString();
    await sistema.setJSON(`log/${agora}-migrar-ra`, {
      quem: identidade.quem,
      perfis: identidade.perfis.join(","),
      op: "migrar-ra",
      total: relatorio.total,
      emitidos: relatorio.emitidos,
      vinculados: relatorio.vinculados,
      conflitos: relatorio.conflitos.length,
      matriculasGestaoPreenchidas: matriculasAplicadas.gestao.preenchidas,
      matriculasPortalPreenchidas: matriculasAplicadas.portal.preenchidas,
      indiceAlunos: indice.alunos,
      em: agora,
    });
  }

  // Na simulação, a contagem de matrículas sem RA vem do mesmo cálculo, sem gravar
  const matriculas = aplicar ? matriculasAplicadas : await preencherRaNasMatriculas({
    identidades: lojaIdentidades(), sistema, portal: armazenamento(), aplicar: false,
  });
  const pessoas = await preencherPessoas({ sistema, aplicar: false });
  return json(200, { ok: true, aplicado: aplicar, relatorio, matriculas, pessoas });
};

export const config = { path: "/api/admin/migrar-ra" };
