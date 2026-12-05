# Gestão Acadêmica: acesso individual, permissões e exclusão total

Data: 2026-12-05. Branch: `portal-aluno` (homologação). Não publicado em produção.

## O que mudou

- **Senha compartilhada removida.** Não existe mais a senha temporária (`ACESSO_TEMPORARIO`), a função `acesso-temp`, a página `/acesso-temp` nem o cookie de acesso temporário. Nenhuma rota aceita mais cookie como prova de identidade.
- **Token compartilhado removido.** O `LEADS_TOKEN` não é aceito pelo funil nem pelo WhatsApp. A página do funil pedia essa senha; agora pede a conta individual.
- **Identidade individual.** Toda operação exige uma conta do Netlify Identity. O papel vem de `app_metadata.roles`. Sem papel reconhecido, a operação é negada.
- **Permissões por operação** (`netlify/lib/equipe.mjs`), negando por padrão.
- **Responsável identificado.** Cada gravação e cada leitura de cópia de segurança fica no log com `quem` (e-mail da conta), `perfis`, `op`, `col`, `id` e instante.
- **Exclusão total fora da API comum.** O botão "Apagar todos" saiu da interface, e a API comum não aceita mais exclusão em massa.

## Perfis e permissões

| Ação | proprietário | admin | secretaria | coordenação |
| --- | :---: | :---: | :---: | :---: |
| Ler cursos, alunos, matrículas | sim | sim | sim | sim |
| Criar e alterar cursos, alunos, matrículas | sim | sim | sim | sim |
| Excluir um registro | sim | sim | não | não |
| Alterar configuração (limite de progressão) | sim | sim | não | não |
| Ler e restaurar cópias de segurança | sim | sim | não | não |
| Funil de leads | sim | sim | sim | sim |
| Disparo de WhatsApp | sim | sim | não | não |
| **Exclusão total** | **sim, com autorização** | não | não | não |

## Exclusão total: cinco camadas obrigatórias

1. **Só o proprietário** pode solicitar e executar.
2. **Desabilitada por padrão.** Só funciona com `GESTAO_EXCLUSAO_TOTAL=habilitada` no Netlify. Sem essa variável, nem o proprietário consegue iniciar.
3. **Código de uso único** enviado por e-mail ao proprietário, válido por 10 minutos, com 5 tentativas. Cada solicitação tem limite de 3 por hora.
4. **Confirmação digitada:** o texto exato `APAGAR TUDO`.
5. **Cópia de segurança cifrada gravada antes.** Se ela falhar, nada é apagado (testado). Se a exclusão falhar no meio, a mensagem informa onde está a cópia.

A trilha de auditoria (`log/`) não é apagada: recebe um registro da própria exclusão.

Testes: a camada de permissão é testada isoladamente. Removê-la faz um teste falhar (mutação verificada).

## Procedimento (somente após autorização)

1. Confirmar que a cópia de segurança do dia existe e que `BACKUP_CHAVE` está configurada.
2. Ativar `GESTAO_EXCLUSAO_TOTAL=habilitada` no Netlify, no contexto de produção, pelo tempo da operação.
3. Como proprietário, chamar `POST /api/gestao/exclusao-total` com `{"acao":"solicitar"}`.
4. Receber o código no e-mail do proprietário.
5. Chamar `POST /api/gestao/exclusao-total` com `{"acao":"executar","confirmacao":"APAGAR TUDO","codigo":"<código>"}`.
6. Remover a variável `GESTAO_EXCLUSAO_TOTAL` logo depois.

## Variáveis de ambiente (Netlify)

| Variável | Uso | Obrigatória |
| --- | --- | --- |
| `BACKUP_CHAVE` | Cifragem das cópias (64 caracteres hexadecimais) | Sim. Sem ela, nenhuma cópia é gravada |
| `GESTAO_EXCLUSAO_TOTAL` | Habilita a exclusão total (`habilitada`) | Não. Deve estar ausente, exceto durante a operação |
| `PORTAL_SEGREDO` | Assinatura dos códigos de autorização | Sim (já existe) |
| `BREVO_API_KEY`, `PORTAL_REMETENTE` | Envio dos códigos | Sim (já existe) |

**Remover do Netlify:** `ACESSO_TEMPORARIO` e `LEADS_TOKEN`. Como a senha temporária foi usada por uma equipe, trate-a como comprometida até remover a variável.

Para gerar a chave de cifragem: `openssl rand -hex 32`. Guarde-a fora do repositório, em um cofre de senhas. **Sem essa chave, as cópias futuras não são gravadas, e uma cópia cifrada perdida não pode ser aberta.**

## Como dar acesso a uma pessoa da equipe

1. Convidar a pessoa pelo Netlify Identity (a conta é individual, com e-mail próprio).
2. Atribuir o papel em `app_metadata.roles` (`admin`, `secretaria` ou `coordenacao`), conforme a documentação do Netlify Identity na sua conta.
3. Para remover o acesso, retirar a conta ou o papel. Não há senha a trocar.

## Riscos residuais

- **Quem administra o site na Netlify tem poder sobre os papéis.** Quem tem acesso de administração à conta pode alterar `app_metadata`. Isso é uma responsabilidade do titular da conta Netlify, não da aplicação.
- **Um administrador pode excluir registros individualmente.** É o comportamento esperado, e fica registrado no log. Não há aprovação para exclusão individual.
- **O log fica no mesmo armazenamento dos dados.** Quem apaga o armazenamento apaga também o log. Recomenda-se exportar o log periodicamente para um local separado, a definir.
- **Os testes usam um simulador do Netlify Identity.** Não verificam a validação real do JWT pela Netlify. Isso precisa de teste no preview.
