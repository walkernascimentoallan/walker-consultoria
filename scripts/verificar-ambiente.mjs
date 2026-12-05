// Roda antes do build na Netlify. Falha se algum segredo obrigatório estiver ausente.
import { faltando } from "../netlify/lib/config.mjs";

const ausentes = faltando();
if (ausentes.length) {
  console.error("Build bloqueado. Variáveis ausentes na Netlify:");
  for (const nome of ausentes) console.error(`  - ${nome}`);
  process.exit(1);
}
console.log("Variáveis obrigatórias presentes (valores não exibidos).");
