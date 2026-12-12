# Portal do Aluno: instalação, publicação e rollback

Estado: **protótipo em homologação local.** Não publicado. Branch: `portal-aluno` (a `main` não foi alterada).

## O que existe

| Arquivo | Função |
| --- | --- |
| `netlify/lib/portal-lib.mjs` | Regras: matrícula por compra, idempotência, bloqueios, código por e-mail, sessão e permissão de download |
| `netlify/lib/portal-email.mjs` | Envio do código pelo Brevo |
| `netlify/lib/portal-http.mjs` | Resposta JSON com cookies |
| `netlify/portal/catalogo.json` | Cursos do portal, produto da Kiwify e materiais (sem arquivos públicos) |
| `netlify/functions/kiwify-webhook.mjs` | Webhook existente, agora também atualiza a matrícula do portal |
| `netlify/functions/portal-codigo.mjs` | `POST /api/portal/codigo`: envia o código se houver compra ativa |
| `netlify/functions/portal-entrar.mjs` | `POST /api/portal/entrar`: confere o código e abre a sessão |
| `netlify/functions/portal-sessao.mjs` | `GET /api/portal/sessao` lista os cursos; `DELETE` encerra a sessão (revoga no servidor) |
| `netlify/functions/portal-limpeza.mjs` | Agendamento diário: remove sessões expiradas ou revogadas há mais de 24 h, pedidos de código e contadores de limite antigos |
| `netlify/functions/portal-admin-limpeza.mjs` | Limpeza manual protegida (`POST`, com `?simular=1`) e monitoramento (`GET`) |
| `docs/politica-retencao.md` | Política de retenção, prazos, justificativas e pendências jurídicas |
| `netlify/functions/portal-material.mjs` | `GET /api/portal/material?curso=&id=`: entrega o PDF só com matrícula ativa |
| `static/aluno/index.html` | Página de login e painel do aluno |
| `tests/portal.test.mjs` | 28 testes funcionais, incluindo sessão revogável e intervalo de código |
| `tests/portal-seguranca.test.mjs` | 13 testes de segurança (assinatura, sessão, downloads, códigos, dados pessoais) |
| `tests/http/fluxo.test.mjs` | 50 testes HTTP com os handlers reais: webhook, login, logout, limites, downloads, limpeza |

## Fluxo

1. A Kiwify envia o aviso para `/api/kiwify?signature=...`. A assinatura HMAC é conferida.
2. O webhook identifica o curso do portal pelo nome do produto e grava a matrícula na loja `portal`, com a chave `matriculas/<hash>/<curso>`. O hash vem de e-mail + CPF + sal. Nem o CPF nem o e-mail ficam gravados em texto.
3. Cada aviso é gravado como `eventos/<hash do corpo>` depois de aplicado. Um reenvio com o mesmo corpo não altera nada. Se a gravação falhar no meio, o webhook devolve 500 e a Kiwify reenvia.
4. O aluno informa e-mail e CPF. Se houver matrícula ativa, recebe um código de 6 dígitos por e-mail. Vale por 10 minutos, aceita 5 tentativas e só pode ser usado uma vez.
5. Com o código certo, o servidor grava um cookie `portal_sessao` assinado, `HttpOnly`, `Secure`, `SameSite=Strict`, válido por 8 horas e restrito a `/api/portal`.
6. Cada download confere a sessão, a matrícula ativa no curso e se o material existe no catálogo.
7. Uma vez por dia (quando ativada em produção), a limpeza remove sessões, códigos, contadores e acessos antigos conforme `docs/politica-retencao.md`. Matrículas, pagamentos, reembolsos, chargebacks e histórico não são apagados automaticamente. Cada execução fica registrada em `auditoria/limpeza/`, sem dados pessoais.

**Retenção:** sessões somem 24 h após expirarem ou serem revogadas, e a revogação continua valendo porque sessão sem registro é recusada. Acessos a materiais somem após 180 dias. Eventos e histórico de pagamento têm prazo de 5 anos, sem exclusão automática até o parecer jurídico e contábil.

## Testes

    node --test tests/portal.test.mjs tests/portal-seguranca.test.mjs tests/http/fluxo.test.mjs

(Este Node não aceita a pasta como argumento: liste os arquivos.)

## Eventos da Kiwify (documentação oficial)

Fontes: `docs.kiwify.com.br/api-reference/webhooks/receiving.md` e `subscription-events.md`.

| Evento (`webhook_event_type`) | `order_status` | Tratamento no portal |
| --- | --- | --- |
| `order_approved` | `paid` | Libera a matrícula e envia `Cursando` ao AVA |
| `order_rejected` (gatilho `compra_recusada`) | `refused` | Não libera. Registra a tentativa no histórico do aluno. Não altera matrícula existente de outro pedido |
| `order_refunded` (gatilho `compra_reembolsada`) | `refunded` | Bloqueia o acesso e envia `Bloqueada` ao AVA. Registra o evento |
| `chargeback` | `chargedback` | Bloqueia o acesso e envia `Bloqueada` ao AVA. Registra o evento |
| `subscription_canceled` | (order_status da assinatura) | Registra o cancelamento da recorrência. **Não bloqueia nem presume reembolso** |
| `subscription_late`, `subscription_renewed` | — | Registra o evento |

- **Cancelamento de compra avulsa:** a documentação não descreve esse caso. Não existe evento fictício para ele. Só há `compra_recusada` (recusa) e `subscription_canceled` (assinatura).
- **Motivo da recusa:** a documentação só cita `card_rejection_reason` no payload de `subscription_late`. Para compra recusada não há campo documentado. O histórico guarda o payload sem dados pessoais, para conferir o que chega de fato.
- **Campos `Customer` e `Product`:** não aparecem na documentação pública. Estão confirmados apenas pelos logs de homologação.
- **Histórico:** cada evento de cada aluno e curso fica em `historico-eventos/<hash>/<curso>/`. A matrícula mantém também o próprio histórico de mudanças.
- **Assinatura:** o portal não vende assinatura. O tratamento acima existe para não confundir esses avisos com compra à vista.
- Autenticação: `signature` (HMAC-SHA1 do corpo cru, com o token) — confirmada na documentação.

## Integração com o AVA (branch `api-matriculas` em `sga-ava`)

- O portal chama `POST /api/matriculas` no AVA a cada mudança de matrícula, com a variável `AVA_URL` (endereço do site do AVA) e o segredo compartilhado `AVA_SEGREDO`.
- O AVA confere `x-assinatura` (HMAC-SHA256 de `carimbo.corpo`, `carimbo` em milissegundos, janela de 5 minutos) com `PORTAL_AVA_SEGREDO`. O segredo do AVA e o do portal têm que ser o mesmo valor; a variável muda de nome em cada lado.
- O AVA guarda uma matrícula por aluno e curso, com a chave do aluno em hash. Reenvio do mesmo estado não grava nada.
- Estrutura padrão: 4 módulos e nenhuma videoaula (`ESTRUTURA_PADRAO`). Cada curso pode informar sua própria quantidade de módulos (1 a 12) e de videoaulas por módulo (0 a 10) em `CURSOS_AVA`; valores fora desses limites impedem o carregamento do AVA.
- Cursos sem vídeo usam a estrutura padrão. O curso de planejamento usa 4 módulos com 1 videoaula por módulo.
- Se o AVA falhar, o webhook devolve 500, o marcador do evento não é gravado e a Kiwify reenvia.
- **Ponta a ponta verificada:** portal e AVA assinam e conferem a mesma mensagem; envio correto gera matrícula; reenvio não altera nada; reembolso bloqueia; segredo errado é recusado com 401.
- Variáveis novas: `AVA_URL` e `AVA_SEGREDO` no portal; `PORTAL_AVA_SEGREDO` no AVA.

## Homologação (preview deploy, sem produção)

- Testes: `npm test` roda 63 testes (funcionais, segurança e HTTP com os handlers reais, incluindo o AVA). O HTTP usa um Blobs em memória e não toca a Netlify de verdade.
- O build verifica os segredos antes de publicar (`scripts/verificar-ambiente.mjs`). Sem qualquer um dos oito segredos obrigatórios, o build falha e lista os nomes (não os valores).
- Cada aviso da Kiwify é registrado nos logs da Netlify sem e-mail, CPF, nome ou endereço (`kiwify-evento {...}`).

### Upload dos PDFs (responsável)

    curl -X PUT \
      -H "Authorization: Bearer $PORTAL_ADMIN_SEGREDO" \
      -H "Content-Type: application/pdf" \
      --data-binary @apostila.pdf \
      "https://<site>/api/portal/admin/material?curso=novo-marco&arquivo=novo-marco-apostila.pdf"

- Limite de 5 MB por arquivo (a Netlify limita o corpo das funções síncronas a cerca de 6 MB). Apostilas maiores precisam de outro caminho, a definir.
- O nome do arquivo precisa constar no `catalogo.json` do curso. Conteúdo que não começa com `%PDF-` é recusado.

### Ponta a ponta verificada em testes

- Compra → matrícula no portal → matrícula no AVA (`Cursando`).
- Reembolso → bloqueio no portal e no AVA (`Bloqueada`).
- Download: com matrícula, o PDF completo é entregue como anexo. Sem matrícula ou sem sessão, é negado. Material fora do catálogo, 404.
- Código: resposta igual para quem comprou e para quem não comprou. Só quem comprou recebe e-mail. Código reutilizado ou depois de 5 erros não funciona.

### Limitações conhecidas

- **Logout:** o logout revoga o registro da sessão no servidor (loja `sessoes`). Uma cópia do cookie deixa de valer no momento do logout.
- **Limites de envio e entrada:** são contadores aproximados, sem transação. Servem para frear abuso, não para contar com exatidão. Pedidos de código são limitados por IP, por e-mail (3 por hora) e por aluno (intervalo de 60 s).
- **Testes não cobrem:** a entrega real de e-mail pelo Brevo, a Netlify de verdade e o formato real dos avisos da Kiwify (`Customer` e `Product`).

## Checklist de publicação (ainda não autorizada)

- [x] Testes do portal: 63 passando (funcionais, segurança e HTTP com handlers reais)
- [x] Testes do AVA: 14 preexistentes + 9 novos passando
- [x] Integração portal → AVA verificada com envio real assinado (simulado em memória)
- [ ] Brevo: remetente institucional verificado e `BREVO_API_KEY` configurada (confirmação sua)
- [ ] Kiwify: notificações reais de homologação (compra, reembolso, chargeback, recusa) registradas e comparadas com o código
- [ ] Campos `Customer` (e-mail, CPF) e `Product` confirmados nos avisos reais
- [ ] Variáveis na Netlify: `PORTAL_SEGREDO`, `CERT_SALT`, `BREVO_API_KEY`, `PORTAL_REMETENTE`, `AVA_URL`, `AVA_SEGREDO` (portal) e `PORTAL_AVA_SEGREDO` (AVA)
- [ ] Site do AVA publicado (outra Netlify) com o mesmo segredo
- [x] Upload protegido dos PDFs (`PUT /api/portal/admin/material`), com validação e controle por matrícula
- [ ] DNS e roteamento de `aluno.walkerconsultoria.com.br`
- [ ] Página `/aluno` vista no navegador e no celular
- [ ] Parecer jurídico sobre a política de privacidade e o texto do portal

## Regras de bloqueio (decisões a confirmar)

- **Compra aprovada:** ativa a matrícula. Se o mesmo pedido já foi reembolsado ou teve chargeback, continua bloqueado.
- **Reembolso ou chargeback do pedido que deu acesso:** bloqueia o acesso. Estorno de pedido antigo não mexe em compra nova.
- **Cancelamento ou recusa:** marca como cancelada, sem acesso. Aprovação posterior do mesmo pedido reativa.
- **Histórico:** cada mudança é anotada, com até 50 registros por matrícula.

## Variáveis de ambiente (Netlify)

| Variável | Uso | Situação |
| --- | --- | --- |
| `KIWIFY_TOKEN` | Assinatura do webhook | já existente |
| `PORTAL_SEGREDO` | Assina sessões e códigos (use um valor longo e aleatório) | **nova, obrigatória** |
| `BREVO_API_KEY` | Envio de e-mails transacionais | **nova**; a conta Brevo gratuita precisa de chave de API |
| `PORTAL_REMETENTE` | E-mail remetente, já verificado no Brevo | **nova**; não foi definido aqui |

Sem `PORTAL_SEGREDO`, as rotas do portal respondem 503. Sem `BREVO_API_KEY` ou `PORTAL_REMETENTE`, a compra é registrada, mas o código não é enviado. A falha é registrada no log.

## Publicação (passo a passo, depois de autorização)

1. Revisar a branch `portal-aluno` e fazer o merge na `main`. Só depois da autorização.
2. Configurar as três variáveis acima no painel da Netlify.
3. DNS: criar um registro `CNAME` para `aluno.walkerconsultoria.com.br` apontando para o site da Netlify, e adicionar o domínio em *Domain management*.
4. Roteamento do subdomínio. Adicionar ao `netlify.toml`, **somente depois do DNS estar ativo**, as regras abaixo. Não foram testadas:

```toml
[[redirects]]
  from = "https://aluno.walkerconsultoria.com.br/api/*"
  to = "/api/:splat"
  status = 200

[[redirects]]
  from = "https://aluno.walkerconsultoria.com.br/*"
  to = "/aluno/:splat"
  status = 200
```

5. Carregar os PDFs de cada curso na loja `materiais`, com a chave `<curso>/<arquivo>` (exemplo: `novo-marco/novo-marco-apostila.pdf`). **Ainda não existe ferramenta para isso.** Até lá, os downloads respondem "arquivo ainda não disponível".
6. Testar com uma compra simulada na Kiwify (modo de teste), antes de qualquer venda real.

## Rollback

- **Código:** `git revert` do merge na `main`, ou publicar o commit anterior pela Netlify (*Deploys → Publish deploy*).
- **Webhook:** o trecho do portal fica isolado em um bloco `try`. Para desligar só o portal, remova `PORTAL_SEGREDO`. O webhook de certificados continua funcionando.
- **Dados:** a loja `portal` não é apagada no rollback. Matrículas gravadas continuam lá.
- **Acesso:** para bloquear todos os alunos de uma vez, apague `PORTAL_SEGREDO` e troque o valor. Todas as sessões deixam de ser válidas.

## O que ainda não está pronto

- **Integração com o SGA-AVA:** o código existe nas duas branches (`POST /api/matriculas` no AVA e o envio pelo portal), testado em memória com o handler real. Falta a implantação do AVA como site separado e um teste entre dois sites publicados.
- **Upload dos PDFs:** a função `portal-admin-material` existe e está testada. Falta o procedimento de uso pelo responsável, que consta em `docs/homologacao.md`, seção 5.
- **Envio de e-mail:** a chamada à API do Brevo segue a documentação pública, mas não foi testada com chave real.
- **Campos do cliente e do produto:** `Customer` (e-mail, CPF) e `Product` não estão na documentação pública. Confirme com um aviso real de homologação.
- **Chave de hash:** `CERT_SALT` não está definida no código como segredo; sem ela, o sal é um valor público do repositório. Defina `CERT_SALT` na Netlify antes de publicar.
- **Limites de tentativas:** os contadores são aproximados, sem transação. Servem para frear abuso, não para contar com exatidão.
- **Segurança:** CPF não é segredo forte. A segunda etapa, o código enviado ao e-mail, é que protege a conta. Se alguém souber o e-mail e o CPF, recebe o código no e-mail do próprio aluno.
- **Revisão de LGPD:** o texto da política de privacidade ainda precisa ser atualizado para citar o portal. Precisa de parecer jurídico.
- **Revisão visual:** a página não foi vista no navegador nem no celular.

## Provas (Bloco 4, branch `portal-provas`)

- Regras de sorteio e correção vêm do sga-ava (`src/prova.mjs`), copiadas para `netlify/lib/sga-ava/` com registro de origem e hash em `ORIGEM.json`. Para atualizar: `SGA_AVA_DIR=<pasta do sga-ava> node scripts/sincronizar-sga-ava.mjs`. O teste de sincronia falha se a cópia for editada à mão ou se o sga-ava mudar sem nova sincronização.
- Banco de questões e configuração: `PUT /api/portal/admin/questoes?curso=&disciplina=` com `Authorization: Bearer $PORTAL_ADMIN_SEGREDO`. `GET` na mesma rota mostra o resumo por dificuldade e se a prova está pronta.
- Padrão: 10 questões (4 fáceis, 4 intermediárias, 2 difíceis), 60 minutos, 3 tentativas, nota máxima 6. Configurável por disciplina.
- Aluno: `GET /api/portal/provas` lista as provas das disciplinas em curso; `POST` com `acao` = `iniciar`, `responder` ou `enviar`. O gabarito não sai do servidor. O tempo é o do servidor. Retomar não gasta tentativa. Envio idempotente.
- A nota da prova fica na loja `provas`. A nota final da disciplina continua sendo lançada na Gestão (prova 6 + simulação 4).
