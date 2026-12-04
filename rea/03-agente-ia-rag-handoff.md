# Ficha 03 — Agente de IA, RAG por cliente e handoff (DeskcommCRM)

Licença da referência: MIT. Fonte: `lib/ai/runtime`, `lib/ai/rag`, `lib/ai/handoff/*`,
`lib/ai/guardrails`, `ARCHITECTURE.md`, `ai_chunks`/`retrieve_top_k_chunks` no `baseline.sql`.
Não executado.

## Turno do agente
Mensagem recebida → verificação de assinatura e idempotência → `event_log` → worker →
turno do agente (busca na base + ferramentas) → **guardrails antes de enviar** → envio pelo
adaptador do canal → handoff para humano se algum gatilho disparar.

## Como ele qualifica e move o funil
O agente tem ferramentas (expostas por MCP) para ler contato/negócio, propor mudança de
campos (`field-proposals`), classificar o lead e mover etapa. Há "propostas" (`ai/proposals`)
que a pessoa aprova antes de valerem, e pontuação/classificação inicial do lead.
Orçamento: limite de tokens/custo por organização (`ai_budgets`, gatilho de orçamento) e
modo teste (`is_dry_run` na execução).

## Handoff auditado (4 portões, qualquer um basta)
- G1: a pessoa pede um humano (expressão regular em português).
- G2: sentimento baixo (vem de outro worker por evento).
- G3: o bot está inseguro: similaridade baixa do material OU marcador de incerteza no texto.
  Sem busca feita é "não medido", não zero (para não escalar saudação).
- G4: termos jurídicos na mensagem OU negócio em etapa `requires_human`.
Efeitos: conversa vai para `pending`, robô silenciado, motivo e hora gravados, linha na
linha do tempo do negócio, evento, aviso em tempo real para a fila, auditoria, registro da
passagem (briefing para o humano) e item na caixa do agente. Proteção contra corrida (mesmo
motivo em 5 s é ignorado). Nunca propaga erro para quem chamou.

## Isolamento do RAG por cliente
Pelo código: toda tabela da base (`ai_chunks` com `embedding vector(1536)`) tem
`organization_id`, e há política RLS de isolamento por tenant. A busca por similaridade é
uma função `SECURITY DEFINER` que filtra `organization_id` na mão; o comentário avisa que
quem chama deve validar que o id pertence ao usuário autenticado. Ou seja: **RLS + vector no
Supabase está confirmado** como mecanismo, mas a função de busca depende do chamador (risco
conhecido, a estudar). Base tem versões (`kb_version`), fontes, perguntas frequentes.

## Plugchat hoje
Atendente por conta com base/tom, lições (aprovação humana), gatilhos, follow-up, transferência
para humano (`ai_mode`, `ai_handoff_*`). Sem RAG vetorial. **O isolamento por cliente aqui é
físico**: uma instalação (Vercel + banco) por clínica, então não há mistura possível entre
clientes. Isso dispensa RLS por tenant, mas só vale enquanto for uma instalação por clínica.

## Implementar / não implementar
- Implementar: portões de handoff com motivo registrado e resumo da passagem; etapa "só
  humano"; propostas de mudança que a pessoa aprova; modo de teste; limite de custo.
- Avaliar depois: RAG com embeddings no Postgres (pgvector no Neon) para base de
  conhecimento maior que o texto de base/tom.
- Não implementar: orçamento por organização, ferramentas MCP do agente, sentimento por worker.
- Regra do projeto mantida: ligar conta a agente continua exigindo aprovação do dono.
