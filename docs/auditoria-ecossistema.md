# Auditoria e plano: ecossistema de educação digital Walker Consultoria

Data: 2026-12-05. Branch: `portal-aluno` (homologação). Nada aqui foi publicado nem mesclado na `main`.
Status: diagnóstico e plano para aprovação. Nenhuma etapa de desenvolvimento foi iniciada.

Legenda de evidência: **comprovado** = testado em código, sem produção; **simulado** = funciona só em teste ou com dados de exemplo; **não existe** = não há código.

## 1. Diagnóstico

### 1.1 Funciona (comprovado nos testes)

| Item | Onde | Evidência |
| --- | --- | --- |
| Webhook Kiwify com assinatura HMAC-SHA1 e idempotência | `netlify/functions/kiwify-webhook.mjs`, `netlify/lib/portal-lib.mjs` | Testes HTTP (aprovação, recusa, reembolso, chargeback, reenvio) |
| Matrícula por compra com regras de bloqueio | `portal-lib.mjs` (`proximoEstado`) | Testes funcionais e de segurança |
| Sincronização de matrícula com o AVA, assinada, idempotente | `netlify/lib/ava-cliente.mjs`, `sga-ava/src/integracao.mjs` | Teste com o handler real do AVA, em memória |
| Login por código de e-mail, sessão revogável no servidor | `portal-codigo`, `portal-entrar`, `portal-sessao` | 91 testes do portal |
| Downloads de PDF só com matrícula ativa, sem URL pública | `portal-material`, `portal-admin-material` | Testes HTTP |
| Política de retenção, limpeza, monitoramento e execução manual | `docs/politica-retencao.md`, `portal-admin-limpeza` | Testes de integridade |
| Regras por nível (graduação, pós, curso livre) e de módulos e videoaulas | `sga-ava/src/niveis.mjs`, `src/matricula.mjs` | 28 testes do AVA |

### 1.2 Existe parcialmente (simulado ou sem uso real)

| Item | Situação |
| --- | --- |
| **Sala do aluno** (`sga-ava/sala/index.html`) | Protótipo estático, com dados de exemplo ("(exemplo)"). Não lê nenhuma API, não guarda progresso, não tem temas nem exercícios. |
| **Painel de gestão do AVA** (`sga-ava/painel-gestao/index.html`) | Protótipo estático. O `netlify.toml` publica só a pasta `sala`, então o painel não é servido. |
| **Área do aluno no site** (`static/aluno/index.html`) | Interface que chama a API do portal. Não foi vista no navegador. Não está em `aluno.walkerconsultoria.com.br` (subdomínio não configurado). |
| **Gestão Acadêmica** (`static/sistema` + `netlify/functions/dados.mjs`) | Cursos, alunos, matrículas, funil de leads, carteirinha, histórico acadêmico e emissão de diploma. **Sem testes no repositório.** |
| **Funil de leads** (`lead.mjs`, `leads.mjs`, `static/funil`) | Grava o lead e envia ao Brevo. A chamada ao Brevo não foi testada com chave real. |
| **WhatsApp** (`whatsapp.mjs`) | Fila e envio pela API oficial da Meta, com consentimento. Não testado com credenciais reais. |
| **Bot da landing** (`static/bot/widget.js`) | Captura leads. **Os links de checkout apontam para `kiwify.com.br/TODO-marco`, `TODO-polos` e `TODO-captacao`.** Não pode ir ao ar assim. |
| **CMS** (`static/admin`, Decap com GitHub) | Edita o conteúdo do site (JSON em `content/`). Não serve para cursos, PDFs ou questões. |
| **Certificados** (`certificado.mjs`, `cert-lib.mjs`) | Existe; não foi revisado nesta auditoria. |

### 1.3 Não existe

- **Tutor Walker (IA com RAG).** Não há nenhuma referência a modelo de linguagem, embeddings ou índice vetorial no repositório.
- **Conteúdo de estudo estruturado:** curso, temas, itens (conteúdo, e-book, slides, banco de questões, exercícios, avaliação, conclusão).
- **Banco de questões, exercícios de fixação e avaliações** com correção e nota.
- **Progresso do aluno** por tema e continuidade do estudo.
- **Painel administrativo para conteúdo** (cursos, temas, materiais, questões) sem alteração de código.
- **Analytics do funil** (visita, lead, checkout, venda, ativação, conclusão) com receita.
- **Ambiente único** para o aluno (login, sala e site sob o mesmo domínio).

### 1.4 Precisa ser corrigido antes de qualquer evolução

1. **Três cadastros de matrícula.** O AVA (fonte oficial, por decisão sua), o portal (`matriculas/` no Blobs) e a Gestão Acadêmica (`alunos` e `matriculas` no store `sistema`). Os três podem divergir. Cursos livres devem sair da Gestão Acadêmica ou ser sincronizados com o AVA.
2. **Duas interfaces de aluno.** A sala do AVA e a área do aluno do site. Devem virar uma só.
3. **Acesso à Gestão Acadêmica.** Ela aceita a senha temporária (`ACESSO_TEMPORARIO`), que concede papel de administrador e grava a autoria como `acesso-temporario`. Nenhuma pessoa é identificada. Essa senha dá acesso a dados acadêmicos de alunos, e a rota `dados` tem uma ação de "Apagar tudo". **É o risco mais grave encontrado.** Precisa de identidade individual antes de qualquer uso com dados reais.
4. **Backup diário de dados pessoais.** `netlify/functions/backup.mjs` copia alunos, matrículas e cursos da Gestão Acadêmica para o store `backups` todo dia, com `schedule: "@daily"`. Se o `main` já estiver publicado, **esse agendamento já está ativo em produção**. Precisa ser confirmado. O backup também não está na política de retenção.
5. **Links de checkout com `TODO`** no bot da landing.
6. **Política de retenção incompleta.** Não cobre leads (`lead.mjs`), fila e envios de WhatsApp, backups, Gestão Acadêmica, visitas nem certificados.
7. **Dois contadores e dois modelos de sessão:** o portal (código por e-mail, sessão no servidor) e a Gestão Acadêmica (senha temporária ou Netlify Identity). Devem convergir para um só.

### 1.5 Integrações: comprovadas e simuladas

| Integração | Situação |
| --- | --- |
| Kiwify → portal (aprovação, recusa, reembolso, chargeback) | **Simulada.** Testes com payload construído a partir da documentação pública. Falta aviso real de homologação. |
| Kiwify: carrinho abandonado | **Não confirmada.** Um integrador terceiro (Pluga) lista esse gatilho para a Kiwify, mas não encontrei na documentação oficial. Precisa de verificação na documentação e em conta real. |
| Kiwify: campos do cliente e do produto | **Não confirmados** pela documentação pública. |
| Portal → AVA | **Simulada** entre dois sites. Testada com o handler real, em memória. |
| Portal → Brevo (código por e-mail) | **Simulada.** Falta remetente verificado e chave real. |
| Lead → Brevo (lista do site) | **Simulada.** Mesma situação. |
| WhatsApp (Meta) | **Simulada.** |
| Agendamentos Netlify | Só disparam em deploy publicado e não podem ser chamados por URL (documentação da Netlify). A limpeza manual é separada e protegida. |

## 2. Arquitetura proposta

### 2.1 Um ambiente para o aluno

- Domínio único: `aluno.walkerconsultoria.com.br`.
- Rotas: `/` (entrada e vitrine do aluno), `/sala/*` (sala de estudos), `/api/*` (APIs).
- A sala é servida pelo site do AVA por redirecionamento (`rewrite`) da Netlify, no mesmo domínio. Assim o cookie de sessão é o mesmo para portal e sala.

**Decisão recomendada (opção A):** o AVA é dono da identidade, das matrículas, do progresso e do conteúdo. O login acontece no AVA. O portal vira apenas a vitrine pública e o ponto de entrada. O webhook da Kiwify continua no site, que encaminha ao AVA.

**Alternativa (opção B):** o portal é dono do login e assina um token que o AVA valida. Exige compartilhar um segredo de assinatura e manter duas bases de sessão. Mais complexa.

### 2.2 Dados

- **Banco relacional gerenciado (Postgres)** para AVA: cursos, temas, itens, questões, respostas, progresso, matrículas, eventos de pagamento e leads. O Netlify Blobs não é adequado para consultas, relatórios e banco de questões.
- **Armazenamento de arquivos com URL assinada** (por exemplo Cloudflare R2 ou Supabase Storage) para PDFs e vídeos. Mantém o limite de 5 MB das funções síncronas fora do caminho.
- **Eventos do funil** em tabela própria, com origem (UTM), sem dados pessoais nos relatórios.

### 2.3 Sala de estudos

- Curso → 4 temas por padrão (quantidade configurável por curso) → itens ordenados.
- Tipos de item: conteúdo, e-book ou apostila, slides, banco de questões, exercício de fixação, avaliação, registro de conclusão.
- Progresso por item; "continuar de onde parou" usa o último item acessado.
- Conclusão de tema libera o próximo, conforme configuração do curso.

### 2.4 Painel administrativo

- Construído no AVA (`painel-gestao`), com login individual (sem senha compartilhada) e perfis (admin, conteúdo, atendimento).
- Cadastro de cursos, temas, materiais, questões e avaliações sem alterar código.
- Versionamento de questões e publicação explícita (rascunho → publicado).
- O Decap CMS continua para o site institucional.

### 2.5 Tutor Walker (RAG)

- **Indexação:** texto extraído dos PDFs do curso, dividido em trechos, com embeddings e índice vetorial por curso (pgvector ou equivalente).
- **Consulta:** busca restrita ao curso em que o aluno está matriculado. Responde com citação do trecho e do tema.
- **Regras:**
  - Não responde itens marcados como avaliação, nem itens de avaliação com janela aberta para o aluno.
  - Não inventa: sem trecho relevante, diz que não encontrou e encaminha.
  - Dúvidas administrativas (financeiro, matrícula, certificado) vão para atendimento humano, com registro.
  - Conteúdo dos PDFs é tratado como dado, não como instrução (proteção contra injeção de prompt).
- **Dados:** histórico de conversas com prazo definido na política de retenção, sem dados pessoais nos registros de uso.
- **Custo:** tokens do modelo e de embeddings, proporcionais ao uso. Limite por aluno e por dia.

### 2.6 Funil comercial

- **Entrada:** landing pages com UTM → lead (`lead.mjs`) → Brevo.
- **Checkout:** Kiwify (neste primeiro momento). O link do bot precisa ser corrigido.
- **Compra:** webhook da Kiwify → matrícula no AVA.
- **Eventos:** visita, lead, clique no checkout, pedido, aprovação, reembolso, chargeback, matrícula, primeiro acesso, progresso, conclusão.
- **Painel:** conversões por origem, receita, abandono (quando houver evento confirmado da Kiwify), ativação e conclusão.

## 3. Etapas de implementação (sugestão)

| Etapa | Conteúdo | Pré-requisito |
| --- | --- | --- |
| 0. Correções | Eliminar o acesso compartilhado à Gestão Acadêmica. Confirmar e, se for o caso, desativar o backup diário. Corrigir os links `TODO`. Estender a política de retenção. | Sua decisão sobre o destino da Gestão Acadêmica |
| 1. Identidade e ambiente | Login único no AVA (opção A), domínio `aluno.`, rewrite da sala, layout da marca. | Decisão 1 e 2 abaixo |
| 2. Sala de estudos (MVP) | Modelo de curso, temas, itens, progresso e continuidade, com um curso real. | Etapa 1 |
| 3. Exercícios e avaliações | Banco de questões, fixação com correção, avaliação com nota e registro de conclusão. | Etapa 2 |
| 4. Painel administrativo | Cadastro de cursos, temas, materiais e questões sem código. | Etapa 2 |
| 5. Tutor Walker (piloto) | RAG em um curso, com guardrails e métricas. Avaliação de qualidade com respostas revisadas. | Etapa 2 e provedor escolhido |
| 6. Funil e analytics | Eventos, painel de conversão e receita. Confirmação do evento de checkout abandonado. | Brevo e Kiwify validados |
| 7. Operação | Testes de ponta a ponta, monitoramento, backups, LGPD, plano de suporte. | Todas |

Cada etapa só começa com sua aprovação. A ordem pode mudar conforme as decisões abaixo.

## 4. Riscos

| Risco | Impacto | Mitigação |
| --- | --- | --- |
| Acesso compartilhado à Gestão Acadêmica | Vazamento de dados acadêmicos | Etapa 0: identidade individual ou desativação |
| Três fontes de matrícula | Aluno com acesso divergente | AVA como fonte única; migração e reconciliação |
| Tutor responder avaliação | Fraude e dano à credibilidade | Filtro por tipo de item e estado de avaliação; testes com casos adversos |
| Alucinação do tutor | Informação errada | Citação obrigatória, recusa quando não há trecho, revisão humana no piloto |
| Dependência da Kiwify | Sem evento de abandono e sem dados de cliente confirmados | Verificação com conta real; funil próprio nos eventos do site |
| Netlify Blobs como banco | Limites de consulta e migração difícil | Postgres para AVA; Blobs só para cache e arquivos pequenos |
| Operação por uma pessoa | Gargalo e falha sem substituto | Documentação, monitoramento e runbooks |
| LGPD (dados de alunos, leads, conversas) | Sanção e perda de confiança | Política de retenção completa, direitos do titular, registros de tratamento |

## 5. Custos recorrentes (valores a confirmar nas tabelas atuais)

Não tenho preços confirmados para todos os itens. Antes de decidir, cada linha precisa de cotação atual.

- **Netlify:** plano dos sites (portal, AVA, site), consumo de funções, banda e builds.
- **Banco Postgres gerenciado:** instância pequena, com backups automáticos.
- **Armazenamento de arquivos:** volume de PDFs e vídeos e tráfego de download.
- **Modelo de linguagem e embeddings (tutor):** custo por mensagem e por indexação. Depende do volume de alunos e do limite de uso.
- **Brevo:** plano pela quantidade de contatos e de e-mails transacionais.
- **WhatsApp (Meta):** custo por conversa, conforme o tipo e o país.
- **Kiwify:** taxa sobre cada venda, conforme o contrato.
- **Domínio e e-mail institucional.**

## 6. Decisões que preciso de você

1. **Identidade:** opção A (AVA dono do login, recomendada) ou opção B (portal dono do login)?
2. **Banco de dados:** Postgres gerenciado para o AVA (recomendado) ou continuar em Netlify Blobs?
3. **Gestão Acadêmica:** manter para graduação com identidade individual, migrar tudo para o AVA, ou desativar a senha compartilhada e decidir depois?
4. **Backup diário:** confirmar se o agendamento já está ativo em produção. Mantê-lo com política própria ou desativar até a revisão?
5. **Tutor:** provedor de modelo de linguagem e teto mensal de custo.
6. **Armazenamento de arquivos:** Netlify (limite de 5 MB por arquivo) ou armazenamento de objetos.
7. **Prioridade:** começar pela sala de estudos com um curso real, ou pelo painel administrativo?

## 7. O que já foi entregue nesta etapa de limpeza

- Política de retenção: `docs/politica-retencao.md`.
- Limpeza manual protegida e monitoramento: `POST` e `GET` em `/api/portal/admin/limpeza`.
- Testes de integridade: limpezas repetidas em datas futuras não alteram matrículas, eventos de pagamento, reembolsos, chargebacks, histórico nem a matrícula do AVA.
- Agendamento diário: **não ativado em produção.**
