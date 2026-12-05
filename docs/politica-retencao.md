# Política de retenção: Portal do Aluno

Versão: 1.0 (homologação). Documento de trabalho. Os prazos de pagamento e de contrato dependem de parecer do contador e de advogado antes de entrarem em produção.

## Princípios

1. **Só o necessário.** Cada registro guarda o mínimo para cumprir sua função. O CPF e o e-mail nunca são gravados em texto; o aluno é identificado por um hash com sal.
2. **Prazo definido e justificado.** Todo dado tem um prazo e um motivo. Dados sem prazo automático têm data de revisão.
3. **Auditoria preservada.** Eventos de pagamento, reembolsos, chargebacks, matrículas e o histórico de eventos são a trilha que comprova o que aconteceu. Não são apagados automaticamente nesta versão.
4. **Transparência.** Cada execução de limpeza fica registrada com data, duração, contagens e falhas, sem dados pessoais.

## Base legal de referência (a confirmar com advogado)

- **LGPD (Lei 13.709/2018):** eliminação de dados ao fim do tratamento (art. 15 e 16), com preservação para cumprimento de obrigação legal ou regulatória (art. 16, I), e registro das operações de tratamento (art. 37).
- **Obrigações fiscais e contábeis:** os documentos de pagamento devem ser guardados pelo prazo da obrigação tributária. Usamos 5 anos como referência, a confirmar com o contador.
- **Prescrição civil:** a cobrança de dívidas prescreve em 5 anos (Código Civil, art. 206, §5º). Esse é o motivo do prazo de 5 anos para registros de compra e cobrança.
- **Marco Civil da Internet (art. 15):** prevê a guarda de registros de acesso a aplicações por prazo definido. Usamos 180 dias para registros de acesso a materiais, a confirmar se o prazo legal se aplica ao portal.

## Tabela de retenção

| Dado (loja / chave) | Conteúdo pessoal | Retenção | Motivo | Exclusão |
| --- | --- | --- | --- | --- |
| Sessões de login (`sessoes/`) | Hash do aluno, validade | 24 h após expirar ou ser revogada | Segurança: sem registro, o cookie é recusado | **Automática** (diária) |
| Códigos de acesso (`codigos/`) | Hash do código, validade | 24 h após expirar | Segurança: uso único | **Automática** (diária) |
| Intervalo de pedidos de código (`codigos-pedidos/`) | Hash do aluno, instante | 24 h | Proteção contra abuso | **Automática** (diária) |
| Contadores de limite (`limites/`) | Hash do IP ou do e-mail, contagem | 24 h | Proteção contra abuso | **Automática** (diária) |
| Acessos a materiais (`acessos/`) | Hash parcial do aluno, curso, material, instante | 180 dias | Segurança e prova de entrega | **Automática** (diária) |
| Resumos de limpeza (`auditoria/limpeza/`) | Nenhum (só contagens) | 2 anos | Monitoramento e auditoria da própria rotina | Manual, após 2 anos |
| Matrículas no portal (`matriculas/`) | Hash, nome do aluno, pedido, situação e histórico curto | Enquanto a relação existir, e até 5 anos após o último evento | Prestação do serviço, cobrança e prescrição | **Manual**, com revisão em 2027 |
| Eventos de pagamento (`eventos/`) | Hash do aviso, pedido, curso | 5 anos após o evento | Fiscal, contábil e prescrição | **Manual** |
| Histórico de eventos (`historico-eventos/`) | Hash do aluno, situação, payload sem dados pessoais | 5 anos após o evento | Auditoria de compra, reembolso e chargeback | **Manual** |
| Matrículas no AVA (`ava-matriculas`) | Hash do aluno, situação, pedido | Enquanto o curso estiver ativo, e até 5 anos após o último evento | Prestação do serviço e auditoria da matrícula | **Manual** |
| Certificados (`certificados`, código existente) | A revisar | A definir | Fora do escopo desta política; será revisado antes do portal ser publicado | Pendente |

## Regras de bloqueio, reembolso e chargeback

A limpeza nunca altera a situação de uma matrícula, nem remove os eventos que a sustentam. Um reembolso ou chargeback continua bloqueando o acesso enquanto o registro existir, e o histórico que comprova a operação é preservado pelo prazo da tabela. Testado: após limpezas repetidas em datas futuras (2 a 400 dias), matrículas, eventos, histórico e a matrícula do AVA permanecem idênticos.

## Direitos do titular (LGPD, art. 18)

- **Eliminação ou correção de dados:** hoje é feita manualmente pelo responsável, com o hash do aluno. O procedimento ainda não tem ferramenta própria e deve ser definido antes da publicação.
- **Pedido de informação:** o aluno pode pedir os dados guardados sobre ele. Procedimento manual, a definir.

## Pendências antes da produção

1. Parecer do contador sobre o prazo de 5 anos para registros de compra.
2. Parecer jurídico sobre o prazo de 180 dias para acessos e sobre a atualização da política de privacidade do site.
3. Decidir se o nome do aluno deve continuar na matrícula ou ser guardado só no sistema de cadastro.
4. Ferramenta para atender pedidos de eliminação e de informação.
5. Revisão dos certificados.

## Execução

- **Automática:** função `portal-limpeza`, agendada diariamente. Pela documentação da Netlify, o agendamento roda no deploy de produção. **Não ativada em produção nesta etapa.**
- **Manual:** `POST /api/portal/admin/limpeza` com `Authorization: Bearer <PORTAL_ADMIN_SEGREDO>`. Com `?simular=1`, só conta o que seria removido.
- **Monitoramento:** `GET /api/portal/admin/limpeza` com o mesmo cabeçalho, devolve as últimas 30 execuções: data, origem, duração, contagens e status.
