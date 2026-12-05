/*
 * Assistente virtual - Walker Consultoria Educacional (modo regras, sem IA).
 * Funil: escolher interesse, entender o curso, matricula (Kiwify).
 * Quem nao esta pronto deixa o e-mail e entra na sequencia de nutricao (Brevo).
 */
(function () {
  var CONFIG = {
    nome: "Walker Consultoria",
    rotulo: "Assistente virtual",
    avatar: "/bot/avatar-robo.svg",
    whatsapp: "https://wa.me/5531984054927",
    endpointLead: "/api/lead",
    atrasoDigitacao: 650,
    cursos: {
      marco: {
        nome: "Novo Marco Regulatório na Prática",
        preco: "R$ 29,90",
        url: "", // preencher com o link oficial da Kiwify quando a venda abrir
        resumo: "Entenda o que muda na oferta, na avaliação e na gestão das IES, e como se adaptar sem perder tempo.",
        para: "para gestores e coordenadores que precisam aplicar as novas regras"
      },
      polos: {
        nome: "Gestão de Polos EAD",
        preco: "R$ 29,90",
        url: "", // preencher com o link oficial da Kiwify quando a venda abrir
        resumo: "Rotinas, indicadores e processos para polos de apoio presencial, do atendimento à matrícula.",
        para: "para quem coordena polos e equipes de atendimento"
      },
      captacao: {
        nome: "Captação de Recursos para Instituições de Ensino",
        preco: "R$ 29,90",
        url: "", // preencher com o link oficial da Kiwify quando a venda abrir
        resumo: "Estratégias de captação para IES, do planejamento à execução, com foco em resultado.",
        para: "para quem lidera captação e relacionamento com alunos"
      }
    }
  };

  var FLOW = {
    inicio: {
      texto: "Olá, eu sou o Antonio, assistente virtual da Walker Consultoria. Me conta o que te trouxe aqui?",
      opcoes: [
        { rotulo: "Quero me matricular num curso", vai: "cursos" },
        { rotulo: "Sou gestor de IES", vai: "perfil" },
        { rotulo: "Tirar uma dúvida", vai: "duvida" }
      ]
    },
    cursos: {
      texto: "Temos três cursos online, gravados, com certificado automático. Cada um custa R$ 29,90. Qual deles faz mais sentido pra você?",
      opcoes: [
        { rotulo: CONFIG.cursos.marco.nome, vai: "curso:marco" },
        { rotulo: CONFIG.cursos.polos.nome, vai: "curso:polos" },
        { rotulo: CONFIG.cursos.captacao.nome, vai: "curso:captacao" },
        { rotulo: "Voltar", vai: "inicio" }
      ]
    },
    "curso:marco": { texto: function () { return detalheCurso("marco"); }, matricula: "marco", opcoes: [{ rotulo: "Ainda tenho dúvidas", vai: "duvida" }, { rotulo: "Ver outros cursos", vai: "cursos" }] },
    "curso:polos": { texto: function () { return detalheCurso("polos"); }, matricula: "polos", opcoes: [{ rotulo: "Ainda tenho dúvidas", vai: "duvida" }, { rotulo: "Ver outros cursos", vai: "cursos" }] },
    "curso:captacao": { texto: function () { return detalheCurso("captacao"); }, matricula: "captacao", opcoes: [{ rotulo: "Ainda tenho dúvidas", vai: "duvida" }, { rotulo: "Ver outros cursos", vai: "cursos" }] },
    duvida: {
      texto: "Claro. Qual é a sua principal dúvida?",
      opcoes: [
        { rotulo: "Como funciona o curso", vai: "d:funciona" },
        { rotulo: "Recebo certificado?", vai: "d:certificado" },
        { rotulo: "Vale para mim?", vai: "cursos" },
        { rotulo: "Falar com a equipe", vai: "humano" }
      ]
    },
    "d:funciona": {
      texto: "Os cursos são 100% gravados. Você assiste no seu ritmo, com aulas em vídeo e materiais em PDF para baixar. Não há horário fixo.",
      opcoes: [{ rotulo: "Quero me matricular", vai: "cursos" }, { rotulo: "Outra dúvida", vai: "duvida" }]
    },
    "d:certificado": {
      texto: "Sim. Ao concluir, o certificado é emitido automaticamente no site, com validação por e-mail e CPF da compra.",
      opcoes: [{ rotulo: "Quero me matricular", vai: "cursos" }, { rotulo: "Outra dúvida", vai: "duvida" }]
    },
    perfil: {
      texto: "Atendemos faculdades, centros universitários e universidades que precisam se adaptar ao novo marco regulatório. Quer que alguém da equipe entenda o seu caso?",
      opcoes: [
        { rotulo: "Chamar no WhatsApp", vai: "humano" },
        { rotulo: "Receber conteúdo por e-mail", vai: "lead:consultoria" },
        { rotulo: "Voltar ao início", vai: "inicio" }
      ]
    },
    humano: {
      texto: "Fale direto com a equipe pelo WhatsApp. Eles respondem com a sua dúvida.",
      opcoes: [{ rotulo: "Voltar ao início", vai: "inicio" }]
    }
  };

  function detalheCurso(chave) {
    var c = CONFIG.cursos[chave];
    return c.nome + " · " + c.preco + "\n" + c.resumo + "\nIndicado " + c.para + ". Curso 100% gravado, com certificado automático ao concluir.";
  }

  var css = "";
  css += ":root{--wb-verde:#0F4C4C;--wb-verde2:#1A6B6B;--wb-ouro:#C9A227;--wb-creme:#F7F5F0;--wb-texto:#1d2b2b}";
  css += "#wb-btn{position:fixed;left:22px;bottom:22px;width:64px;height:64px;border-radius:50%;border:0;padding:0;cursor:pointer;z-index:9999;background:radial-gradient(circle at 35% 30%,var(--wb-verde2),var(--wb-verde));box-shadow:0 8px 24px rgba(15,76,76,.35),0 0 0 3px rgba(201,162,39,.35);transition:transform .2s ease,box-shadow .2s ease;display:flex;align-items:center;justify-content:center}";
  css += "#wb-btn:hover{transform:translateY(-2px) scale(1.04)}";
  css += "#wb-btn img{width:54px;height:54px;display:block;border-radius:50%;object-fit:cover;object-position:50% 0;background:#fff}";
  css += "#wb-box{position:fixed;left:22px;bottom:100px;width:360px;max-width:calc(100vw - 32px);height:520px;max-height:calc(100vh - 130px);background:#fff;border-radius:20px;box-shadow:0 24px 60px rgba(0,0,0,.22);display:none;flex-direction:column;overflow:hidden;z-index:9999;font-family:'Segoe UI',system-ui,-apple-system,sans-serif;font-size:14.5px;color:var(--wb-texto);opacity:0;transform:translateY(12px) scale(.98);transition:opacity .25s ease,transform .25s ease}";
  css += "#wb-box.open{display:flex}#wb-box.show{opacity:1;transform:none}";
  css += "#wb-head{position:relative;display:flex;align-items:center;gap:12px;padding:16px 18px;background:linear-gradient(135deg,var(--wb-verde2),var(--wb-verde));color:#fff}";
  css += "#wb-head img{width:44px;height:44px;border-radius:50%;object-fit:cover;object-position:50% 0;background:#fff;box-shadow:0 0 0 2px rgba(201,162,39,.6)}";
  css += "#wb-head .t{font-weight:700;font-size:15px}#wb-head .s{font-size:12px;opacity:.85;display:flex;align-items:center;gap:6px;margin-top:2px}";
  css += "#wb-head .s::before{content:'';width:7px;height:7px;border-radius:50%;background:#37d67a}";
  css += "#wb-head::after{content:'';position:absolute;left:0;right:0;bottom:0;height:2px;background:linear-gradient(90deg,transparent,var(--wb-ouro),transparent)}";
  css += "#wb-x{margin-left:auto;background:none;border:0;color:#fff;font-size:22px;line-height:1;cursor:pointer;opacity:.8;padding:4px}";
  css += "#wb-msgs{flex:1;overflow-y:auto;padding:16px 14px;background:var(--wb-creme);scroll-behavior:smooth}";
  css += ".wb-linha{display:flex;margin:8px 0;animation:wbIn .28s ease both}.wb-linha.bot{justify-content:flex-start;gap:8px}.wb-linha.usr{justify-content:flex-end}";
  css += ".wb-mini{width:28px;height:28px;border-radius:50%;flex:0 0 28px;margin-top:auto;object-fit:cover;object-position:50% 0;background:#fff;box-shadow:0 1px 4px rgba(0,0,0,.12)}";
  css += ".wb-m{padding:10px 13px;border-radius:16px;max-width:82%;line-height:1.45;white-space:pre-line;box-shadow:0 1px 2px rgba(0,0,0,.06)}";
  css += ".wb-bot-m{background:#fff;border-bottom-left-radius:6px}.wb-usr-m{background:linear-gradient(135deg,var(--wb-verde2),var(--wb-verde));color:#fff;border-bottom-right-radius:6px}";
  css += ".wb-digitando{display:inline-flex;gap:4px;padding:12px 14px}.wb-digitando i{width:7px;height:7px;border-radius:50%;background:#9aa;animation:wbPulse 1s infinite ease-in-out}";
  css += ".wb-digitando i:nth-child(2){animation-delay:.15s}.wb-digitando i:nth-child(3){animation-delay:.3s}";
  css += "#wb-opts{display:flex;flex-wrap:wrap;gap:8px;padding:12px 14px;background:#fff;border-top:1px solid #eee9dc}";
  css += "#wb-opts button,.wb-cta{border:1px solid rgba(15,76,76,.25);color:var(--wb-verde);background:#fff;border-radius:999px;padding:8px 14px;cursor:pointer;font:inherit;font-size:13px;font-weight:600;transition:all .18s ease}";
  css += "#wb-opts button:hover{background:var(--wb-verde);color:#fff;border-color:var(--wb-verde)}";
  css += ".wb-cta{display:block;text-align:center;background:linear-gradient(135deg,var(--wb-ouro),#e0b93f);color:#1d1600;border:0;text-decoration:none;margin:10px 0 2px;padding:11px;font-size:14px}";
  css += "#wb-form{padding:14px;border-top:1px solid #eee9dc;background:#fff;display:none}";
  css += "#wb-form label{font-size:12px;color:#55655f;display:block;margin-top:8px;font-weight:600}";
  css += "#wb-form input[type=text],#wb-form input[type=email]{width:100%;box-sizing:border-box;margin-top:4px;padding:10px 11px;border:1px solid #d9d4c5;border-radius:10px;font:inherit;background:#fdfcf9}";
  css += "#wb-form .cons{display:flex;gap:8px;align-items:flex-start;font-weight:400;color:#55655f;font-size:12px;margin-top:10px}#wb-form .cons input{margin-top:2px}";
  css += "#wb-enviar{margin-top:12px;width:100%;border:0;border-radius:12px;padding:11px;cursor:pointer;font:inherit;font-weight:700;background:linear-gradient(135deg,var(--wb-verde2),var(--wb-verde));color:#fff}";
  css += "#wb-rodape{font-size:11px;color:#8a958f;text-align:center;padding:6px;background:#fff}";
  css += "@keyframes wbIn{from{opacity:0;transform:translateY(6px)}to{opacity:1;transform:none}}";
  css += "@keyframes wbPulse{0%,80%,100%{opacity:.25;transform:translateY(0)}40%{opacity:1;transform:translateY(-3px)}}";
  css += "@media (max-width:480px){#wb-box{left:8px;right:8px;width:auto;bottom:90px;height:calc(100vh - 110px)}#wb-btn{left:14px;bottom:14px}}";
  css += "@media (prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important}}";

  var style = document.createElement("style");
  style.textContent = css;
  document.head.appendChild(style);

  var btn = document.createElement("button");
  btn.id = "wb-btn";
  btn.setAttribute("aria-label", "Abrir assistente virtual");
  btn.innerHTML = '<img src="' + CONFIG.avatar + '" alt="">';

  var box = document.createElement("div");
  box.id = "wb-box";
  box.setAttribute("role", "dialog");
  box.setAttribute("aria-label", CONFIG.rotulo + " " + CONFIG.nome);
  box.innerHTML =
    '<div id="wb-head"><img src="' + CONFIG.avatar + '" alt=""><div><div class="t">' + CONFIG.nome + '</div>' +
    '<div class="s">' + CONFIG.rotulo + ' · online</div></div><button id="wb-x" aria-label="Fechar">×</button></div>' +
    '<div id="wb-msgs" aria-live="polite"></div>' +
    '<div id="wb-opts"></div>' +
    '<div id="wb-form">' +
    '<label>Nome<input id="wb-nome" type="text" autocomplete="name"></label>' +
    '<label>E-mail<input id="wb-email" type="email" autocomplete="email"></label>' +
    '<label class="cons"><input id="wb-consent" type="checkbox"><span>Autorizo a Walker Consultoria a me enviar conteúdos por e-mail. Posso cancelar quando quiser.</span></label>' +
    '<button id="wb-enviar">Enviar</button></div>' +
    '<div id="wb-rodape">Conversa automática. Seus dados seguem a LGPD.</div>';

  document.body.appendChild(btn);
  document.body.appendChild(box);

  var msgs = box.querySelector("#wb-msgs");
  var opts = box.querySelector("#wb-opts");
  var form = box.querySelector("#wb-form");
  var leadContexto = "outro";
  var ocupado = false;

  function esperar(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function rolar() { msgs.scrollTop = msgs.scrollHeight; }

  function linha(quem, conteudoEl) {
    var l = document.createElement("div");
    l.className = "wb-linha " + quem;
    if (quem === "bot") {
      var av = document.createElement("img");
      av.className = "wb-mini";
      av.src = CONFIG.avatar;
      av.alt = "";
      l.appendChild(av);
    }
    l.appendChild(conteudoEl);
    msgs.appendChild(l);
    rolar();
    return l;
  }

  function balao(texto, quem) {
    var d = document.createElement("div");
    d.className = "wb-m " + (quem === "usr" ? "wb-usr-m" : "wb-bot-m");
    d.textContent = texto;
    return linha(quem === "usr" ? "usr" : "bot", d);
  }

  function digitar(texto) {
    ocupado = true;
    var ind = document.createElement("div");
    ind.className = "wb-m wb-bot-m wb-digitando";
    ind.innerHTML = "<i></i><i></i><i></i>";
    var l = linha("bot", ind);
    return esperar(CONFIG.atrasoDigitacao).then(function () {
      l.remove();
      balao(texto, "bot");
      ocupado = false;
    });
  }

  function limparOpcoes() { opts.innerHTML = ""; }
  function esconderForm() { form.style.display = "none"; }

  function mostrar(chave) {
    var no = FLOW[chave];
    if (!no) return Promise.resolve();
    esconderForm();
    limparOpcoes();
    var texto = typeof no.texto === "function" ? no.texto() : no.texto;
    return digitar(texto).then(function () {
      if (no.matricula) {
        var c = CONFIG.cursos[no.matricula];
        var a = document.createElement("a");
        a.className = "wb-cta";
        a.target = "_blank";
        a.rel = "noopener";
        if (c.url) {
          a.href = c.url;
          a.textContent = "Fazer matrícula · " + c.preco;
        } else {
          // Sem checkout publicado: não se oferece compra. O visitante entra na lista de espera.
          a.href = CONFIG.whatsapp;
          a.textContent = "Entrar na lista de espera";
        }
        linha("bot", a);
      }
      no.opcoes.forEach(function (op) {
        var b = document.createElement("button");
        b.textContent = op.rotulo;
        b.onclick = function () { escolher(op); };
        opts.appendChild(b);
      });
    });
  }

  function escolher(op) {
    if (ocupado) return;
    balao(op.rotulo, "usr");
    limparOpcoes();
    if (op.vai === "link:whatsapp") {
      window.open(CONFIG.whatsapp, "_blank", "noopener");
      return mostrar("humano");
    }
    if (op.vai.indexOf("lead:") === 0) {
      leadContexto = op.vai.split(":")[1];
      return digitar("Perfeito. Deixe seu nome e e-mail. Você recebe um resumo do conteúdo e, quando quiser, a condição da matrícula.").then(function () {
        form.style.display = "block";
        box.querySelector("#wb-nome").focus();
      });
    }
    mostrar(op.vai);
  }

  function abrir() {
    box.classList.add("open");
    requestAnimationFrame(function () { box.classList.add("show"); });
    if (!msgs.childElementCount) mostrar("inicio");
    box.querySelector("#wb-x").focus();
  }

  function fechar() {
    box.classList.remove("show");
    setTimeout(function () { box.classList.remove("open"); }, 250);
  }

  btn.onclick = function () { box.classList.contains("open") ? fechar() : abrir(); };
  box.querySelector("#wb-x").onclick = fechar;
  document.addEventListener("keydown", function (e) {
    if (e.key === "Escape" && box.classList.contains("open")) fechar();
  });

  box.querySelector("#wb-enviar").onclick = function () {
    var nome = box.querySelector("#wb-nome").value.trim();
    var email = box.querySelector("#wb-email").value.trim();
    var consent = box.querySelector("#wb-consent").checked;
    if (!nome || !email) return digitar("Preencha nome e e-mail para continuar.");
    if (!consent) return digitar("Preciso da sua autorização para enviar os conteúdos.");
    fetch(CONFIG.endpointLead, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ nome: nome, email: email, interesse: leadContexto, consentimento: true, origem: location.pathname })
    }).then(function (r) {
      if (!r.ok) throw new Error(String(r.status));
      esconderForm();
      return digitar("Obrigado, " + nome.split(" ")[0] + "! Seu contato foi registrado.").then(function () { return mostrar("cursos"); });
    }).catch(function () {
      digitar("Não consegui salvar agora. Tente de novo ou fale pelo WhatsApp.");
    });
  };
})();
