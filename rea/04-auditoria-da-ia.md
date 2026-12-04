# Ficha 04 — Auditoria da IA (DeskcommCRM)

Licença da referência: MIT. Fonte: `baseline.sql`, `lib/ai/runtime`, `lib/audit`,
`lib/ai/log-invocation`. Não executado.

## Achado importante
**Não existe tabela `ai_actions_log` no código.** Busquei em SQL, TypeScript e Markdown do
repositório inteiro e não há nenhuma ocorrência. O nome do prompt/PLANO COMPLETO não
corresponde ao que existe. A auditoria da IA é feita por várias tabelas:

| Tabela | O que registra |
|---|---|
| `ai_agent_runs` | Cada execução do agente: agente e versão, conversa, contato, mensagem de entrada e de saída, status, motivo de aborto, erro, tokens, custo, latência, número de passos, **`tool_calls` (jsonb: o que a IA chamou)**, se foi teste |
| `ai_invocations` | Cada chamada ao modelo (custo e uso) |
| `api_audit_log` | Ações de pessoas e da IA (ex.: `ai.handoff_triggered`) com quem, o quê, quando |
| `crm_lead_activities` | Linha do tempo do negócio, com quem fez (pessoa ou módulo) |
| `event_log` | Fatos do sistema e o resultado do processamento (tentativas, erro, status) |
| `conversations.last_handoff_*` | Último handoff e motivo |
| passagens de atendimento | Briefing entregue ao humano no handoff |

## Regras
Gravação de auditoria é "dispara e esquece" e não derruba a ação principal; falha de
atividade é registrada à parte (`registra-falha-de-atividade`).

## Plugchat hoje
`ai_usage` (uso/custo), `ai_lessons` (com origem), `ai_trigger_hits`, `webhook_log`,
`messages.sent_by` (bot/human). Falta: registro por turno do que a IA decidiu e por quê.

## Implementar / não implementar
- Implementar: uma tabela única de ações da IA (nome sugerido `ai_actions_log`, agora com
  sentido): conversa, contato, o que foi decidido (respondeu, transferiu, moveu etapa,
  preencheu campo, ignorou), motivo, texto enviado, modelo, tokens, custo, quem aprovou.
- Não implementar: auditoria de pessoas em tabela separada além da linha do tempo do card.
