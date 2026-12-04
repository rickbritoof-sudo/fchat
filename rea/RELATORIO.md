# Relatório da fase REA (2026-12-04)

Só fichas. Nenhuma tabela, endpoint ou tela criada. Agentes e API do Coordenador intocados.

## 1. Quais módulos do DeskcommCRM existem de fato no código

Confirmado no clone (MIT, conferido): Next.js 16 + Supabase (Postgres, RLS, pgvector) + WAHA
e Meta Cloud API. O repositório é **muito maior** que o PLANO COMPLETO sugere: cerca de 169
rotas, 987 arquivos TS/TSX e centenas de migrações (o `ARCHITECTURE.md` fala em 166
handlers). Telas em `app/app/`: inbox, kanban, radar, contatos, conexões, `ai/*` (agentes,
conhecimento, propostas, execuções, memória, follow-ups), automações, campanhas, cadências,
agenda, propostas, financeiro, cobrança, LGPD, auditoria, equipe, métricas e muito mais.

Pontos em que o prompt/marketing não bate com o código:
- **`ai_actions_log` não existe** em nenhum arquivo. A auditoria da IA é `ai_agent_runs`
  (com `tool_calls`), `ai_invocations`, `api_audit_log`, `crm_lead_activities`, `event_log`.
- Pagamentos: o que existe é **cobrança da assinatura do revendedor** (Asaas/Efí/Stripe,
  régua de cobrança) e comanda do negócio ganho. **Não há recuperação de cobrança de
  paciente.**
- Armadilha do baseline confirmada: as migrações 0001–0009 e 0013 são stubs de 400–750
  bytes que só fazem `SELECT 1;` ("applied via Supabase MCP"); o schema real está em
  `supabase/baseline.sql`. Não tentei subir o sistema.
- Isolamento do RAG: `organization_id` em tudo + política RLS em `ai_chunks`; a função de
  busca vetorial é `SECURITY DEFINER` e filtra por parâmetro, então depende de quem chama.
- Não instalei nem rodei nada: as fichas são "pelo código".

## 2. Licença exata de cada referência
Ver tabela no [README](README.md). Resumo: DeskcommCRM MIT; Twenty AGPL-3.0 + arquivos
Enterprise comerciais + pacotes MIT; Kommo e GoHighLevel proprietários. O fchat (Plugchat)
tem Commons Clause: **proíbe vender** o software (inclui hospedagem e suporte cobrados).

## 3. Tabela de módulos

| Módulo | Referência | Licença | Vamos implementar no Plugchat | Não vamos implementar |
|---|---|---|---|---|
| Inbox (ficha 01) | DeskcommCRM, Kommo | MIT, proprietário | Responsável, estado "aguardando humano", painel com etapa e origem, filtros | Grupos, templates de janela do WhatsApp, estados legados duplicados |
| Funil kanban (02) | DeskcommCRM, Kommo | MIT, proprietário | Funil único, etapas editáveis, card por contato, concorrência otimista, motivo de perda, etapa só-humano | Vários funis, clonagem, comissão, propostas |
| Agente + handoff (03) | DeskcommCRM | MIT | Portões de handoff com motivo e resumo, propostas aprovadas por pessoa, modo teste, teto de custo | RAG vetorial agora, MCP do agente, orçamento por organização |
| Auditoria da IA (04) | DeskcommCRM | MIT | `ai_actions_log` próprio (decisão, motivo, texto, custo) | Auditoria de pessoas separada |
| Contatos e origem (05) | DeskcommCRM + lacunas | MIT | 5 colunas de origem, backfill, filtro | Merge entre canais, multi-toque |
| Pagamentos (06) | DeskcommCRM | MIT | nada agora | tudo |
| Eventos/regras (07) | DeskcommCRM, Twenty | MIT, AGPL (só conceito) | `crm_events` simples + poucas regras fixas | Motor genérico, editor visual |
| SaaS Mode (ref) | GoHighLevel | proprietário | nada agora | tudo |

## 4. O que falta no banco (migrações 0011–0018) para origem, intenção e conteúdo
Resumo (detalhe na ficha 05):
- Faltam as colunas `source_channel`, `source_post_id`, `source_keyword`, `source_intent`,
  `first_message_at` em `contacts`.
- Já existem pistas para preencher: `ig_accounts.platform`, `comment_events`
  (`media_id`, `trigger_id`), `triggers.type/keywords`, `messages.kind`, `ai_trigger_hits`.
- WhatsApp e Threads não têm entrada de mensagem no Plugchat; o campo aceita, nada preenche.
- Migração é aditiva e compatível com a prévia que usa o banco de produção.

## 5. Proposta de ordem para a fase de código (precisa do "pode" da Akane)
1. Origem no contato (migração 0019 aditiva + gravação no webhook + backfill).
2. Funil e card (0020 aditiva), painel na conversa.
3. `ai_actions_log` e portões de handoff.
4. `crm_events` e `POST /crm/sync` do Coordenador.

## 6. Dúvidas para a Akane
- Revenda: a Commons Clause do fchat impede vender o CRM enquanto ele usar código do fchat.
  Decidir antes da etapa 2: manter uso só na Sares, ou reescrever do zero o que for vendido.
- Quer que eu suba o DeskcommCRM em homologação (Supabase local, dados fictícios) para
  conferir as fichas visualmente? Não fiz.
- Kommo e GoHighLevel: fichas conferidas na documentação pública; conta de teste só se
  formos copiar detalhes de tela (não é o plano).
- As "fases A–E" da API total do Coordenador seguem sem texto; só o CRM foi coberto.
