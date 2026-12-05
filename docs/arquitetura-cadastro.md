# Arquitetura de cadastro acadêmico

Status: implementada nas branches atuais, sem migração de dados reais. Data: 2026-12-05.

## 1. Diagnóstico de dados existentes

Verificado a partir do repositório e desta sessão:
- O repositório não contém alunos, matrículas, compras ou certificados reais. Os arquivos de `content/` são o conteúdo público do site.
- Não tenho acesso às lojas de produção do Netlify Blobs (`sistema`, `portal`, `certificados`, `identidades`, `backups`). Não é possível confirmar daqui se há registros lá.
- Confirmação necessária, feita por você no painel da Netlify ou na Gestão: Alunos cadastrados = 0; compras aprovadas = 0; certificados emitidos = 0; cópias em `backups` sem alunos.
- Enquanto essa confirmação não existir, nenhuma migração é executada. A simulação (`POST /api/admin/migrar-ra` com `aplicar:false`) e o relatório (`GET /api/admin/relatorio-identidade`) só leem, e podem ser usados para conferir.

## 2. Arquitetura recomendada

| Entidade | Loja | Chave | Conteúdo |
|---|---|---|---|
| Pessoa | `sistema` | `pessoas/<RA>` | nome, e-mail, CPF (uso cadastral). Um RA, para sempre. |
| RA | `identidades` | `ra/<RA>`, `id/<hash>` | identificador acadêmico único e vínculo com a identidade (hash de e-mail + CPF). |
| Curso | `sistema` | `cursos/<id>` | nome, nível (graduação, pós, curso livre), disciplinas. |
| Matrícula de curso | `sistema` | `alunos/<id>` | `pessoaId`, RA, curso, período, situação, data de ingresso, histórico próprio. |
| Matrícula de disciplina | `sistema` | `matriculas/<id>` | notas e situação por disciplina, ligada à matrícula de curso. |
| Histórico acadêmico | dentro da matrícula de curso | `historico[]` | eventos da própria matrícula (início, mudança de situação, período, código). |
| Certificados e documentos | `certificados` | `alunos/<identidade>/<curso>`, `cert/<n>` | emitidos a partir da matrícula; guardam o RA. |
| Compra e acesso do portal | `portal` | `matriculas/<identidade>/<curso>` | matrícula de curso livre, com RA. |

Regras:
- Uma pessoa tem um RA. Cada curso é uma matrícula de curso separada, sob o mesmo RA.
- O cadastro é feito pelo servidor. Quem já tem RA recebe o mesmo RA na nova matrícula; a pessoa é encontrada pela identidade (e-mail + CPF).
- Não é possível criar segunda pessoa com CPF ou e-mail já ligados a outra identidade.
- E-mail e CPF não mudam por cadastro de matrícula. A mudança passa pelo procedimento de alteração cadastral, com dupla confirmação.
- Duas matrículas no mesmo curso para a mesma pessoa são recusadas.
- Nome corrigido em uma matrícula vale para a pessoa e para as demais matrículas dela.
- O histórico de cada matrícula registra apenas as próprias mudanças.

## 3. Decisões tomadas

- **Gestão**: passa a ter um único registro de pessoa com várias matrículas. A tela atual continua funcionando: cada matrícula ainda aparece como registro de aluno, com cópias de nome, e-mail e CPF. As cópias são mantidas pelo servidor. Mudar a tela para mostrar pessoa e matrículas separadas é uma evolução de interface, não de dados.
- **Acesso à graduação**: cadastro Ativo, curso de graduação ou pós, e pelo menos uma matrícula de disciplina Cursando ou Progressão Parcial. Basta uma matrícula de curso ativa entre várias para o acesso.
- **Login**: RA ou e-mail cadastrado, com código enviado ao e-mail. CPF não é senha nem login.
- **Portal e AVA**: a autenticação não muda. Sessões, códigos e a comunicação HMAC permanecem. O RA já está na matrícula do portal, na sessão e no índice do AVA.
- **Cópia de segurança e exclusão**: incluem `pessoas/`. Sem isso, uma restauração ou exclusão deixaria as pessoas de fora. A restauração reconstrói o índice de acesso.

## 4. Pendências

- Realocação no AVA e nos certificados para alteração cadastral de aluno com matrícula no portal ou certificado emitido. Enquanto isso, a alteração é bloqueada com motivo.
- Tela da Gestão: separar pessoa e matrículas na interface. Hoje a tela mostra uma linha por matrícula.
- Tela do portal para conteúdo de graduação.
- Migração de registros antigos (se existirem): só com autorização expressa, depois da confirmação do item 1.
- Chave de matrícula do portal continua por identidade (hash), não por RA. Trocar por RA exigiria mudar o AVA; não é necessário agora.
