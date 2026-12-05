// Substituto do @netlify/blobs para os testes: mesma interface usada pelo projeto.
const lojas = new Map();
let versao = 0;

export function limparLojas() { lojas.clear(); }

const paraBuffer = (v) => {
  if (Buffer.isBuffer(v)) return v;
  if (v instanceof ArrayBuffer) return Buffer.from(v);
  return Buffer.from(String(v));
};

function decodificar(buf, tipo) {
  if (tipo === "json") return JSON.parse(buf.toString());
  if (tipo === "arrayBuffer") return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  return buf.toString();
}

export function getStore({ name }) {
  if (!lojas.has(name)) lojas.set(name, new Map());
  const mapa = lojas.get(name);
  return {
    async get(chave, opcoes = {}) {
      const e = mapa.get(chave);
      return e ? decodificar(e.valor, opcoes.type) : null;
    },
    async getWithMetadata(chave, opcoes = {}) {
      const e = mapa.get(chave);
      return e ? { data: decodificar(e.valor, opcoes.type || "json"), etag: e.etag } : null;
    },
    async setJSON(chave, valor, opcoes = {}) {
      const atual = mapa.get(chave);
      if (opcoes.onlyIfNew && atual) return { modified: false };
      if (opcoes.onlyIfMatch !== undefined && (!atual || atual.etag !== opcoes.onlyIfMatch)) return { modified: false };
      versao += 1;
      mapa.set(chave, { valor: Buffer.from(JSON.stringify(valor)), etag: String(versao) });
      return { modified: true };
    },
    async set(chave, dados) {
      versao += 1;
      mapa.set(chave, { valor: paraBuffer(dados), etag: String(versao) });
      return { modified: true };
    },
    async delete(chave) { mapa.delete(chave); },
    async list({ prefix = "", paginate = false } = {}) {
      const blobs = [...mapa.keys()].filter((k) => k.startsWith(prefix)).map((key) => ({ key }));
      const pagina = { blobs, directories: [] };
      if (!paginate) return pagina;
      return (async function* () { yield pagina; })();
    },
    _mapa: mapa,
  };
}

export const conteudoBruto = (nome, chave) => {
  const e = lojas.get(nome) && lojas.get(nome).get(chave);
  return e ? e.valor : null;
};
