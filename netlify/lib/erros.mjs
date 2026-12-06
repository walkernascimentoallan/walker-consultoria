// Erros inesperados: resposta genérica e log só com um nome de erro de lista fixa.
// Nunca registra mensagem, payload, chave de armazenamento ou dados pessoais.
// Os cabeçalhos (inclusive CORS) vêm da função que chama; aqui nada é liberado por padrão.

const NOMES_CONHECIDOS = new Set([
  "Error", "TypeError", "SyntaxError", "RangeError", "ReferenceError",
  "URIError", "EvalError", "AggregateError", "AbortError", "TimeoutError",
]);

// Nome seguro para log: só nomes da lista fixa; qualquer outro valor vira "erro".
export function nomeDoErro(e) {
  try {
    const nome = e && typeof e.name === "string" ? e.name : "";
    return NOMES_CONHECIDOS.has(nome) ? nome : "erro";
  } catch {
    return "erro";
  }
}

export function respostaFalhaInterna(cabecalhos = {}) {
  return new Response(JSON.stringify({ erro: "falha interna" }), {
    status: 500,
    headers: { "content-type": "application/json", "cache-control": "no-store", ...cabecalhos },
  });
}

export function protegerErros(nome, tratar, cabecalhos = {}) {
  return async (req, context) => {
    try {
      return await tratar(req, context);
    } catch (e) {
      console.log(`${nome}: falha inesperada (${nomeDoErro(e)})`);
      return respostaFalhaInterna(cabecalhos);
    }
  };
}
