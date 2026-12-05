// Redireciona "@netlify/blobs" para o substituto de testes.
export async function resolve(especificador, contexto, proximo) {
  if (especificador === "@netlify/blobs") {
    return { url: new URL("./fake-blobs.mjs", import.meta.url).href, shortCircuit: true };
  }
  return proximo(especificador, contexto);
}
