# Identificação do aluno por RA

A estrutura de pessoa, matrícula e histórico está em `docs/arquitetura-cadastro.md`.

Esta versão cobre a segunda revisão da identificação por RA. Nenhuma migração real foi executada.

## Regras

- **RA**: 8 dígitos, único, emitido só pelo servidor (`netlify/lib/ra.mjs`). É o identificador acadêmico principal.
- **CPF**: só para identificação civil e procedimentos administrativos. Não é senha nem login. Não aparece em URLs, logs, mensagens de erro ou telas públicas. No índice de CPF ele entra só como HMAC.
- **Identidade** (hash de e-mail + CPF): liga Gestão, compras, portal e AVA ao mesmo aluno. Cada identidade tem um RA.
- **Um aluno, várias matrículas**: as matrículas (do portal e da Gestão) carregam o RA do aluno. Um aluno com dois cursos tem o mesmo RA em todas elas.
- **RA sozinho não dá acesso.** O login exige código enviado ao e-mail cadastrado.

## Acesso a conteúdo: duas origens separadas

| Origem | Como libera | Módulo |
|---|---|---|
| Curso livre | Compra aprovada na Kiwify (matrícula ativa no portal) | `portal-lib.mjs` |
| Graduação / pós | Cadastro na Gestão **Ativo** + curso de nível Graduação ou Pós-graduação + pelo menos uma matrícula **Cursando** ou **Progressão Parcial** | `vinculo-academico.mjs` |

Cadastro "Ativo" sem matrícula, ou em curso livre, não libera o portal. A sessão informa as duas origens em `acessos: {cursosLivres, graduacao}`.

## Índice de acesso à graduação

- Loja `sistema`, prefixo `indice/`. Derivado dos cadastros; pode ser reconstruído.
- `indice/aluno/<id>` = {hash, elegivel}; `indice/hash/<hash>` = {alunoIds}.
- Atualizado a cada gravação de aluno, matrícula ou curso (`dados.mjs`).
- `indice/pronto` só existe depois da reconstrução inicial (migração). Enquanto não existir, a consulta faz a varredura completa: mais lenta, mesmo resultado (coberto por teste).
- Custo: cada gravação de matrícula relê as matrículas do aluno. Adequado ao volume atual. Se o número de matrículas crescer muito, o próximo passo é um contador por aluno.

## Geração e validação do RA

- Sequência `contador` com escrita condicional; `ra/<RA>` com `onlyIfNew`; números ocupados são pulados.
- Corrida entre emissões simultâneas é resolvida por `id/<hash>`.
- Mesma identidade → sempre o mesmo RA.
- A compra só emite RA quando é aprovada. Recusa, estorno e assinatura apenas consultam o RA existente.
- Gestão ignora o RA enviado pelo navegador e não troca um RA válido.

## Login

1. `POST /api/portal/codigo` com RA ou e-mail. A resposta é sempre a mesma.
2. O código só é enviado se houver acesso ativo (compra ou vínculo de graduação).
3. Código de 6 dígitos guardado só como HMAC; intervalo mínimo entre envios; limites por identificador e por IP.
4. `POST /api/portal/entrar` confere o código e abre a sessão (HttpOnly, Secure, SameSite=Strict).
5. Acesso anterior (e-mail + CPF): ainda funciona. Cada login bem-sucedido registra o uso em `identidades/legado/<hash>`, sem dados pessoais, e atribui o RA se o aluno ainda não tiver um.

## Alteração cadastral de e-mail ou CPF

Endpoint `POST /api/admin/alterar-identidade` (permissão `configurar`), em duas etapas:

1. `{ra, novoEmail, novoCpf, etapa:"planejar"}`: valida, mostra o plano e envia um código ao **e-mail atual** e outro ao **novo e-mail**.
2. `{..., etapa:"aplicar", codigoAtual, codigoNovo}`: confere os dois códigos e aplica.

Recusas antes de qualquer gravação:
- `identidade-existente`: os novos dados já pertencem a outra identidade (nunca criar segunda identidade).
- `email-em-uso` / `cpf-em-uso`: o novo e-mail ou CPF está ligado a outro cadastro.
- `sem-mudanca`, `ra-inexistente`, `dados-invalidos`.

Bloqueios (o plano mostra, a aplicação recusa):
- `exige-realocacao-ava`: o aluno tem matrícula no portal. A realocação no AVA ainda não existe.
- `exige-revisao-certificados`: há certificado emitido para a identidade.

Efeitos da aplicação: RA mantido e apontando para a identidade nova; índices de e-mail e CPF trocados; identidade antiga marcada como movida (sessões antigas deixam de valer); cadastros da Gestão atualizados; registro de auditoria sem CPF nem e-mail.

Os passos não são atômicos. Se houver falha no meio, o registro em `log/` permite revisão manual.

## Relatório de dependência

`GET /api/admin/relatorio-identidade` (permissão `configurar`). Só contagens:
- identidades com RA; duplicidades de e-mail e de CPF;
- contas que usaram o acesso anterior (30 e 90 dias);
- compradores sem RA; matrículas sem RA (portal e Gestão);
- alunos da Gestão sem RA;
- `condicoesParaRetirarAcessoAnterior`: indicativo técnico. A retirada depende de decisão e autorização.

## Migração (não executada)

`POST /api/admin/migrar-ra`:
- `{"aplicar": false}` (padrão): simula. Não grava nada.
- `{"aplicar": true}`: exige autorização expressa. Vincula RAs válidos existentes, emite RA para quem não tem, preenche o RA nas matrículas, reconstrói o índice, marca `indice/pronto` e registra o log.

Regra de conflito corrigida nesta revisão: o mesmo RA em dois cadastros da Gestão é normal quando é a mesma pessoa (um cadastro por curso). Conflito é RA usado por pessoas diferentes.

Ordem recomendada: simular; revisar conflitos e corrigi-los manualmente na Gestão; ler o relatório de dependência; só então aplicar, com autorização.

## Riscos e pendências

- Acesso anterior (e-mail + CPF) mantido. A retirada depende do relatório e de decisão expressa.
- Realocação no AVA e nos certificados não existe. Alunos com matrícula no portal ou certificado não podem ter a alteração aplicada automaticamente.
- Compras feitas antes desta versão não têm índice de CPF: a detecção de duplicidade por CPF cobre só o que foi indexado. A migração indexa os cadastros da Gestão.
- A alteração não é atômica (ver acima).
- Um código correto é consumido mesmo que o outro esteja errado. Nesse caso, peça novos códigos.
- Intervalo entre envios de código é gravado mesmo sem acesso (comportamento existente, mantido).
- A tela do portal não mostra conteúdo de graduação: o `acessos.graduacao` já chega na sessão, mas não há conteúdo de graduação para exibir.
- O modelo de dados da Gestão ainda tem um cadastro de aluno por curso. Unificar em uma pessoa com várias matrículas é uma evolução separada; hoje o RA é o que reúne esses cadastros.
