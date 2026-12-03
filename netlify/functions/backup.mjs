// Cópia diária automática dos dados do Gestão Acadêmica. Guarda os últimos 30 dias.
import { getStore } from "@netlify/blobs";

export default async () => {
  const origem = getStore({ name: "sistema", consistency: "strong" });
  const estado = { cursos: [], alunos: [], matriculas: [], config: null };
  for (const col of ["cursos", "alunos", "matriculas", "materiais", "turmas"]) {
    const { blobs } = await origem.list({ prefix: col + "/" });
    estado[col] = await Promise.all(blobs.map(async (b) => ({ id: b.key.slice(col.length + 1), ...(await origem.get(b.key, { type: "json" })) })));
  }
  estado.config = (await origem.get("config/geral", { type: "json" })) || { maxProgressao: 3 };

  const destino = getStore({ name: "backups", consistency: "strong" });
  const dia = new Date().toISOString().slice(0, 10);
  await destino.setJSON(dia, { gerado_em: new Date().toISOString(), ...estado });

  const { blobs } = await destino.list();
  const chaves = blobs.map((b) => b.key).sort();
  for (const antiga of chaves.slice(0, Math.max(0, chaves.length - 30))) await destino.delete(antiga);
  console.log("backup gerado", dia, "registros:", estado.cursos.length + estado.alunos.length + estado.matriculas.length);
};

export const config = { schedule: "@daily" };
