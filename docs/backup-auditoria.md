# Auditoria do backup diário da Gestão Acadêmica

Data: 2026-12-05. Branch: `portal-aluno`. Escopo: `netlify/functions/backup.mjs`.

## 1. O backup está publicado em produção?

**Não foi possível confirmar.** Não tenho acesso ao painel da Netlify nem à conta de produção.

Evidências no código:
- `netlify/functions/backup.mjs` existe na branch `main` (último commit da `main` que altera o arquivo: `bad43b5`) e declara `export const config = { schedule: "@daily" }`.
- Pela documentação da Netlify, funções agendadas só rodam em deploy publicado de produção, não em preview.

**Conclusão:** se o site de produção publica a `main`, o backup **roda todo dia**. Confirme na aba *Functions* do site (procure `backup` com o selo de agendamento) e na aba *Deploys* (último deploy de produção).

## 2. Onde os arquivos são armazenados

- Netlify Blobs, loja `backups`, no próprio site. Cada cópia é uma chave com a data (`AAAA-MM-DD`).
- Antes desta correção: JSON em texto claro, com nomes de alunos, matrículas, cursos e o log de operações.
- A loja `backups` também é acessível pelo endpoint `GET /api/dados?acao=backup`, que devolve a cópia mais recente. Antes, qualquer perfil da equipe com permissão de leitura podia chamá-lo (`admin` ou `secretaria`). Agora só `admin` e o proprietário.

## 3. Quem tem acesso

- **Administradores do site na Netlify:** podem listar e ler o armazenamento. Não há controle de acesso separado para a loja `backups`.
- **Perfis `admin` e `proprietario` da aplicação:** podem ler a cópia mais recente pelo endpoint (agora decifrada e registrada no log).

## 4. Como são protegidos

| Aspecto | Antes | Agora |
| --- | --- | --- |
| Cifragem | Nenhuma | AES-256-GCM, chave em `BACKUP_CHAVE` |
| Integridade | Nenhuma | SHA-256 do conteúdo, verificado na leitura |
| Falta de chave | Não se aplicava | Falha fechada: nenhuma cópia é gravada |
| Conteúdo | Alunos, matrículas, cursos, config | Alunos, matrículas, cursos, config **e o log** |
| Leitura | Qualquer perfil com leitura | Só `admin` e `proprietario`, com registro |

## 5. Política de retenção

- **Antes:** as 30 cópias mais recentes eram mantidas, e as mais antigas eram apagadas a cada execução, **sem distinção de formato**.
- **Agora:** as 30 cópias cifradas mais recentes são mantidas. Cópias antigas **sem cifra não são apagadas automaticamente**; ficam para verificação manual. Testado.
- **Nenhuma cópia existente foi apagada** nesta correção.

## 6. Procedimento de restauração

**Antes desta correção, não havia procedimento de restauração.**

Agora existe:
- `netlify/lib/backup-lib.mjs` com `desempacotar` (abre a cópia e verifica a integridade) e `restaurar` (grava em uma loja de destino).
- `restaurar` **recusa a loja de produção** (`sistema`) a menos que o chamador confirme `permitirProducao`.
- Testado: cópia gravada, aberta com a chave certa, recusada com chave errada, detectada se adulterada, restaurada em loja de teste e recusada para a loja de produção.

**Limitação real:** o teste usa armazenamento em memória. **Não foi testada a restauração em um site Netlify real.** O procedimento operacional, a ser executado em um site de homologação separado, é:
1. Criar um site Netlify de teste (sem acesso ao público) com `BACKUP_CHAVE` igual à de produção.
2. Copiar uma cópia cifrada da loja `backups` de produção para o teste, pelo painel da Netlify.
3. Executar `restaurar` contra a loja de teste (nome diferente de `sistema`).
4. Conferir contagens: alunos, cursos, matrículas e registros de log iguais aos da cópia.

Esse teste deve ser repetido mensalmente.

## 7. Ações pendentes

1. **Confirmar** se o backup está agendado em produção, e desde quando.
2. **Listar** as cópias existentes (datas, formato e tamanho) pelo painel da Netlify, para decidir o que manter. Nada foi apagado.
3. **Definir** a chave `BACKUP_CHAVE` antes de publicar esta correção. Sem ela, o backup não grava.
4. **Guardar** a chave fora do repositório e do Netlify, em cofre de senhas, com uma cópia controlada.
5. **Decidir** se as cópias antigas sem cifra devem ser cifradas e mantidas, ou removidas depois de verificadas.
