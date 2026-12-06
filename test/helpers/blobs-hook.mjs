// Hook de resolução (somente testes): troca @netlify/blobs por um stub que registra chamadas.
export async function resolve(specifier, context, nextResolve) {
  if (specifier === "@netlify/blobs") {
    return { url: new URL("./blobs-stub.mjs", import.meta.url).href, shortCircuit: true, format: "module" };
  }
  return nextResolve(specifier, context);
}
