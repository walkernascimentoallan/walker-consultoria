// Copia as regras do sga-ava (fonte única) para netlify/lib/sga-ava e atualiza ORIGEM.json.
// Uso: SGA_AVA_DIR=../sga-ava-api node scripts/sincronizar-sga-ava.mjs
// Não edite os arquivos copiados à mão: o teste de sincronia falha se divergirem do registro.
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync, copyFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const raiz = join(dirname(fileURLToPath(import.meta.url)), "..");
const destino = join(raiz, "netlify/lib/sga-ava");
const origemDir = process.env.SGA_AVA_DIR;
if (!origemDir || !existsSync(join(origemDir, "src"))) {
  console.error("Defina SGA_AVA_DIR com a pasta do repositório sga-ava (branch ava-fase1 ou sucessora).");
  process.exit(1);
}
const registro = JSON.parse(readFileSync(join(destino, "ORIGEM.json"), "utf8"));
for (const [nome, info] of Object.entries(registro.arquivos)) {
  copyFileSync(join(origemDir, info.origem), join(destino, nome));
  info.sha256 = createHash("sha256").update(readFileSync(join(destino, nome))).digest("hex");
}
try {
  registro.commit = execFileSync("git", ["-C", origemDir, "rev-parse", "--short", "HEAD"]).toString().trim();
  registro.branch = execFileSync("git", ["-C", origemDir, "rev-parse", "--abbrev-ref", "HEAD"]).toString().trim();
} catch { /* sem git: mantém o registro anterior */ }
writeFileSync(join(destino, "ORIGEM.json"), JSON.stringify(registro, null, 2) + "\n");
console.log("Sincronizado:", Object.keys(registro.arquivos).join(", "), "de", registro.branch, registro.commit);
