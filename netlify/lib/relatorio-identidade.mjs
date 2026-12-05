// Relatório de identidade e de dependência do acesso anterior (e-mail + CPF).
// Só contagens e identificadores técnicos (hash, RA). Nunca CPF, e-mail ou nome.
// Retirar o acesso anterior é decisão posterior, com autorização expressa.

// Chamado pelo login legado com sucesso: registra o uso, sem dados pessoais.
export async function registrarUsoLegado(identidades, hash, agora = new Date()) {
  const chave = `legado/${hash}`;
  const atual = await identidades.get(chave, { type: "json" });
  await identidades.setJSON(chave, {
    ultimo_uso: agora.toISOString(),
    usos: ((atual && atual.usos) || 0) + 1,
  });
}

const dias = (n) => n * 24 * 3600 * 1000;

async function contar(store, prefixo, filtro = () => true) {
  const { blobs } = await store.list({ prefix: prefixo });
  let n = 0;
  for (const b of blobs) {
    const valor = await store.get(b.key, { type: "json" });
    if (filtro(valor, b.key)) n += 1;
  }
  return n;
}

export async function gerarRelatorio({ identidades, portal, sistema, catalogoIds = [], agora = new Date() }) {
  const t = agora.getTime();
  const legado30 = await contar(identidades, "legado/", (v) => v && t - Date.parse(v.ultimo_uso) <= dias(30));
  const legado90 = await contar(identidades, "legado/", (v) => v && t - Date.parse(v.ultimo_uso) <= dias(90));
  const legadoTotal = await contar(identidades, "legado/");

  // Compradores do portal sem RA: a chave da matrícula é hash/curso, então o hash é lido da chave
  const { blobs: mats } = await portal.list({ prefix: "matriculas/" });
  const hashesComMatricula = new Set();
  let matriculasPortalSemRa = 0;
  for (const b of mats) {
    const partes = b.key.split("/");
    if (partes.length !== 3) continue;
    hashesComMatricula.add(partes[1]);
    const m = await portal.get(b.key, { type: "json" });
    if (!m || !m.ra) matriculasPortalSemRa += 1;
  }
  let compradoresSemRa = 0;
  for (const hash of hashesComMatricula) {
    if (!(await identidades.get(`id/${hash}`, { type: "json" }))) compradoresSemRa += 1;
  }

  const alunosGestao = await contar(sistema, "alunos/");
  const alunosGestaoSemRa = await contar(sistema, "alunos/", (a) => !a || !a.ra);
  const matriculasGestaoSemRa = await contar(sistema, "matriculas/", (m) => !m || !m.ra);

  return {
    geradoEm: agora.toISOString(),
    identidades: {
      comRa: await contar(identidades, "ra/"),
      comRaVinculadoAIdentidade: await contar(identidades, "id/"),
    },
    duplicidades: {
      emailAmbiguo: await contar(identidades, "email/", (v) => Boolean(v && v.ambiguo)),
      cpfAmbiguo: await contar(identidades, "cpf/", (v) => Boolean(v && v.ambiguo)),
    },
    acessoAnterior: {
      contasComUso: legadoTotal,
      usaramNos30Dias: legado30,
      usaramNos90Dias: legado90,
    },
    compradoresDoPortal: {
      identidadesComMatricula: hashesComMatricula.size,
      semRa: compradoresSemRa,
      matriculasSemRa: matriculasPortalSemRa,
    },
    gestao: {
      alunos: alunosGestao,
      alunosSemRa: alunosGestaoSemRa,
      matriculasSemRa: matriculasGestaoSemRa,
    },
    condicoesParaRetirarAcessoAnterior: {
      usosNos90Dias: legado90,
      compradoresSemRa: compradoresSemRa,
      atendidas: legado90 === 0 && compradoresSemRa === 0,
      observacao: "Indicativo técnico. A retirada depende de decisão e autorização expressa.",
    },
    cursosDoCatalogo: catalogoIds.length,
  };
}
