# Ficha 02 — Funil kanban (DeskcommCRM)

Licença da referência: MIT. Fonte: `app/app/kanban`, `app/api/v1/leads/[id]/move`,
tabelas `crm_pipelines`, `crm_stages`, `crm_leads`, `crm_lead_activities` no `baseline.sql`.
Não executado.

## Modelo
- **Funil** (pipeline) tem **etapas** ordenadas (`position` numérico, permite inserir no meio).
  Etapa tem cor, `is_won`, `is_lost`, `is_archived`, `expected_duration_hours` (prazo na
  etapa) e `requires_human` (a IA não toca em negócio nessa etapa).
- **Negócio** (lead/card): título, valor em centavos, moeda, responsável, previsão de
  fechamento, `status` (open/won/lost), motivo da perda, `source` + `source_metadata`,
  campos personalizados (jsonb), etiquetas, `position_in_stage`, ligado a um contato.
- **Atividades** do negócio: linha do tempo (`source_module`, `type`, `payload`, quem fez).

## Como um card se move
- Endpoint de mover recebe etapa de destino e `expected_updated_at`. Se outro usuário mexeu
  antes, responde 409 (concorrência otimista). Mover para outro funil não move: **clona**.
- O `status` **nunca é gravado direto**: um gatilho do banco muda para won/lost conforme a
  etapa de destino (`is_won`/`is_lost`). Mover para etapa de perda exige motivo da perda.
- Reabrir um negócio fechado tem regra própria (`reabertura`).
- Cada movimento grava atividade na linha do tempo, auditoria e evento (`lead.stage_changed`).
- Ganho gera comanda financeira (ficha 06).

## Quem pode mover
Pessoa com papel mínimo exigido (`requireRole`), token de API com teto de escrita, ou a IA
via ferramenta (ficha 03). Etapa com `requires_human` bloqueia a IA.

## O que acontece ao mover
Evento no `event_log` → motor de regras (ficha 07) pode agir; handoff move para a etapa de
slug `chamar-humano` se o cliente criou essa etapa (opt-in; sem a etapa, não faz nada).

## Plugchat hoje
Não existe funil nem negócio. Existem etiquetas por contato e `ai_summary`.

## Implementar / não implementar
- Implementar: funil único por instalação com etapas editáveis, card ligado ao contato (um
  card aberto por contato), mover com checagem de concorrência, atividade na linha do tempo,
  etapa "só humano", etapa de ganho/perda com motivo.
- Não implementar agora: vários funis e clonagem entre funis, comissão, recorrência de
  fechamento, importação em massa, propostas.
