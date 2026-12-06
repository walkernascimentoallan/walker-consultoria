// Stub de @netlify/blobs (somente testes): nunca toca rede nem armazenamento real.
// "chamadas" registra cada operação com o valor gravado. "conteudo" simula o que existe em cada store.
// "falhas" injeta erros por "loja.operacao" (ou só "operacao").
export const chamadas = [];
export const conteudo = {};
export const falhas = {};

function loja(nome) {
  const registrar = (op, chave, valor) => chamadas.push({ op, nome, chave: chave ?? null, valor });
  const falhar = (op) => {
    const erro = falhas[nome + "." + op] || falhas[op];
    if (erro) throw erro;
  };
  const mapa = () => conteudo[nome] || {};
  return {
    get: async (chave) => {
      registrar("get", chave);
      falhar("get");
      const v = mapa()[chave];
      return v === undefined ? null : structuredClone(v);
    },
    set: async (chave, valor) => { registrar("set", chave, valor); falhar("set"); },
    setJSON: async (chave, valor) => { registrar("setJSON", chave, valor); falhar("setJSON"); },
    delete: async (chave) => { registrar("delete", chave); falhar("delete"); },
    list: async (opcoes) => {
      registrar("list", opcoes && opcoes.prefix);
      falhar("list");
      const prefixo = (opcoes && opcoes.prefix) || "";
      const blobs = Object.keys(mapa()).filter((k) => k.startsWith(prefixo)).map((key) => ({ key }));
      return { blobs };
    },
  };
}

export function getStore(opcoes) {
  const nome = typeof opcoes === "string" ? opcoes : opcoes.name;
  chamadas.push({ op: "getStore", nome });
  return loja(nome);
}

export function getDeployStore(opcoes) {
  const nome = typeof opcoes === "string" ? opcoes : opcoes.name;
  chamadas.push({ op: "getDeployStore", nome });
  return loja(nome);
}
