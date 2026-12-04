# Ficha 07 — Automações QUANDO / SE / ENTÃO (DeskcommCRM)

Licença da referência: MIT. Fonte: `lib/event-log`, `lib/automation/engine.ts`,
`ARCHITECTURE.md`, `workers/`. Não executado.

## Como as automações disparam
- Toda mudança relevante vira uma linha em **`event_log`** (tipo `entidade.acao`, entidade,
  payload, status pendente/processando/feito/morto, tentativas, próxima tentativa). "Trigger
  do Postgres nunca faz HTTP": o trigger só grava o evento.
- **Workers** (cron) consomem o `event_log` por consumidor (`consumed_by`), com tentativas e
  recuo. Entre eles, o **motor de regras**.
- **QUANDO** = evento gatilho (lead criado, etapa mudou, mensagem recebida, tempo/data, ligação
  perdida…). **SE** = condições sobre o evento e fatos do contato. **ENTÃO** = ações
  (enviar mensagem, mover etapa, atribuir, etiquetar, chamar webhook, definir setor…).
- Anti-loop: evento causado por regra não reprocessa (profundidade 1). Limite por contato
  (não mandar a mesma coisa de novo em X horas). Anti-duplicidade entre fontes do mesmo fato.
- Resultado de cada ação vira recibo na linha do tempo.

## No Plugchat hoje
Automações de comentário/DM/story (tabelas `automations`, `triggers`, `flow_runs`) e cron
externo de follow-up. Sem barramento de eventos.

## Implementar / não implementar
- Implementar (pequeno): tabela de eventos simples (`crm_events`) alimentada pelo código ao
  mover etapa, criar card e transferir para humano, e 3 regras fixas configuráveis
  (ex.: mudou para etapa X → mandar mensagem/avisar equipe). Sem editor visual.
- Não implementar: motor genérico, 20+ ações, gatilhos de ligação.
