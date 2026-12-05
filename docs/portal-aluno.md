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
| `netlify/functions/portal-sessao.mjs` | `GET /api/portal/sessao` lista os cursos; `DELETE` encerra a sessão |
| `netlify/functions/portal-material.mjs` | `GET /api/portal/material?curso=&id=`: entrega o PDF só com matrícula ativa |
| `static/aluno/index.html` | Página de login e painel do aluno |
| `tests/portal.test.mjs` | 21 testes funcionais dos cenários da lista de aceitação |
| `tests/portal-seguranca.test.mjs` | 13 testes de segurança (assinatura, sessão, downloads, códigos, dados pessoais) |

## Fluxo

1. A Kiwify envia o aviso para `/api/kiwify?signature=...`. A assinatura HMAC é conferida.
2. O webhook identifica o curso do portal pelo nome do produto e grava a matrícula na loja `portal`, com a chave `matriculas/<hash>/<curso>`. O hash vem de e-mail + CPF + sal. Nem o CPF nem o e-mail ficam gravados em texto.
3. Cada aviso é gravado como `eventos/<hash do corpo>` depois de aplicado. Um reenvio com o mesmo corpo não altera nada. Se a gravação falhar no meio, o webhook devolve 500 e a Kiwify reenvia.
4. O aluno informa e-mail e CPF. Se houver matrícula ativa, recebe um código de 6 dígitos por e-mail. Vale por 10 minutos, aceita 5 tentativas e só pode ser usado uma vez.
5. Com o código certo, o servidor grava um cookie `portal_sessao` assinado, `HttpOnly`, `Secure`, `SameSite=Strict`, válido por 8 horas e restrito a `/api/portal`.
6. Cada download confere a sessão, a matrícula ativa no curso e se o material existe no catálogo.

## Testes

    node --test tests/portal.test.mjs tests/portal-seguranca.test.mjs

(Este Node não aceita a pasta como argumento: liste os arquivos.)

## Eventos da Kiwify (documentação oficial)

Fonte: https://docs.kiwify.com.br/api-reference/webhooks/receiving.md

- Envio: `POST` com JSON, parâmetro `signature` na URL (HMAC-SHA1 hex do corpo cru, chave = token do webhook). O código já valida assim.
- Tipo: campo `webhook_event_type`. Valores usados: `order_approved`, `order_refunded`, `chargeback`, `order_rejected`. Eventos `subscription_*`, `billet_created` e `pix_created` não mudam matrícula de curso à vista.
- Status do pedido: `order_status` com `paid`, `refunded`, `chargedback`, `refused`, `waiting_payment`.
- **Não confirmado pela documentação pública:** os nomes `Customer` (e-mail e CPF) e `Product` (`product_name`, `product_id`) usados no código. Confirme com um aviso real de homologação.

## Integração com o AVA (branch `api-matriculas` em `sga-ava`)

- O portal chama `POST /api/matriculas` no AVA a cada mudança de matrícula, com a variável `AVA_URL` (endereço do site do AVA) e o segredo compartilhado `AVA_SEGREDO`.
- O AVA confere `x-assinatura` (HMAC-SHA256 de `carimbo.corpo`, `carimbo` em milissegundos, janela de 5 minutos) com `PORTAL_AVA_SEGREDO`. O segredo do AVA e o do portal têm que ser o mesmo valor; a variável muda de nome em cada lado.
- O AVA guarda uma matrícula por aluno e curso, com a chave do aluno em hash. Reenvio do mesmo estado não grava nada.
- Cursos sem vídeo: 4 módulos, sem videoaulas. Curso de planejamento: 4 módulos, 1 videoaula por módulo.
- **Premissa assumida:** você não respondeu a pergunta sobre a estrutura dos cursos sem vídeo. Usei 4 módulos, como o curso de planejamento. Se preferir 1 módulo, é uma troca em `CURSOS_AVA`.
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

- **Logout:** a sessão é um cookie assinado. Limpar o cookie no navegador encerra o acesso, mas uma cópia do cookie vale até 8 horas. Revogação exige armazenar sessões no servidor.
- **Limite de tentativas:** aproximado, sem transação.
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

- **Integração com o SGA-AVA:** não foi feita. O AVA não tem endpoint para receber matrícula de fora, e o modelo de módulos prevê quatro videoaulas. O portal guarda a matrícula por conta própria.
- **Upload dos PDFs:** falta a ferramenta para carregar os materiais.
- **Envio de e-mail:** a chamada à API do Brevo segue a documentação pública, mas não foi testada com chave real.
- **Campos do cliente e do produto:** `Customer` (e-mail, CPF) e `Product` não estão na documentação pública. Confirme com um aviso real de homologação.
- **Chave de hash:** `CERT_SALT` não está definida no código como segredo; sem ela, o sal é um valor público do repositório. Defina `CERT_SALT` na Netlify antes de publicar.
- **Limite de tentativas:** o contador é aproximado, sem transação. Serve para frear abuso, não para contar com exatidão.
- **Segurança:** CPF não é segredo forte. A segunda etapa, o código enviado ao e-mail, é que protege a conta. Se alguém souber o e-mail e o CPF, recebe o código no e-mail do próprio aluno.
- **Revisão de LGPD:** o texto da política de privacidade ainda precisa ser atualizado para citar o portal. Precisa de parecer jurídico.
- **Revisão visual:** a página não foi vista no navegador nem no celular.
