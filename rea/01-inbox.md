# Ficha 01 — Inbox de conversas (DeskcommCRM)

Licença da referência: MIT. Fonte: leitura do código (`app/app/inbox`, `lib/inbox/*`,
`lib/conversations`, tabela `conversations` no `baseline.sql`). Não executado.

## Telas
- Lista de conversas, conversa aberta (`inbox/[id]`) e dados do contato com o negócio do
  funil. A lista tem abas (`lib/inbox/abas-da-inbox`) e atualiza em tempo real.
- Barra de respostas rápidas na conversa; colar imagem; comandos digitados na conversa.

## Estados de uma conversa (coluna `status`)
`open`, `pending`, `resolved`, `claimed`, `ai_handling`, `closed`, `archived`.
O próprio banco comenta que "open/pending/resolved" são legado e os demais vieram da spec
posterior (há dívida de consolidação). Na prática: `ai_handling` = IA responde, `pending` =
esperando humano (é o estado do handoff), `claimed` = alguém assumiu.

## Regras que importam
- **Assumir conversa**: abrir ou enviar mensagem pode assumir a conversa para a pessoa; há
  bloqueio de envio até assumir (`bloqueio-ate-assumir`). Impede dois atendentes e IA
  falando juntos.
- Silenciar o robô: `bot_silenced_until` (com `infinity` no handoff). `force_human` no contato.
- Responsável: `assigned_to_user_id` e tipo do responsável (pessoa ou IA). Não lidas por
  responsável (`unread_count_for_assignee`).
- Janela do canal: o canal define quando pode enviar (no WhatsApp, janela de 24 h/templates).
- Etiquetas na conversa (`conversation_tags`) separadas das etiquetas do contato.
- Conversa de grupo existe no modelo (`is_group`).
- Busca e filtros por aba, responsável, não lidas, etiqueta.

## O que o usuário vê
Lista com prévia da última mensagem e contador; ao abrir, histórico, caixa de resposta e
painel lateral com contato, negócio e etapa.

## No Plugchat hoje
Já existe bandeja (`inbox_status` open/closed, `starred`, `remind_at`, `unread_count`,
`automation_paused_until`, `ai_mode` auto/human, `ai_handoff_*`). Falta, comparando:
responsável (atendente) por conversa, estado "pendente de humano" explícito na lista,
painel lateral com funil, filtros por origem/etapa.

## Implementar / não implementar
- Implementar (quando chegar a etapa de código): estados simples (aberta, aguardando
  humano, com IA, resolvida), responsável, painel com etapa do funil, filtros.
- Não implementar agora: grupos, janela de templates do WhatsApp (WhatsApp inbound fica fora
  da v1), `claimed`/`archived` duplicados do legado.
