// Cópia diária da Gestão Acadêmica (alunos, matrículas, cursos, config e log), cifrada com BACKUP_CHAVE.
// Falha fechada: sem BACKUP_CHAVE nenhuma cópia é gravada.
// Retenção: mantém as últimas 30 cópias cifradas. Cópias antigas sem cifra (formato anterior)
// NÃO são apagadas automaticamente: ficam para verificação manual.
import { getStore } from "@netlify/blobs";
import { chaveDe, FORMATO, gravarCopia } from "../lib/backup-lib.mjs";

const MANTER = 30;

export default async () => {
  const inicio = Date.now();
  const dia = new Date().toISOString().slice(0, 10);
  const chave = chaveDe(process.env.BACKUP_CHAVE);
  if (!chave) {
    console.error(JSON.stringify({ evento: "backup", status: "erro", motivo: "BACKUP_CHAVE ausente", dia }));
    return;
  }
  const origem = getStore({ name: "sistema", consistency: "strong" });
  const destino = getStore({ name: "backups", consistency: "strong" });
  try {
    const resumo = await gravarCopia(origem, destino, chave, dia);
    const { blobs } = await destino.list();
    const chaves = blobs.map((b) => b.key).sort();
    let removidas = 0;
    // Só remove cópias cifradas além das 30 últimas
    for (const antiga of chaves.slice(0, Math.max(0, chaves.length - MANTER))) {
      const pacote = await destino.get(antiga, { type: "json" });
      if (pacote && pacote.formato === FORMATO) {
        await destino.delete(antiga);
        removidas += 1;
      }
    }
    console.log(JSON.stringify({ evento: "backup", status: "ok", dia, removidas_antigas: removidas,
      duracao_ms: Date.now() - inicio, ...resumo, chave: undefined }));
  } catch (e) {
    console.error(JSON.stringify({ evento: "backup", status: "erro", dia, erro: (e && e.name) || "Erro", duracao_ms: Date.now() - inicio }));
  }
};

export const config = { schedule: "@daily" };
