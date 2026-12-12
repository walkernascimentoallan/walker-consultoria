# Homologação do Portal do Aluno

Status: **homologação**. Branches `portal-aluno` (portal) e `api-matriculas` (AVA). Sem merge na `main` e sem publicação em produção.

## 1. Netlify (site do portal, preview)

Ausência de status no GitHub para um commit não prova que o preview não existe: confira a aba *Deploys* do site na Netlify. Os passos abaixo são do site do portal; o AVA tem configuração própria (item 4).

1. Em *Site configuration → Build & deploy → Continuous deployment*, confirme que o repositório `walkernascimentoallan/walker-consultoria` está conectado.
2. Em *Branch deploys*, ative **Deploy previews** e **Branch deploys** para `portal-aluno`.
3. Em *Environment variables*, cadastre para o contexto **Deploy preview** (e **Branch deploy**):

| Variável | Valor |
| --- | --- |
| `KIWIFY_TOKEN` | token do webhook de homologação na Kiwify |
| `CERT_SALT` | texto longo e aleatório (não reutilizar o de produção) |
| `PORTAL_SEGREDO` | texto longo e aleatório |
| `PORTAL_ADMIN_SEGREDO` | texto longo e aleatório, só para o upload |
| `BREVO_API_KEY` | chave de API do Brevo (somente aqui) |
| `PORTAL_REMETENTE` | e-mail institucional verificado no Brevo |
| `AVA_URL` | URL do site do AVA (item 4) |
| `AVA_SEGREDO` | o mesmo valor de `PORTAL_AVA_SEGREDO` no AVA |

4. Sem essas variáveis, o build falha e lista os nomes que faltam. Isso é intencional.
5. A URL do preview aparece no painel da Netlify, na aba *Deploys*, depois que o build termina. Copie-a e me envie. Não presuma o formato da URL.

## 2. Brevo (e-mail)

1. Crie a caixa institucional, por exemplo `contato@walkerconsultoria.com.br`, no provedor de e-mail do domínio.
2. No Brevo, em *Senders, Domains & Dedicated IPs → Domains*, adicione `walkerconsultoria.com.br` e publique os registros DNS que o Brevo indicar (DKIM e, se pedido, DMARC) no provedor do domínio.
3. Em *Senders*, adicione o endereço e confirme a verificação.
4. Gere uma chave de API em *SMTP & API → API keys*. Cole-a só na variável `BREVO_API_KEY` da Netlify.
5. Me informe o endereço exato verificado. Não envie a chave.

## 3. Kiwify (eventos reais de homologação)

**Preparação**
1. Em *Webhooks*, crie um webhook com URL `https://<preview>/api/kiwify`. O token deve ser o mesmo de `KIWIFY_TOKEN`.
2. Gatilhos: `compra_aprovada`, `compra_recusada`, `compra_reembolsada`, `chargeback`. Inclua os gatilhos de assinatura somente se houver assinatura de teste.
3. Use um produto de teste ou o produto real em modo de teste, se a conta permitir.

**Roteiro**

| # | Evento | Como provocar | Resultado esperado no portal | O que me enviar |
| --- | --- | --- | --- | --- |
| 1 | Aprovação | compra de teste com pagamento aprovado | matrícula `ativa`; AVA `Cursando` | linha `kiwify-evento` do log |
| 2 | Recusa | compra com cartão recusado | nenhuma matrícula; tentativa registrada | linha `kiwify-evento` |
| 3 | Reembolso | reembolsar a compra do passo 1 | matrícula `bloqueada_reembolso`; AVA `Bloqueada`; download negado | linha `kiwify-evento` |
| 4 | Chargeback | só se a conta de teste permitir contestação | matrícula `bloqueada_chargeback`; download negado | linha `kiwify-evento` |
| 5 | Assinatura cancelada | só se houver assinatura de teste | registro do cancelamento; acesso à compra à vista inalterado | linha `kiwify-evento` |

**Como ver os logs:** Netlify → *Logs → Functions* → `kiwify-webhook`. Procure as linhas que começam com `kiwify-evento`. Elas vêm sem e-mail, CPF, nome ou endereço.

**Se o chargeback não puder ser simulado** em homologação, registre isso e valide esse caso com um aviso real de produção, depois da publicação.

## 4. AVA (implantação independente)

O AVA é um site separado, do repositório `walkernascimentoallan/sga-ava`, branch `api-matriculas`.

1. Crie um novo site na Netlify a partir desse repositório e branch.
2. Build: `netlify.toml` já define a verificação de `PORTAL_AVA_SEGREDO`, a pasta de funções e a sala (`publish = "sala"`).
3. Variáveis: `PORTAL_AVA_SEGREDO` (mesmo valor de `AVA_SEGREDO` do portal). Sem ela, o build falha e a API recusa todas as chamadas.
4. Armazenamento: o AVA usa Netlify Blobs, loja `ava-matriculas`. Não exige configuração extra.
5. Endpoint: `POST <url-do-ava>/api/matriculas`. Aceita apenas requisições assinadas (HMAC-SHA256 de `carimbo.corpo`, com janela de 5 minutos).
6. Depois, no portal, defina `AVA_URL` com essa URL.

Testes em memória usaram o handler real do AVA. A integração entre dois sites publicados só fica comprovada depois do passo 6 e de um aviso de teste da Kiwify.

## 5. Upload dos PDFs

    curl -X PUT \
      -H "Authorization: Bearer $PORTAL_ADMIN_SEGREDO" \
      -H "Content-Type: application/pdf" \
      --data-binary @apostila.pdf \
      "https://<preview>/api/portal/admin/material?curso=novo-marco&arquivo=novo-marco-apostila.pdf"

- Limite: 5 MB por arquivo. A Netlify limita o corpo das funções síncronas a cerca de 6 MB. Arquivos maiores precisam de outro caminho.
- O nome deve constar no catálogo do curso (`netlify/portal/catalogo.json`). Conteúdo que não é PDF é recusado.
- Não há URL pública. O PDF só sai pela função `portal-material`, com sessão e matrícula ativa.

## 6. Revisão de segurança

| Item | Situação |
| --- | --- |
| Assinatura do webhook | HMAC-SHA1 do corpo cru, comparação em tempo constante (documentado pela Kiwify) |
| Assinatura entre portal e AVA | HMAC-SHA256 com carimbo e janela de 5 min; sem segredo, recusa tudo |
| Duplicidade de eventos | Marcador por hash do corpo, gravado só depois de matrícula e AVA confirmados; reenvio é seguro |
| Sessão | Cookie com identificador aleatório assinado; o registro fica no servidor (loja `sessoes`, chave com hash). `HttpOnly`, `Secure`, `SameSite=Strict`, `Path=/api/portal`, 8 horas |
| Logout | `DELETE /api/portal/sessao` revoga o registro no servidor; o cookie copiado deixa de valer na hora (testado) |
| Sessão após reembolso/chargeback | O acesso a materiais é recalculado a cada download; a sessão sozinha não libera nada (testado) |
| Dados pessoais | Armazenamento guarda hash; logs e históricos sem e-mail, CPF, nome ou endereço (testado) |
| Código de acesso | Uso único, 10 minutos, 5 tentativas, resposta igual para quem comprou ou não |
| Limites de envio | Por IP (5 pedidos em 15 min), por e-mail (3 pedidos em 1 h, com CPFs diferentes) e intervalo mínimo de 60 s por aluno (testados) |
| Limite de entrada | Por IP (10 em 15 min), por e-mail (20 em 15 min) e 5 erros por código (testados) |
| Downloads | Sem URL pública; exige sessão, matrícula ativa e nome previsto no catálogo (testado) |
| Segredos | Build bloqueia se faltar qualquer um dos obrigatórios |

**Riscos residuais**
- **Limpeza.** A função `portal-limpeza` roda todo dia (agendamento `@daily`) e remove sessões expiradas ou revogadas há mais de 24 h, pedidos de código e contadores de limite antigos. Ela não toca em eventos, acessos nem histórico. Deixa um resumo com contagens em `auditoria/limpeza/`. Pela documentação da Netlify, agendamentos rodam só no deploy de produção: no preview, a limpeza só pode ser verificada pelos testes.
- **Limite por IP sem cabeçalho.** Se a Netlify não enviar `x-nf-client-connection-ip`, todas as requisições desconhecidas dividem um único contador. Na Netlify isso não ocorre, mas vale conferir no preview.
- **Limite por e-mail não impede tudo.** Quem conhece o e-mail de um aluno ainda pode gerar até três envios por hora. A resposta não revela nada, mas o incômodo é limitado, não zero.
- **Tempo de resposta diferente.** Quem comprou recebe o e-mail e a resposta demora um pouco mais. O conteúdo da resposta é o mesmo.
- **Algoritmo da Kiwify.** A assinatura é HMAC-SHA1, que é o que a Kiwify usa. Não há alternativa do nosso lado.

## 7. Limpeza, retenção e monitoramento (homologação)

- Política completa: `docs/politica-retencao.md`.
- Execução manual, protegida, sem depender do agendamento:
  ```
  curl -X POST "https://<preview>/api/portal/admin/limpeza?simular=1" -H "Authorization: Bearer $PORTAL_ADMIN_SEGREDO"
  curl -X POST "https://<preview>/api/portal/admin/limpeza" -H "Authorization: Bearer $PORTAL_ADMIN_SEGREDO"
  curl "https://<preview>/api/portal/admin/limpeza" -H "Authorization: Bearer $PORTAL_ADMIN_SEGREDO"
  ```
- Agendamento diário (`portal-limpeza`): **não ativado em produção**. Só ativar com autorização expressa.
- Cada execução registra data, duração, contagens e falhas, sem dados pessoais.

## 8. Gestão Acadêmica: acesso individual e cópias cifradas (fase de segurança)

- Detalhes em `docs/gestao-seguranca.md` e `docs/backup-auditoria.md`.
- Variáveis novas: `BACKUP_CHAVE` (obrigatória para o backup gravar) e `GESTAO_EXCLUSAO_TOTAL` (deve ficar **ausente**; só habilitar durante a operação autorizada).
- Variáveis a **remover** no Netlify: `ACESSO_TEMPORARIO` e `LEADS_TOKEN`.
- Gerar a chave: `openssl rand -hex 32`. Guardar fora do repositório.

## 9. Bloco 1 (12/12/2026): contenção incorporada e cópias cifradas

- A branch `portal-aluno-fase1` contém a contenção publicada em produção em 07/12 (`2fa6e0f`).
- `BACKUP_ATIVO`: só com o valor `sim` a rotina de backup grava e a leitura (`acao=backup`) funciona. Sem a variável, o comportamento é o de produção hoje: tudo suspenso (410). Não cadastrar em produção sem autorização expressa.
- Com `BACKUP_ATIVO=sim`, cópias novas ficam em `backups/cifrado/diario/<dia>`, cifradas (AES-256-GCM, chave em `BACKUP_CHAVE`), sem sobrescrever. A retenção (30 cópias) atua só nesse prefixo.
- As 5 cópias antigas sem cifra, na raiz da loja `backups`, não são lidas, listadas pela API nem apagadas.
- Correções de 08/12: `26405c9` (sessão de acesso temporário sem permissões) não se aplica, porque o acesso temporário foi removido desta branch; `9ebf7ef` (cópias cifradas em `cifrado/diario/`, sem sobrescrever, sem tocar nas antigas) foi reimplementada aqui com testes. Os commits originais não estão no GitHub.
- Testes do portal: precisam do AVA (`sga-ava`, branch `ava-fase1` ou `api-matriculas`) numa pasta irmã ou em `SGA_AVA_DIR`.

## 10. Comunicação (12/12/2026)

- Comunicados: a equipe publica no painel `/gestao-portal/` (perfis que gravam na Gestão). O aluno vê na aba Avisos os comunicados gerais e os dos próprios cursos.
- Suporte: o aluno abre chamados na aba Suporte (limite de 5 por hora); a equipe responde no painel.
- Variáveis opcionais (sem elas, nada é enviado por e-mail e o resto funciona): `SUPORTE_EMAIL` recebe aviso de chamado novo; `ALERTA_EMAIL` recebe aviso de falha no processamento de compra. Os avisos não levam CPF nem e-mail de aluno.
- Indicadores de uso (30 dias): entradas no portal, downloads, provas enviadas, documentos emitidos e chamados aguardando.
