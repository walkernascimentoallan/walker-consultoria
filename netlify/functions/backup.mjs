// Contenção (2026-12-07): rotina de cópia suspensa. Não lê nem grava nada.
// Sem config.schedule: não roda mais todo dia. A versão anterior gravava cópias sem criptografia.
export default async () => new Response("Desativado", { status: 410 });
