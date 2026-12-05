# Identificação do aluno por RA

## Regras

- **RA** (Registro Acadêmico): 8 dígitos, único, emitido somente pelo servidor (`netlify/lib/ra.mjs`). É o identificador acadêmico principal.
- **CPF**: usado só para identificação civil, conferência e procedimentos administrativos. Não é senha nem identificador de login. Não aparece em URLs, logs, mensagens de erro ou telas públicas.
- **Identidade** (hash `chaveAluno(e-mail, CPF)`): é a chave interna que liga Gestão, compras (Kiwify), portal e AVA ao mesmo aluno. Cada identidade tem exatamente um RA.
- **RA sozinho não dá acesso.** O login exige código enviado ao e-mail cadastrado.

## Geração e validação

- Emissão: contador `contador` com `onlyIfMatch`; grava `ra/<RA>` com `onlyIfNew` e pula números ocupados. Corrida entre chamadas simultâneas é resolvida pelo índice `id/<hash>`: quem perde remove o que criou e devolve o RA vencedor.
- Mesma identidade → sempre o mesmo RA (idempotente).
- RA importado (migração) é preservado e reservado no contador; não é reemitido.
- Gestão: o servidor ignora o RA enviado pelo navegador. Um RA válido nunca muda em atualização.

## Fluxo de login

1. Aluno informa RA ou e-mail cadastrado (`POST /api/portal/codigo`).
2. Resposta é sempre a mesma, existindo ou não o aluno. Código só é enviado se houver matrícula ativa na loja de compras ou aluno com status "Ativo" na Gestão.
3. Código de 6 dígitos guardado apenas como HMAC; intervalo mínimo entre envios; limites por identificador e por IP.
4. `POST /api/portal/entrar` confere o código e abre sessão (`portal_sessao`, HttpOnly, Secure, SameSite=Strict).
5. Conta anterior ao RA (e-mail + CPF) ainda entra; ao entrar com sucesso recebe RA. É a única forma de transição, e pode ser removida depois que a migração for aplicada.

## Integração com o AVA

- O evento de matrícula enviado pelo portal carrega `ra` (opcional). O AVA valida o formato (422 se inválido), grava o RA na matrícula e cria o índice `ra/<RA>`.
- O mesmo RA associado a outro aluno gera 409 e nenhuma gravação parcial.
- Eventos sem RA continuam aceitos (compatibilidade).
- A assinatura HMAC `x-carimbo`/`x-assinatura` permanece obrigatória.

## Migração

Endpoint `POST /api/admin/migrar-ra` (apenas perfil com permissão `configurar`):

- `{"aplicar": false}` (padrão): simulação. Não grava nada.
- `{"aplicar": true}`: vincula RAs válidos existentes e emite RA para quem não tem. Registra a operação em `log/`.
- Conflitos (RA duplicado na Gestão; identidade que já tem outro RA) são apenas reportados. Nada é corrigido automaticamente.
- O relatório não contém CPF nem e-mail.

Ordem recomendada: rodar a simulação, revisar conflitos, corrigi-los manualmente na Gestão, aplicar a migração e só então avaliar a remoção do login legado.

## Riscos e pendências

- Login legado (e-mail + CPF) mantido por compatibilidade; decisão de remoção depende do usuário.
- Alunos da Gestão com status "Ativo" recebem acesso mesmo sem compra. Decisão a confirmar.
- `gestaoAtivaPorHash` percorre todos os alunos a cada login (custo O(n)).
- Alterar e-mail ou CPF de aluno na Gestão não reassocia a identidade.
- Matrícula (campo da Gestão) continua separada do RA.
- Compradores que nunca logaram desde a mudança só ganham RA no primeiro login legado.
- Módulos de histórico e declarações ainda não existem; o RA já está disponível para eles.
- Certificados guardam o RA internamente; a consulta pública não o expõe.
