# Estratégia de migração: PostgreSQL e armazenamento de arquivos

Status: proposta. Valores de preço conferidos nas fontes citadas em 2026-12-05; devem ser revalidados antes da contratação.

## 1. Por que sair do Netlify Blobs para o AVA

O Netlify Blobs é um armazenamento chave-valor. Serve para cópias, filas pequenas e configuração. Não serve para:
- banco de questões com consultas por curso, tema e versão;
- progresso do aluno com relatórios;
- funil com consultas por origem e etapa;
- restauração pontual.

Recomenda-se **PostgreSQL gerenciado** para o AVA. Para arquivos grandes, **armazenamento de objetos**.

## 2. Opções avaliadas

### PostgreSQL

Opção avaliada: **Neon** (serverless, com plano gratuito e planos pagos por uso).

- Plano gratuito: 100 projetos, 1 GB de armazenamento por projeto e 100 horas de computação por projeto por mês. Ao atingir o limite de armazenamento, inserções falham até liberar espaço, sem cobrança extra. [Neon, FAQ de limites](https://neon.com/faqs/free-plan-limits-and-quotas)
- Planos pagos: computação de US$ 0,106 por CU-hora (Launch) e US$ 0,222 por CU-hora (Scale), com armazenamento de US$ 0,35 por GB-mês. Sem mensalidade mínima. [Neon, limites e planos](https://neon.com/docs/introduction/limits)
- Restauração instantânea e autoescalonamento estão nos planos pagos. [Neon, planos](https://neon.com/pricing)

**Limite do plano gratuito para este caso:** 1 GB por projeto impede uso em produção. O plano pago é necessário desde o início da operação real.

**Alternativas** (não avaliadas em detalhe): Supabase, Railway ou Postgres próprio. Comparação a fazer antes da contratação, com foco em região (dados de alunos brasileiros) e backups.

### Armazenamento de arquivos

Opção avaliada: **Cloudflare R2**.

- Armazenamento Standard: US$ 0,015 por GB-mês. Operações de escrita (Classe A): US$ 4,50 por milhão. Leitura (Classe B): US$ 0,36 por milhão. Sem cobrança de saída de dados. [Cloudflare, R2](https://cloudflare.com/product/r2)
- Gratuito até 10 GB-mês de armazenamento, 1 milhão de operações de escrita e 10 milhões de leitura por mês. [Cloudflare, preços do R2](https://developers.cloudflare.com/r2/pricing)
- A cobrança de saída zero é relevante: os PDFs e vídeos são baixados por alunos.

## 3. Estimativa de custo mensal (cálculo, não cotação)

Premissas: uso de referência de 1 CU ativo 24 horas por dia (730 horas) para o banco, e 5 GB de PDFs.

| Item | Cálculo | Estimativa |
| --- | --- | --- |
| Neon Launch, 1 CU 24 h | 730 h × US$ 0,106 | ~US$ 77 |
| Neon Launch, 0,25 CU 24 h | 182,5 h × US$ 0,106 | ~US$ 19 |
| Neon armazenamento 5 GB | 5 × US$ 0,35 | ~US$ 2 |
| R2 armazenamento 5 GB | dentro do gratuito | US$ 0 |
| R2 leitura, 1 milhão de downloads | 1 × US$ 0,36 | ~US$ 0,36 |

**Total de referência:** entre US$ 20 e US$ 80 por mês, sem contar a Netlify, o modelo de linguagem, a Brevo, o WhatsApp e a taxa da Kiwify. Esses itens precisam de cotação própria antes da decisão final. Com o escalonamento por uso, o custo real pode ficar abaixo do cenário de 1 CU contínuo.

## 4. Modelo de dados (rascunho)

Tabelas principais: `cursos`, `temas` (4 por padrão, configurável), `itens` (conteúdo, e-book, slides, banco, exercício, avaliação, conclusão), `questoes` (versionadas), `respostas`, `progresso`, `matriculas`, `eventos_pagamento`, `historico_eventos`, `leads`, `eventos_funil`, `sessoes`, `codigos`, `auditoria`.

Regras:
- nenhuma coluna com CPF ou e-mail em texto; o aluno é identificado por hash com sal;
- `historico_eventos` e `eventos_pagamento` são append-only (sem UPDATE ou DELETE para a aplicação);
- papéis de banco separados: aplicação, leitura para relatórios e administração.

## 5. Plano de migração

1. **Congelamento de escrita** na Gestão Acadêmica durante a janela (a definir).
2. **Exportação** das lojas Blobs para JSON com contagem e SHA-256 por coleção.
3. **Transformação** para o modelo novo, em ambiente de teste.
4. **Importação** no Postgres de homologação, com conferência de contagens e de somas de controle.
5. **Duas rodadas de ensaio** em homologação, com restauração cronometrada.
6. **Virada**: leitura no Postgres, escrita no Postgres, Blobs como cópia somente leitura por um período.
7. **Reconciliação** após a virada, com relatório de diferenças.
8. **Desativação** das escritas no Blobs após a aprovação.

**Reversão:** até o passo 6, o Blobs continua íntegro. Depois da virada, a reversão exige exportação do Postgres; por isso o passo 6 só acontece após os ensaios.

Arquivos (PDFs): copiados para o R2 com SHA-256 registrado. O acesso passa a ser por URL assinada, de curta duração, emitida pelo AVA após a verificação de matrícula.

## 6. Backups e restauração

- **Banco:** backup automático do provedor, mais exportação lógica semanal (`pg_dump`) guardada em armazenamento separado, cifrada.
- **Restauração:** teste mensal em um projeto de homologação, com contagens conferidas e tempo medido.
- **Arquivos:** versionamento no R2, se disponível na configuração escolhida (a confirmar), e cópia de um conjunto de objetos em armazenamento separado.
- **Retenção:** a definir na política de retenção revisada.

## 7. Segurança

- Conexões cifradas (TLS) e segredos só no Netlify.
- Usuário de aplicação com permissões mínimas; sem usuário administrador no código.
- Auditoria de acesso administrativo ao banco.
- Região de hospedagem: verificar a disponibilidade de região no Brasil antes de contratar. Não foi confirmada nesta análise.

## 8. Riscos

- **Custo de consultas mal feitas**, mitigado por índices e revisão do plano de consulta.
- **Migração com perda de registros**, mitigada por contagens, somas de controle e ensaios.
- **Dependência de fornecedor**, mitigada por exportação lógica regular.

## 9. Pendências

1. Escolher o provedor de Postgres após comparação de região e backup.
2. Confirmar a região de hospedagem.
3. Cotar Netlify, Brevo, WhatsApp e o modelo de linguagem.
4. Aprovar o modelo de dados.
