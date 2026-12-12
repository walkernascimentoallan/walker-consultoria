// Cópia diária da Gestão Acadêmica (pessoas, alunos, matrículas, cursos, config e log), cifrada com BACKUP_CHAVE.
// Contenção de 07/12/2026 (2fa6e0f) incorporada: sem BACKUP_ATIVO=sim a rotina não lê nem grava nada.
// Falha fechada: sem BACKUP_CHAVE nenhuma cópia é gravada.
// Cópias novas: cifrado/diario/<dia>, sem sobrescrever (um segundo backup no mesmo dia ganha sufixo).
// Retenção: só as cópias cifradas do prefixo, mantendo as 30 mais recentes.
// Cópias antigas sem cifra (raiz da loja) não são lidas nem apagadas.
import { getStore } from "@netlify/blobs";
import { backupAtivo, chaveDe, FORMATO, gravarCopia, PREFIXO_CIFRADO } from "../lib/backup-lib.mjs";

const MANTER = 30;

export default async () => {
  const inicio = Date.now();
  const dia = new Date().toISOString().slice(0, 10);
  if (!backupAtivo()) {
    console.log(JSON.stringify({ evento: "backup", status: "suspenso", motivo: "contenção: BACKUP_ATIVO diferente de sim", dia }));
    return new Response(JSON.stringify({ ok: false, erro: "suspenso" }), { status: 410, headers: { "content-type": "application/json" } });
  }
  const chave = chaveDe(process.env.BACKUP_CHAVE);
  if (!chave) {
    console.error(JSON.stringify({ evento: "backup", status: "erro", motivo: "BACKUP_CHAVE ausente", dia }));
    return;
  }
  const origem = getStore({ name: "sistema", consistency: "strong" });
  const destino = getStore({ name: "backups", consistency: "strong" });
  try {
    let registro = PREFIXO_CIFRADO + dia;
    if (await destino.get(registro)) registro = `${PREFIXO_CIFRADO}${dia}-${new Date().toISOString().slice(11, 19).replace(/:/g, "")}`;
    const resumo = await gravarCopia(origem, destino, chave, registro);
    const { blobs } = await destino.list({ prefix: PREFIXO_CIFRADO });
    const chaves = blobs.map((b) => b.key).sort();
    let removidas = 0;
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
