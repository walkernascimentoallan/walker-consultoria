// Emissão (POST /api/certificado) e consulta (GET /api/certificado?n=...&c=...)
import {
  somaStats, chaveAluno, chaveCpf, cpfValido, cpfMascara, cursoCfg, notaMinima, prefixo, codigoNovo,
  json, normEmail, gabaritoDoCurso, tentativasMax, limiteIpHora, contarTentativa,
} from "../lib/cert-lib.mjs";
import { loja } from "../lib/lojas.mjs";

// Mesma resposta para "sem compra" e "compra estornada": não revela se a compra existe.
const NEGADO = "Não foi possível emitir o certificado com estes dados. Confira o e-mail e o CPF usados na compra. Se precisar de ajuda, fale com a secretaria.";

const publico = (c) => ({
  numero: c.numero, codigo: c.codigo, nome: c.nome, cpf: c.cpf, curso: c.curso, carga: c.carga,
  data: c.data, ementa: c.ementa, conteudo: c.conteudo, situacao: c.situacao,
});

export function criarTratador({ s, env = process.env, agora = () => Date.now() } = {}) {
  if (!s) throw new Error("loja de certificados obrigatória");
  return async (req, context) => {
    const url = new URL(req.url);

    if (req.method === "GET" && url.searchParams.get("stats")) {
      const st = (await s.get("stats", { type: "json" })) || { total: 0, cursos: {} };
      return json({ ok: true, total: st.total || 0, cursos: st.cursos || {} });
    }
    if (req.method === "GET") {
      const n = String(url.searchParams.get("n") || "").trim().toUpperCase();
      const c = String(url.searchParams.get("c") || "").trim().toUpperCase();
      if (!n || !c) return json({ ok: false }, 400);
      const cert = await s.get(`cert/${n}`, { type: "json" });
      if (!cert || cert.codigo !== c) return json({ ok: false }, 404);
      return json({ ok: true, certificado: publico(cert) });
    }

    if (req.method !== "POST") return json({ ok: false }, 405);

    // Limite por IP (no servidor): protege contra tentativas em massa
    const ip = (context && context.ip) || req.headers.get("x-nf-client-connection-ip") || "anonimo";
    const hora = Math.floor(agora() / 3600e3);
    const ipOk = await contarTentativa(s, `ip/${chaveCpf(ip)}/${hora}/`, limiteIpHora());
    if (!ipOk.ok) return json({ ok: false, erro: "Muitas tentativas seguidas. Aguarde um pouco e tente de novo." }, 429);

    let b;
    try { b = await req.json(); } catch { return json({ ok: false, erro: "Dados inválidos." }, 400); }

    const email = normEmail(b.email), cpf = String(b.cpf || ""), nome = String(b.nome || "").trim().replace(/\s+/g, " ");
    const curso = cursoCfg(b.curso);
    if (!curso || !curso.ativo) return json({ ok: false, erro: "Este curso ainda não emite certificado." }, 400);
    if (!/^\S+@\S+\.\S+$/.test(email)) return json({ ok: false, erro: "Confira o e-mail." }, 400);
    if (!cpfValido(cpf)) return json({ ok: false, erro: "Confira o CPF." }, 400);
    if (nome.split(" ").length < 2 || nome.length > 90) return json({ ok: false, erro: "Escreva o nome completo." }, 400);

    // compra confirmada pela Kiwify, com o mesmo e-mail e CPF
    const chaveCompra = chaveAluno(email, cpf);
    const aluno = await s.get(`alunos/${chaveCompra}/${curso.id}`, { type: "json" });
    if (!aluno || aluno.situacao !== "ativo") return json({ ok: false, erro: NEGADO }, 403);

    // já emitido: devolve o mesmo certificado (não consome tentativa)
    const idxKey = `emitidos/${chaveCpf(cpf)}/${curso.id}`;
    const idx = await s.get(idxKey, { type: "json" });
    if (idx && idx.numero) {
      const c = await s.get(`cert/${idx.numero}`, { type: "json" });
      if (c) return json({ ok: true, jaEmitido: true, certificado: publico(c) });
    }

    // gabarito só no servidor; sem ele, a emissão fica fechada
    const gabarito = gabaritoDoCurso(curso.id, env);
    if (!gabarito) return json({ ok: false, erro: "Avaliação indisponível no momento. Tente mais tarde." }, 503);

    // limite de tentativas por compra (conta só depois de confirmar a compra)
    const limite = tentativasMax();
    const tent = await contarTentativa(s, `tentativas/${chaveCompra}/${curso.id}/`, limite);
    if (!tent.ok) return json({ ok: false, erro: "Você já usou as tentativas desta avaliação. Fale com a secretaria." }, 403);

    // avaliação final: a resposta não mostra acertos, apenas se atingiu a nota mínima
    const resp = Array.isArray(b.respostas) ? b.respostas : [];
    const acertos = gabarito.reduce((t, r, i) => t + (Number(resp[i]) === r ? 1 : 0), 0);
    if (acertos < notaMinima()) {
      const restam = Math.max(0, limite - tent.n);
      return json({ ok: false, reprovado: true, restantes: restam,
        erro: `Ainda não foi desta vez. Revise o conteúdo e tente de novo. Tentativas restantes: ${restam}.` }, 200);
    }

    // número de registro em sequência
    // Número em sequência. Leitura e gravação simples: se o número já existir, avança
    // para não sobrescrever um certificado emitido. Concorrência real ainda é um risco
    // a validar em homologação (ver relatório).
    const ano = new Date().getFullYear();
    const cont = (await s.get("contador", { type: "json" })) || { n: 0 };
    let seq = (cont.n || 0) + 1;
    while (await s.get(`cert/${prefixo()}-${ano}-${String(seq).padStart(4, "0")}`, { type: "json" })) seq += 1;
    await s.setJSON("contador", { n: seq });

    const numero = `${prefixo()}-${ano}-${String(seq).padStart(4, "0")}`;
    const hoje = new Date(agora() - 3 * 3600e3).toISOString().slice(0, 10);
    const cert = {
      numero, codigo: codigoNovo(), nome, cpf: cpfMascara(cpf), curso: curso.titulo, curso_id: curso.id,
      carga: curso.carga, data: hoje, ementa: curso.ementa, conteudo: curso.conteudo,
      situacao: "valido", acertos, emitido_em: new Date(agora()).toISOString(),
    };
    await s.setJSON(`cert/${numero}`, cert);
    await s.setJSON(idxKey, { numero });
    await somaStats(curso.id, "emitidos", s);
    return json({ ok: true, certificado: publico(cert) });
  };
}

// A loja depende do ambiente do deploy (produção ou preview): não pode ser criada uma única vez.
export default async (req, context) => {
  const tratar = criarTratador({ s: loja("certificados", context) });
  return tratar(req, context);
};

export const config = { path: "/api/certificado" };
