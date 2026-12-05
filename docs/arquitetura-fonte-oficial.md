# Arquitetura proposta: AVA como fonte oficial

Status: proposta para aprovação. Nenhuma parte desta arquitetura foi implementada nesta etapa.

## Princípio

O **SGA-AVA é a fonte oficial de autenticação do aluno, matrículas, conteúdo e progresso.** O portal vira a vitrine pública e o ponto de compra. A **Gestão Acadêmica permanece separada**, mas com acesso individual e sem fonte de matrícula para cursos livres.

## Componentes

| Componente | Dono | Responsabilidade |
| --- | --- | --- |
| Site institucional (`walkerconsultoria.com.br`) | Site | Vitrine, landing, lead, bot |
| Kiwify | Terceiro | Checkout e pagamento. Envia avisos ao webhook |
| Webhook Kiwify | Site (função) | Valida a assinatura e encaminha a compra ao AVA |
| **SGA-AVA** | **AVA** | Login do aluno, matrículas, conteúdo, progresso, avaliações, certificados |
| Gestão Acadêmica | Site (`/sistema`) | Registros acadêmicos de graduação e pós (separada) |
| Netlify Identity | Terceiro | Contas individuais da equipe |

## Domínio único para o aluno

- `aluno.walkerconsultoria.com.br`.
- `/` e `/entrar`: vitrine do aluno e login.
- `/sala/*`: sala de estudos, servida pelo site do AVA por redirecionamento (`rewrite`) da Netlify. O cookie é o mesmo, porque o domínio é o mesmo.
- `/api/*`: API do AVA.

## Fluxo de compra e acesso

1. Aluno compra na Kiwify.
2. Kiwify envia o aviso ao webhook do site, que confere a assinatura e chama o AVA.
3. O AVA cria ou atualiza a matrícula (fonte oficial, idempotente, com a mesma assinatura já testada).
4. Aluno entra em `aluno.walkerconsultoria.com.br` com o código enviado ao e-mail. A autenticação é do AVA.
5. A sala lê matrícula, conteúdo e progresso **só do AVA**.

## Decisões de identidade

- **Login do aluno:** no AVA, com código por e-mail (o mesmo modelo testado hoje no portal). A sessão fica no servidor do AVA.
- **Equipe:** Netlify Identity, como já está, para Gestão Acadêmica, funil, WhatsApp e painel do AVA.
- **Portal:** deixa de ter login próprio. Passa a apenas redirecionar para `/entrar`.

## Gestão Acadêmica: separada, com acesso individual

- Fica separada do AVA nesta fase. Não recebe matrícula de cursos livres.
- Cursos livres são matriculados **somente** no AVA.
- Se for necessário refletir uma matrícula na Gestão, a direção é **AVA → Gestão**, nunca o contrário, e só por relatório. Isso evita divergência.
- Um relatório de reconciliação compara as duas bases e lista diferenças, sem alterar nenhuma.

## Riscos e pontos de atenção

- **Duas fontes de login de aluno** (portal e AVA) durante a migração. Durante a transição, o portal encaminha; não mantém dois logins.
- **Sessão do aluno no AVA** precisa de armazenamento próprio (ver documento de migração).
- **Webhook da Kiwify** continua no site. Se o AVA cair, a Kiwify reenvia (já testado).
- **Certificados** dependem de decisão sobre onde nascem (AVA ou Gestão). Pendente.

## Etapas

1. Aprovar o modelo (esta decisão).
2. Mover login e sessão do aluno para o AVA, mantendo o portal como redirecionamento.
3. Mover a sala de estudos para o AVA, sob `/sala/*`.
4. Reconciliação entre AVA e Gestão, em modo somente leitura.
5. Descontinuar o login do portal e a rota de matrícula no portal.
