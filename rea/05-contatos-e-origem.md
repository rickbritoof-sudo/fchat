# Ficha 05 — Contatos e canal de origem

Licença da referência: MIT (DeskcommCRM). Fonte: tabela `contacts` do `baseline.sql`,
`crm_leads.source/source_metadata`, `lib/leads`, mais leitura das migrações 0001–0018 do
Plugchat. Não executado.

## Como o DeskcommCRM guarda origem
- `contacts.source` (texto, padrão `manual`) e `contacts.source_metadata` (jsonb livre); o
  mesmo par existe em `crm_leads`. Não tem colunas separadas para canal, post, palavra ou
  intenção: a origem é um rótulo + um saco de dados. Também há leitura de prova de origem de
  anúncio da Meta no negócio (`prova-meta-lead-submitted`) e etiquetas de Google Ads.
- Contato tem telefone em formato internacional (checado por regra), e-mail normalizado,
  consentimento (jsonb), etiquetas, bloqueio, anonimização (LGPD), fusão de duplicados
  (`is_merged_into`) e `force_human`.

## O que o Plugchat precisa (campos a criar no contato, ainda NÃO criados)
| Campo | Significado | Preenchido por |
|---|---|---|
| `source_channel` | Por qual canal veio: `instagram_dm`, `instagram_comment`, `instagram_story`, `facebook`, `whatsapp`, `threads`, `manual` | Webhook, no primeiro contato |
| `source_post_id` | Post/story/anúncio que trouxe (`media_id` da Meta) | Webhook de comentário/story |
| `source_keyword` | Palavra-chave que disparou (ex.: AGENTE) | Gatilho que casou |
| `source_intent` | Por que veio (ex.: `curso`, `orcamento`, `duvida`, `agendamento`) | IA, ao classificar a 1ª conversa; pode ser corrigido por pessoa |
| `first_message_at` | Quando falou pela primeira vez | Webhook |

Regra sugerida: **primeiro toque vale** (uma vez preenchido, não é sobrescrito; contatos que
voltam por outro canal viram um evento na linha do tempo, não mudam a origem).

## O que já existe no Plugchat (migrações 0001–0018)
- `contacts`: `igsid`, `username`, `name`, `email`, `created_at`, `last_inbound_at`,
  `phone_e164` (0014, único por instalação), `ai_summary`, `ai_mode`, `ai_followup*`.
- `ig_accounts.platform` (`instagram` ou `facebook`, 0006) → dá o canal "Instagram vs
  Facebook" sem tabela nova.
- `comment_events`: por comentário, `media_id`, `trigger_id`, `text`, `contact_id`. É a fonte
  para **preencher retroativamente** `source_post_id` e `source_keyword` dos contatos que
  entraram por comentário.
- `triggers.type` (`comment`, `dm_keyword`, `story_reply`, `ref_url`) e `keywords_include`
  → dão o "por que e em que sentido" da automação clássica. `ref_url` (ig.me?ref=) é origem
  de link de bio/anúncio.
- `ai_trigger_hits` (gatilhos de IA por palavra) e `messages.kind` (`story_reply`,
  `story_mention`) → origem por story.
- `crm_links` (0014): id do contato em CRM externo.

## O que falta (resposta direta)
1. Nenhuma coluna de origem no contato (as cinco acima).
2. Sem valor para WhatsApp e Threads: o Plugchat não recebe mensagem do WhatsApp (só botão
   `wa.me`) nem do Threads. O campo aceita esses valores, mas nada os preencherá na v1.
3. `first_message_at`: dá para preencher do menor `messages.created_at` por contato.
4. Mesmo contato em dois canais (Instagram e Facebook têm ids diferentes): o único elo é
   `phone_e164`, que só existe se a pessoa informou o telefone.
5. Tabela de intenções controladas (lista fechada) e relatório "origem × fechamento"
   dependem do funil (ficha 02), que também não existe.

Tudo isso cabe em migração **aditiva** (`alter table contacts add column if not exists …`,
backfill por `insert … select` idempotente), compatível com a prévia da Vercel que usa o
banco de produção.

## Implementar / não implementar
- Implementar: as cinco colunas, gravação no primeiro contato, backfill, filtro e coluna
  "origem" na lista de contatos, origem no relatório do Coordenador (só leitura).
- Não implementar: merge automático de contatos de canais diferentes, atribuição multi-toque,
  anonimização LGPD completa (avaliar depois; hoje o Plugchat não tem).
