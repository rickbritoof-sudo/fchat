# API do Coordenador — Plugchat v1

Especificação da API que o **assistente pessoal do dono** (o "coordenador", fora do Plugchat) usa para consultar a instalação sem navegador. Ele lê, testa no simulador e relata. **Nunca responde DM**: quem responde DM em tempo real é o modelo de runtime dentro do Plugchat (`src/server/ai/openrouter.ts`).

1 instalação (Vercel + Neon) = 1 cliente = 1 `user_id`. Não é multi-tenant.

## Estado de cada endpoint

| Endpoint | Estado |
|---|---|
| `GET /health` | **feito** |
| `GET /agents` | **feito** |
| `GET /agents/{agentId}` | **feito** |
| `GET /agents/{agentId}/lessons` | **feito** |
| `GET /inbox` | **feito** |
| `GET /inbox/{contactId}` | **feito** |
| `GET /report/daily` | **feito** |
| `POST /simulate` | **feito** (não envia nada) |
| `POST /lessons` (segue o modo de aprendizado do agente) | **feito** |
| `POST /lessons/{id}/approve` e `/reject` | **feito** |
| `POST /lessons/{id}/disable` e `/delete` | **feito** |
| `POST /inbox/{contactId}/note` | **feito** |
| `GET /accounts`, `GET /accounts/{id}` | **feito** (fase A) |
| `GET /agents/{agentId}/triggers` | **feito** (fase A) |
| `GET /automations`, `GET /automations/{id}` | **feito** (fase A) |
| `GET /posts` | **feito** (fase A) |
| `GET /contacts`, `GET /contacts/{id}` | **feito** (fase A) |
| `POST /agents`, `PATCH /agents/{id}`, `DELETE /agents/{id}` | **feito** (fase B) |
| `POST /agents/{id}/link` e `/unlink` | **feito** (fase B) |
| `POST /agents/{id}/triggers`, `PATCH` e `DELETE /agents/{id}/triggers/{triggerId}` | **feito** (fase C2) |
| `POST /automations`, `PATCH /automations/{id}`, `POST /automations/{id}/activate`, `/pause`, `/test` | **feito** (fase C3) |
| `GET /automations/{id}/flow`, `POST /automations/{id}/flow`, `POST /automations/{id}/flow/activate` | **feito** (fluxo visual com condições) |
| `GET /automations/{id}/steps`, `GET /automations/{id}/steps/stuck` | **feito** (onde as pessoas param) |
| `POST /contacts/{id}/send`, `POST /comments/{id}/reply` | **feito** (fase D) |
| `GET /crm/pipeline`, `GET /contacts/{id}/timeline`, `GET /activity` | **feito** (fase E, leitura) |
| `POST /contacts/{id}/card`, `POST /contacts/{id}/tags` | **feito** (fase E, escrita aprovada pelo dono em 04/12) |
| `GET /accounts/{id}/posts`, `GET /accounts/{id}/posts/{postId}` | **feito** (painel de posts, fase 1, só leitura) |
| `POST /accounts/{id}/posts`, `POST .../posts/{postId}/approve`, `DELETE .../posts/{postId}`, `GET` e `PATCH /accounts/{id}/switches` | **feito** (painel de posts, fase 2) |
| `POST /accounts/{id}/posts/{postId}/publish` | **feito** (painel de posts, fase 3, Instagram) |
| `POST .../posts/{postId}/schedule`, `POST .../posts/{postId}/cancel-schedule` | **feito** (painel de posts, fase 4) |
| `POST /inbox/{contactId}/state` | **feito** (lido, encerrar/reabrir, estrela, lembrete, IA/equipe) |
| `GET /catalog`, `POST /contacts/{id}/field`, `POST/PATCH/DELETE /catalog/tags`, `/catalog/fields`, `POST/DELETE /catalog/segments` | **feito** (catálogo de contatos) |
| `POST/PATCH/DELETE /crm/stages`, `POST /contacts/{id}/value` | **feito** (etapas do funil e valor do cartão) |
| `POST /automations/{id}/duplicate`, `DELETE /automations/{id}` | **feito** |
| `POST /agents/{id}/knowledge/draft` | **feito** (só rascunho, não salva) |
| `GET /report/weekly`, `GET /report/monthly` | **feito** |
| `POST /crm/sync` | não aprovado agora (só quando houver CRM externo) |

Regra nova: ligar uma conta a um agente, ou trocar o agente de uma conta, **sempre pede aprovação do dono** (por isso não há endpoint de escrita para isso). Ligar no agente errado responde errado para o negócio errado.

## Autenticação

- Chaves geradas no painel (Atendente IA > Coordenador > "Gerar chave"): uma por IA, valor mostrado uma única vez (no banco fica só o hash SHA-256), podem ser desligadas uma a uma. Escopo `read` (GET e `POST /simulate`) ou `write` (tudo). Escrita com chave `read`: `403 read_only_key`.
- Compatibilidade: a variável `PLUGCHAT_COORDINATOR_SECRET` na Vercel continua valendo, com acesso total.
- Header `Authorization: Bearer <chave>`.
- Sem nenhuma chave criada e sem a variável: `503 coordinator_not_configured`. A API nunca fica aberta.
- 1 chave = 1 instalação. Rotacionar = trocar a variável e fazer redeploy.
- Limite: 60 requisições por minuto (`429` com `Retry-After`). É por instância do servidor (melhor esforço), porque instâncias na Vercel não compartilham memória.
- Nunca devolve: chave OpenRouter, tokens da Meta, `TOKEN_ENC_KEY`, senhas. Só `hasKey` / `keyFromEnv`.
- Log: só `método /caminho status`. Sem header, sem corpo de mensagens.

## Formato

Base: `https://<dominio>/api/coordinator/v1`

Sucesso: `{ "ok": true, ... }`. Erro: `{ "ok": false, "error": { "code", "message" } }`.

| HTTP | `code` | Quando |
|---|---|---|
| 401 | `unauthorized` | sem header, chave errada ou desligada |
| 403 | `read_only_key` | chave só de leitura tentou escrever |
| 403 | `forbidden` | agente/contato de outro dono |
| 404 | `not_found` | endpoint, agente ou contato inexistente |
| 405 | `method_not_allowed` | método não suportado num endpoint conhecido |
| 422 | `validation` | parâmetro ou corpo inválido |
| 422 | `account_required` | a instalação tem mais de uma conta e faltou `accountId` |
| 422 | `owner_confirmation_required` | ação sensível sem `{ confirmedByOwner: true }` |
| 422 | `shared_setting` | tentou mudar modelo, modelo reserva, limite mensal ou privacidade (são de todos os agentes) |
| 422 | `limit` / `last_agent` | 10 agentes no máximo / o último agente não pode ser apagado |
| 409 | `account_linked_elsewhere` | a conta já é atendida por outro agente; mover exige `replace: true` |
| 409 | `not_linked` | desvincular uma conta que esse agente não atende |
| 409 | `account_not_ok` | `GET /posts` numa conta expirada ou sem permissão |
| 502 | `meta_error` | a Meta não respondeu ao listar posts |
| 429 | `rate_limited` | acima de 60 req/min |
| 503 | `coordinator_not_configured` | sem chave criada e sem `PLUGCHAT_COORDINATOR_SECRET` |
| 503 | `unavailable` | a IA não pode responder (`no_key`, `no_model`, `budget`); nada é enviado |
| 500 | `internal` | erro inesperado: o coordenador deve dizer "não consegui ler agora" e nunca inventar dados |

## Endpoints feitos

### `GET /health`
`{ version, agents, accountsConnected, aiEnabled, hasKey, keyFromEnv, model, monthSpendUsd, monthlyBudgetUsd }`. `aiEnabled` = algum agente ligado.

### `GET /agents`
`{ agents: [{ id, name, enabled, accounts: [{ id, username, platform, agentId }] }] }`.

### `GET /agents/{agentId}`
Base, tom e comportamento do agente: `id, name, enabled, assistantName, businessName, knowledge, tone, handoffMessage, maxReplies, fillContacts, whatsappNumber, whatsappButton, whatsappMessage, answerAll, followup*, audioMode, schedule` e o que é global (`model, fallbackModel, monthlyBudgetUsd, privacyStrict, hasKey, keyFromEnv`).

### `GET /agents/{agentId}/lessons`
Query: `enabled=true|false`, `limit` (padrão 60, máx. 500). `{ lessons: [{ id, kind, question, answer, enabled, source, createdAt }] }`.

### `GET /inbox`
Query: `folder=all|reminders|starred|handoff`, `status=open|closed`, `unread=true|false`, `sort=new|old`, `q`, `limit` (padrão 50, máx. 100). `{ counts, conversations }` (mesmos dados da caixa de entrada do painel).

### `GET /inbox/{contactId}`
`{ contact, timeline, fields, tags }`. A timeline traz até 200 mensagens e 50 comentários; cada mensagem vem com `text`. A identidade do contato é o `igsid`; telefone é o campo `telefone` em `fields`.

### `GET /report/daily`
Query: `date=YYYY-MM-DD` (padrão: hoje em America/Sao_Paulo). `{ date, counts, conversationsToday, handoffs, spendTodayUsd, spendTodayBySource, spendMonthUsd, monthlyBudgetUsd, model, recentLessons }`. `recentLessons` são as 5 lições ativas mais novas do primeiro agente (não existe ranking de "top"). Também traz `learning`: o que a IA aprendeu sozinha nas últimas 24 h `{ since, activated[], undone, drafts, discarded{motivo:n}, consolidated, overflow[] }` (ver "Modos de aprendizado").

Também traz `accounts`: o mesmo dia **conta por conta** (nunca somadas), com `accountId=` opcional para uma conta só (de outro dono: `404`). Cada item: `{ accountId, username, platform, conversations` (pessoas que escreveram no direct)`, comments` (comentários recebidos)`, newContacts { total, bySource }` (primeiro contato no dia, por origem)`, leads { total, bySource }` (quem passou os dados pedidos no fluxo, 1 por pessoa)`, automations { triggered, dm_sent, lead_captured, link_sent, link_clicked }, funnel { stages[{ id, name, kind, open }], won, lost, moved }, handoffs { total, byReason }, aiSpendUsd }`. `spendWithoutAccountUsd` é o gasto de IA sem contato (simulador, aprendizado), que não é de nenhuma conta. Tudo sai direto dos dados, nada estimado; o mesmo cálculo alimenta a página **Painel** do Plugchat (hoje, 7 ou 30 dias).

### `POST /simulate`
Corpo: `{ agentId?, history?: [{ role: "user"|"assistant", text }], message, as?: "text"|"story_reply"|"story_mention" }`. Resposta: `{ kind: "reply"|"handoff", text, model, costUsd, reason?, data?, whatsapp? }`.

Faz o mesmo turno do Simulador do painel (`runTurn` com `source: "simulator"`): nada é enviado, nenhum contato nem mensagem é criado. Custa como DM real (registrado como `simulator` em `ai_usage`). Valem os mesmos limites: até 16 mensagens de histórico (2000 caracteres cada), `max_replies`, regras fixas de `rules.ts` (urgência, humano, reclamação, desconto) antes do modelo, sem chave/modelo/teto devolve `503 unavailable`.

### `POST /lessons`
Corpo: `{ agentId?, kind: "example"|"rule", question?, answer }` (`question` é obrigatória em `example`; máx. 1500 caracteres por campo). A origem é sempre `source="coordinator"` e a data é `createdAt`, mesmo que o corpo peça outra coisa. O que acontece depende do **modo de aprendizado do agente** (o dono escolhe no painel):

| Modo | Resultado |
|---|---|
| `manual` (padrão) | rascunho (`enabled=false`), espera o dono |
| `semi` ("automático com cuidado") | ativa se for regra de tom de baixo risco; preço, horário, procedimento, saúde e exemplos viram rascunho |
| `auto` | ativa |

Responde `201` com a lição e `outcome: "active"|"draft"` e `learningMode`. Lição ativa já entra no prompt e pode ser desfeita no painel (Desfazer) ou por `/disable` e `/delete`. Rascunho não vai ao prompt; no máximo 50 rascunhos esperando o dono (acima disso, `422`).

**Conteúdo proibido, em qualquer modo:** diagnóstico, promessa de resultado, preço/número que não está na base do agente, link/telefone/e-mail e texto que parece instrução → `422 forbidden_content` e nada é gravado.

### `POST /lessons/{id}/disable`
Desliga a lição (`enabled=false`, reversível, ela continua listada). Sai do prompt na hora. `approve` liga de novo.

### `POST /lessons/{id}/delete`
Exclui a lição de vez, ativa ou não.

### `POST /lessons/{id}/approve`
Corpo: `{ confirmedByOwner: true }`. Só depois de o dono dizer "aprova" ao coordenador. Liga a lição (`enabled=true`) e ela passa a ir ao prompt. Sem o `confirmedByOwner: true`, `422`.

### `POST /lessons/{id}/reject`
Apaga o **rascunho**. Lição já ativa não é apagada por aqui (`422`): o dono desliga no painel.

### `POST /inbox/{contactId}/note`
Corpo: `{ text }` (máx. 2000). Grava uma nota interna (`kind='note'`, `sent_by='bot'`, com `by: "coordinator"` no corpo). Nunca é enviada à pessoa, não vira "última mensagem" nem conta como não lida.

## Fase A — leitura por conta

Tudo aqui só lê. **Cada lista é de uma conta só.** Se a instalação tem mais de uma conta
conectada, `accountId` é obrigatório (`422 account_required`); com uma conta só, pode omitir.
Nunca sai token da Meta nem chave.

### `GET /accounts`
`{ accounts: [{ id, platform: instagram|facebook, loginType, username, status, tokenExpiresAt, webhooksSubscribed, agent: {id, name} | null, contacts, openDeals, connectedAt }] }`

### `GET /accounts/{id}`
`{ account: {...como acima}, automations: n, funnel: [{ id, name, kind: open|won|lost, humanOnly, deals }] }`

### `GET /agents/{agentId}/triggers`
`{ triggers: [{ id, kind: keyword|story_reply|story_mention, keywords, instruction, linkTitle, linkUrl, enabled, hits7d }], limits: { maxTriggers: 30, maxKeywordsPerTrigger: 20, maxInstruction: 1000, maxLinkTitle: 20, storyMentionCooldownHours: 24, kinds } }`

### `GET /automations?accountId=&status=draft|live|stopped`
`{ accountId, automations: [{ id, accountId, name, status, template, trigger: { postScope, postIds, match, keywords, excludedKeywords, publicReplies }, runs: { total, last7d }, createdAt, updatedAt }] }`

### `GET /automations/{id}`
`{ automation: {...como acima}, content: { scope, posts, match, keywords, excludedKeywords, publicReplies: {on, texts}, firstDm: {text, button}, askFollow, askData: {on, text, fields}, linkDm: {text, links} } }`
(o mesmo conteúdo que o assistente do painel edita).

### `GET /posts?accountId=&after=`
Lido na Meta na hora: `{ accountId, posts: [{ id, url, caption, kind: post|reel|carousel, timestamp, metrics, metricsProblem }], after }`. Stories e anúncios ficam de fora.
`metrics` vem das estatísticas da Meta: `{ views, reach, likes, comments, shares, saves, avgWatchSeconds }` (cada um `null` quando a Meta não tem o número para aquele tipo de post; `saves` só no Instagram; `avgWatchSeconds` só em Reels). No Threads o feed lista os posts publicados e `metrics` traz `views`, `likes`, `comments` (respostas), `shares` (compartilhamentos + citações); `reach` e `saves` ficam `null`. Exige o escopo `threads_manage_insights` (reconectar o Threads). `metricsProblem`: `null`, `"permission"` (a conta foi conectada sem a permissão de estatísticas: reconectar) ou `"unavailable"` (a Meta não devolve estatísticas daquele post). Curtidas e comentários vêm do próprio post e funcionam mesmo sem a permissão de estatísticas.

### `GET /contacts?accountId=&source=&stageId=&q=&limit=`
`{ accountId, contacts: [{ id, accountId, username, name, phoneE164, origin: { channel, postId, keyword, intent, firstMessageAt }, deal: { id, stageId, stage, status, valueCents } | null, aiMode, aiSummary, tags, lastMessageAt, createdAt }] }`.
`source` é um dos canais de origem (`instagram_comment`, `instagram_dm`, `instagram_story`, `facebook_comment`, `facebook_dm`, `whatsapp`, `threads`, `manual`). Até 200 por vez.

### `GET /contacts/{id}`
`{ contact: {...como acima, fields: { chave: valor }} }`. A linha do tempo completa vem na fase E.

## Fase B — agentes e vínculos (escrita)

Exige chave de leitura e escrita. **Ações sensíveis exigem `{ "confirmedByOwner": true }`**, que o
coordenador só manda depois que o dono disse sim: ligar um agente, mudar o aprendizado para
`semi` ou `auto`, ligar `answerComments` (responder em público todo comentário), apagar agente, vincular ou desvincular conta. Desligar e voltar para `manual`
não precisam. Cada mudança fica em `coordinator_audit` (migration 0021): qual chave (pelo
nome, ou `env` para `PLUGCHAT_COORDINATOR_SECRET`), ação, alvo, estado antes e depois e se veio
com a confirmação do dono. O texto da base de conhecimento não vai para o log, só o tamanho.

Campos de agente: `name`, `assistantName` (60), `businessName` (120), `knowledge` (40 000),
`tone` (1000), `handoffMessage` (500), `whatsappNumber` (10–15 dígitos), `whatsappButton` (20),
`whatsappMessage` (500), `maxReplies` (0–50), `fillContacts`, `answerAll`, `answerComments`, `enabled`,
`learningMode` (`manual` | `semi` | `auto`). Texto acima do limite dá 422 (nada é cortado
calado). Campo desconhecido dá 422. `model`, `fallbackModel`, `monthlyBudgetUsd` e
`privacyStrict` são de todos os agentes e dão `422 shared_setting`.

### `POST /agents`
Cria do zero (nunca copia a base de outro agente), **desligado**. `name` obrigatório.
`enabled` não é aceito na criação. Resposta 201 `{ agent }` (o mesmo formato de `GET /agents/{id}`, mais `accounts`).

### `PATCH /agents/{id}`
Muda só os campos enviados. Resposta `{ agent }`.

### `DELETE /agents/{id}`
Corpo `{ confirmedByOwner: true }`. Nunca o último agente. As contas que ele atendia ficam
conectadas e sem IA: `{ deleted: true, accountsLeftWithoutAi: [{ id, username }] }`.

### `POST /agents/{id}/link`
Corpo `{ accountId, confirmedByOwner: true }`. Uma conta tem um agente por vez: se outro
agente já atende a conta, responde `409 account_linked_elsewhere`; para mover, mande também
`replace: true`. Resposta `{ accountId, agentId, changed, previousAgentId }`.

### `POST /agents/{id}/unlink`
Corpo `{ accountId, confirmedByOwner: true }`. A conta fica sem IA. `409 not_linked` se esse
agente não atende a conta.

## Modos de aprendizado (migration 0015)
Cada agente tem `learningMode` (aparece em `GET /agents/{id}`): `manual` (padrão, como antes), `semi` ou `auto`. **Só o dono troca o modo, no painel (Atendente IA > Comportamento); a API não tem endpoint para isso.**
- `semi`: uma vez por dia a IA lê só as mensagens **da equipe** em conversas encerradas e propõe até 3 regras de tom. Tom de baixo risco entra ativo (com "Desfazer"); preço, horário, procedimento e saúde viram rascunho; diagnóstico, promessa, preço fora da base, links/telefones e texto que parece instrução são descartados.
- `auto`: igual, mas tudo que não é descartado entra ativo.
- Correções da equipe continuam entrando ativas na hora; lições do Coordenador seguem o modo do agente (ver `POST /lessons`).
- Lições têm agora `source: "auto"`, `risk`, `autoActivated`, `reason` (`draft:`, `blocked:`, `consolidated:`, `undone:`) e `undoneAt`. Aprovar um rascunho `auto` usa o mesmo `POST /lessons/{id}/approve`.
- Consolidação: duplicatas aprendidas pela IA são desligadas e, acima de 60 lições ativas, as mais antigas aprendidas pela IA saem primeiro. Lições da equipe nunca são desligadas sozinhas.

## Fase C2 — gatilhos da IA (escrita)

Exige chave de leitura e escrita. Os gatilhos são de um agente; o de outro agente dá 404.
**Um gatilho nasce desligado.** Ligar (`enabled: true`, na criação ou no PATCH) exige
`{ "confirmedByOwner": true }`; desligar não. Cada mudança fica em `coordinator_audit`
(`trigger.create`, `trigger.update`, `trigger.delete`, com antes e depois).

Campos: `kind` (`keyword` padrão | `story_reply` | `story_mention`), `keywords` (lista; só em
`keyword`; normalizadas sem acento e minúsculas; 1 a 20), `instruction` (obrigatória, até 1000),
`linkUrl` (`https://` completo, opcional), `linkTitle` (obrigatório com `linkUrl`, até 20),
`enabled`. Nada é cortado calado: acima do limite dá `422 limit`; campo desconhecido dá
`422 validation`.

Travas de conteúdo na `instruction` (as mesmas das lições aprendidas), `422 forbidden_content`:
não promete resultado, não diagnostica, não traz preço que não está na base de conhecimento do
agente, não traz link/telefone/e-mail/@ no texto (o link vai em `linkUrl`) e não manda a IA
ignorar as regras. Assim o coordenador não inventa oferta.

Conflitos: a mesma palavra em dois gatilhos do mesmo agente dá `422 keyword_conflict` (o mais
antigo sempre ganharia). No máximo 30 gatilhos de palavra por agente (`422 limit`). Story tem
um gatilho por tipo e agente: criar outro dá `409 trigger_exists` (mude com PATCH).

### `POST /agents/{id}/triggers`
Resposta 201 `{ trigger }` no formato de `GET /agents/{id}/triggers`.

### `PATCH /agents/{id}/triggers/{triggerId}`
Muda só os campos enviados; o `kind` não muda. `linkUrl: ""` tira o botão. Resposta `{ trigger }`.

### `DELETE /agents/{id}/triggers/{triggerId}`
Resposta `{ id, deleted: true }`.

## Fase C3 — automações comentário → DM (escrita)

O corpo usa os mesmos nomes que `GET /automations/{id}` devolve em `content`: `name`, `scope`
(`specific` | `any` | `next`), `posts` (ids de `GET /posts`), `match` (`words` | `any`),
`keywords`, `excludedKeywords`, `publicReplies { on, texts }`, `firstDm { text, button, extra:
[{ title, kind: url|team, url, reply }] }` (até 2 extras; `team` manda `reply` e passa a
conversa para a equipe), `askFollow { on, text, button, maxAsks }`, `askData { on, text,
fields: [name|phone|email] }` (pede os dados antes do material e espera a resposta; o que já
está no contato não é pedido de novo; falta algo: pede de novo até 3 vezes e depois passa a
conversa para a equipe sem mandar o material), `linkDm { on, text, links:
[{ title, url }] }` (`on: false` = sem DM final; `links: []` = só texto). Campo desconhecido ou
formato errado: `422 validation`. Texto que promete resultado, diagnostica ou dá ordem à IA:
`422 forbidden_content`. Cada mudança fica em `coordinator_audit`.

As respostas trazem o mesmo formato de `GET /automations/{id}` e mais `missingToActivate`
(`[{ field, message }]`, vazio quando pode ativar).

### `POST /automations`
Corpo com `accountId` (obrigatório, `422 account_required`) e o conteúdo. **Nasce sempre
rascunho** (`draft`), mesmo completa; nada é enviado. Resposta 201.

### `PATCH /automations/{id}`
Muda só os campos enviados. Não troca de conta. Numa automação ativa, a versão publicada
continua rodando e a resposta traz `pendingChanges: true`: as mudanças entram no próximo `/activate`.

### `POST /automations/{id}/activate`
Corpo `{ confirmedByOwner: true }` (começa a mandar DMs). Conteúdo incompleto: `422 incomplete`
com `issues`. Outra automação ativa da mesma conta que responde aos mesmos comentários:
`422 conflict` com `conflicts` (frases para mostrar ao dono); se ele concordar, mande também
`acceptConflicts: true`. Automação de outra conta nunca conflita.

### `POST /automations/{id}/pause`
Desliga (sem confirmação). `409 not_published` se nunca foi ativada.

### `POST /automations/{id}/test`
Teste a seco, aceito também com chave só leitura. Corpo `{ commentText, postId? }`. Não envia
nada e não grava nada. Resposta `{ sent: false, fires, reasons, wouldAnswer: { automationId,
name, isThis } | null, messages, publicReply, missingToActivate }`. `reasons`: `no_keyword`,
`excluded_keyword`, `other_post`, `post_required`, `next_post_only`. `wouldAnswer` segue a
mesma prioridade do motor (post antes de global, palavra antes de "qualquer comentário", a mais
antiga antes), contando só as automações ativas da mesma conta.

## Fluxo visual das automações (condições e ramificações)

O editor visual do Plugchat desenha o fluxo como um grafo `{ start, nodes }`. O Coordenador lê e
edita o mesmo grafo, **sempre em rascunho**; ativar continua exigindo o sim do dono.

### `GET /automations/{id}/flow`
Aceito com chave só leitura. `{ automationId, accountId, name, status, mode: form|visual, hasDraft,
graph, trigger, canActivate, issues: [{ level: error|warning, code, nodeId, detail }] }`. O `graph` é
o rascunho; sem rascunho, o que está no ar; sem nenhum, o que o formulário montaria.

### `GET /automations/{id}/steps` e `GET /automations/{id}/steps/stuck`
Onde as pessoas param no fluxo. Só leitura, aceito com chave só leitura. Contam só conversas desde que
o histórico por etapa passou a ser guardado (as antigas não têm detalhe).
- `steps?stuckHours=24`: `{ stuckHours, runs, completed, steps: [{ nodeId, reached, waiting, stuck, dropped, reachedPct }] }`.
  `reached` chegaram na etapa; `waiting` esperando há menos de `stuckHours`; `stuck` esperando há mais (não responderam);
  `dropped` terminaram nela sem concluir (falha, expirou, cancelada); `reachedPct` em relação à etapa mais alcançada.
- `steps/stuck?nodeId=&stuckHours=24&limit=50` (limite 200): `{ count, people: [{ contactId, name, username, nodeId, since, hours }] }`, da mais antiga para a mais recente.
O conector MCP já lê essas rotas pela ferramenta de leitura genérica (`path: automations/{id}/steps`).

### `POST /automations/{id}/flow`
Corpo `{ graph }` e nada mais. Grava só o rascunho (`draft_graph`): o que está no ar não muda e nada
é enviado. Um rascunho pela metade pode ser salvo; a resposta mostra `issues` e `canActivate`.
Salvar passa a automação para `mode: visual`: o formulário e `PATCH /automations/{id}` deixam de
poder editá-la até o dono voltar ao formulário no painel (isso descarta o rascunho). Numa
automação ativa a resposta traz `pendingChanges: true`. Textos que prometem resultado, diagnosticam
ou dão ordem à IA: `422 forbidden_content`. Forma inválida: `422 validation`.

Tipos de nó (cada um com `id` único de até 40 caracteres `[A-Za-z0-9_-]` e `pos: {x, y}` opcional; o
nó `"end"` é o fim, não precisa existir):
- `send_message`: `text` (até 640), `buttons` (até 3: `{ id, type: postback|url|profile, title (até 20), next?, url? }`; o `next` de um `postback` é para onde vai quando a pessoa toca), `next` (só vale sem botões de resposta), `handoff: true` passa a conversa para a equipe depois de enviar, `private_reply: true` só no primeiro nó (resposta privada ao comentário).
- `check_follow`: `{ yes, no }` pelo "a pessoa segue a conta?".
- `condition`: `{ condition, yes, no }`. `condition` é um de `{ kind: "has_field", field: name|phone|email }`, `{ kind: "has_tag", tag }`, `{ kind: "origin", channels: [instagram_comment|instagram_dm|instagram_story|facebook_comment|facebook_dm|whatsapp|threads|manual] }`, `{ kind: "office_hours", days: [0-6], start: "HH:MM", end: "HH:MM" }` (fuso do dono). Tudo dentro da conta da automação.
- `collect`: `{ text, fields, retry_text, labels, max_asks, next, extras?, skip_label? }` pede dados e espera a resposta. `extras` (até 5): `{ field: <chave de um campo da conta>, ask, optional? }` são perguntas feitas uma a uma depois de nome/telefone/e-mail; campo de escolha vira botões de resposta rápida, e a resposta é validada pelo tipo do campo (e-mail, número, telefone, data, sim/não, link, opção da lista). `optional: true` mostra o botão de pular (`skip_label`). Resposta que não serve é perguntada de novo até `max_asks`; depois a conversa vai para a equipe.
  `email_consent?: { ask, yes, no }` (só vale com `email` em `fields`): depois do e-mail, pergunta com dois botões se a pessoa aceita receber e-mails; só um sim explícito vira `opted_in` (qualquer outra resposta, depois de uma repetição, vira `declined`) e o fluxo segue de qualquer jeito. O status do e-mail do contato (`none`, `captured`, `opted_in`, `declined`, `unsubscribed`) acompanha o campo `email` por gatilho no banco.
- `actions`: `{ items, next }` (até 8 itens) age no contato sem enviar mensagem e segue. Item é um de `{ kind: "add_tag", tag }`, `{ kind: "remove_tag", tag }`, `{ kind: "set_field", field: <chave do campo da conta>, value }` (em campo de escolha o valor tem de ser uma das opções), `{ kind: "move_stage", stage: <nome da etapa do funil da conta> }` (nunca para etapa Perdido, que exige motivo). Ação impossível (campo ou etapa que não existe mais) é pulada, a conversa não para. Tudo dentro da conta da automação.

Regras para ativar (erros em `issues`): `start` existe, todo destino existe (ou é `"end"`), sem texto
vazio, botões com título e link válidos, condição completa, ações completas e nenhum laço só de condições/checagens/ações.
Nó que ninguém alcança é só aviso.

### `POST /automations/{id}/flow/activate`
Corpo `{ confirmedByOwner: true }` (e `acceptConflicts: true` se o dono aceitar o aviso de conflito,
como em `/activate`). Valida, publica uma versão nova com o gatilho do formulário e liga. Sem
rascunho: `409 no_draft`. Com erro: `422 incomplete` com `issues`. Conversas em andamento terminam
na versão antiga. `POST /automations/{id}/activate` numa automação visual faz o mesmo.

## Fase D — envio (escrita, sempre com o sim do dono)

Exige chave de leitura e escrita e `{ "confirmedByOwner": true }` em todo envio: o coordenador
mostra ao dono o texto exato e só manda depois do sim. Corpo `{ text, confirmedByOwner }`;
campo desconhecido dá `422 validation`. Texto que promete resultado, diagnostica ou dá ordem à
IA: `422 forbidden_content`. Cada envio (e cada falha) fica em `coordinator_audit`.

### `POST /contacts/{id}/send`
DM para a pessoa, pela conta à qual o contato pertence (nunca por outra conta). Texto até 1000.
- Só dentro da janela de 24 h da Meta desde a última mensagem da pessoa: senão `409 window_closed` (com `lastInboundAt`).
- **Uma mensagem do coordenador por pessoa até ela responder** (a mesma regra do follow-up): `409 already_sent`.
- Contato bloqueado `409 contact_blocked`; conta desconectada `409 account_not_ok`; erro da Meta `502 meta_error` (fica no histórico com o erro e não conta como enviado).
- Não muda o modo da IA da conversa. Na inbox aparece como mensagem da equipe.
- Resposta `{ sent: true, contactId, accountId, messageId }`.

### `POST /comments/{id}/reply`
Resposta pública embaixo de um comentário (o `id` vem da timeline de `GET /inbox/{contactId}`).
Texto até 300. Nunca duas respostas da conta no mesmo comentário (de automação, da IA ou do
coordenador): `409 already_replied`. Resposta `{ sent: true, commentId, accountId, replyId }`.

## Fase E — CRM por conta (leitura)

Só leitura (chave `read` serve). Tudo é de **uma conta**: com mais de uma conta conectada,
`accountId` é obrigatório (`422 account_required`). A mesma pessoa em duas contas são dois
contatos, cada um com sua timeline e seu card.

### `GET /crm/pipeline?accountId=`
`{ accountId, pipeline: { id, name, stages: [{ id, name, position, kind: open|won|lost, humanOnly, cards, valueCents }] }, totals: { open, won, lost } }`.

### `GET /contacts/{id}/timeline?limit=`
Tudo de uma pessoa, do mais antigo ao mais novo: `{ contactId, accountId, timeline: [...] }`.
Itens `message` (`direction`, `kind`, `text`, `by`: contact | ai | team | automation,
`automation`, `error`), `comment` (`text`, `status`, `automation`) e `card` (`kind`: created |
moved | won | lost | reopened | note, `by`: human | ai | system, `fromStage`, `toStage`, `note`).
Até 200 mensagens (`limit` até 500), 50 comentários e 100 movimentos de card.

### `GET /activity?accountId=&since=&limit=`
O que aconteceu na conta desde `since` (ISO; padrão: últimas 24 h): `{ accountId, since,
comments: { total, byAutomation, byAi, sentToDm, unanswered }, events: [...] }`. Eventos, do
mais novo ao mais antigo: `contact.created` (com `origin: { channel, keyword, postId }`) e
`card.moved|won|lost|reopened|note` (com `contactId`, `username`, `by`, `fromStage`, `toStage`).
`comments` também traz `aiWaiting` (resposta da IA na fila) e `aiFailed`. `aiCommentQueue` lista
os últimos 20 comentários que o agente foi responder (`status`: pending | sending | sent | team |
skipped | failed, `dueAt`, `reply`, `attempts`, `reason`). A resposta sai no primeiro ciclo depois de
`dueAt` (cron a cada 10 min ou qualquer webhook novo): espera de 3 a 8 min + até 10 min do cron.
Falha do Instagram ou da IA tenta de novo em 5 e 15 min (3 tentativas no total); resposta
interrompida no meio (servidor parado) volta para a fila depois de 10 min.

## Fase E — escrita no CRM (aprovada pelo dono em 04/12)

Exige chave de leitura e escrita e `{ "confirmedByOwner": true }`. Sempre na conta do contato;
cada mudança fica em `coordinator_audit` com antes e depois.

### `POST /contacts/{id}/card`
Corpo `{ stageId, lostReason?, expectedUpdatedAt?, confirmedByOwner }`. Move o card da pessoa
para uma etapa do funil **da conta dela** (etapa de outra conta: 404). Etapa de perda exige
`lostReason` (até 200, `422 reason_required`). Com `expectedUpdatedAt` (o `updatedAt` lido),
se o card mudou nesse meio tempo responde `409 stale`. Conta como movimento de pessoa
(`by: human`). Resposta `{ contactId, accountId, card: { id, stageId, stage, status, updatedAt } }`.

### `POST /contacts/{id}/tags`
Corpo `{ add?: [], remove?: [], confirmedByOwner }` (até 10 em cada). Nomes normalizados em
minúsculas. A etiqueta é da conta do contato. Etiqueta tirada não volta sozinha pela IA.
Resposta `{ contactId, accountId, tags }`.

## Migration 0014 (feita) e CRM pelo telefone

- `contacts.phone_e164`: único na instalação, preenchido **por um gatilho do banco** a partir do campo `telefone` (a IA, o painel e a API passam todos por ele, sem mudar código). Normalização: 10–11 dígitos viram `+55…`; 12–13 dígitos começando com 55, ou número digitado com `+`, mantêm o país; o resto fica sem telefone. Telefone já usado por outro contato não duplica nem dá erro (o segundo fica sem). Apagar o campo limpa o telefone. Os telefones já salvos foram preenchidos na migration.
- `crm_links` (`contact_id`, `crm_system`, `external_crm_id`, `created_at`): um id por contato e CRM; o mesmo id externo não pertence a dois contatos do mesmo CRM.
- `ai_lessons.source` aceita `coordinator`.

## Planejado (não construído)

- **CRM pelo telefone:** `POST /crm/sync`, idempotente por `phone_e164 + contactId`. WhatsApp inbound fica fora da v1 (hoje é só o botão `wa.me`).
- **MCP:** servidor pequeno que repassa as mesmas chamadas HTTP desta API (nunca o banco), com a mesma chave.
- Modelo/teto por agente (hoje são globais), voz de saída, auto-onboarding.

## Regras do produto

- 1 conta = 1 agente; 1 agente = N contas do mesmo negócio e nicho; no máximo 10 agentes.
- O modelo entra num único lugar (`openrouter.ts`); o campo Modelo do painel é um id de modelo de API, nunca o assistente pessoal.
- Aprendizado segue o modo do agente: em `manual` nada vai ao prompt sem aprovação de uma pessoa; em `semi` e `auto` entra sozinho, com travas de conteúdo, origem e data, e o dono desliga ou exclui em 1 clique.
- Janela da Meta de 24h; follow-up 1 por janela, nunca depois de 23h, e só para contatos com origem (`source_channel`) e motivo (`source_intent`, o campo «interesse») registrados.

## Painel de posts (fase 1: leitura)

Posts ficam na tabela `social_posts`, sempre de uma conta conectada. Tudo filtrado por conta e dono; post de outra conta → 404.
Escrita (criar rascunho, aprovar, publicar, agendar) e interruptores vêm nas fases 2–4. Nada publica sem aprovação do dono.

### `GET /accounts/{accountId}/posts?status=draft,approved&limit=50&cursor=`
`status` aceita uma lista de `draft | approved | scheduled | published | failed` (outro valor → 422). `limit` padrão 50, máx. 100. Cursor opaco: use o `next` da resposta (inválido → 422).
`{ ok, accountId, posts: [{ id, accountId, type: image|video|reel|carousel, mediaUrls, caption, hashtags, firstComment, status, scheduledAt, approvedBy, approvedAt, attempts, error, mediaId, permalink, publishedAt, createdBy: panel|coordinator, createdAt }], next }`

### `GET /accounts/{accountId}/posts/{postId}`
`{ ok, post: { ...campos acima, preview: { type, accountId, caption, mediaUrls }, attemptsLog: [{ ok, error, at }] } }`. A prévia usa só o rascunho: legenda e depois hashtags, nada inventado.

### Fase 2: rascunho, aprovação e interruptores
Tudo com chave de escrita (chave `read` → `403 read_only_key`). Cada ação entra em `GET /activity` / `coordinator_audit` (`post.create`, `post.approve`, `post.delete`, `switch.set`).

**`POST /accounts/{accountId}/posts`** `{ type: image|video|reel|carousel, mediaUrls: [https…], caption?, hashtags?: "#a #b" | ["a","b"], firstComment?, scheduledAt? }`
Nasce sempre `draft`. Mídia só por link público https (jpg/jpeg para imagem; mp4/mov para vídeo e Reel; carrossel de 2 a 10 itens, imagem ou vídeo; nunca upload). Legenda + hashtags até 2200 caracteres, até 30 hashtags, hashtag só letras/números/_. Inválido → `422 validation` com o motivo e nada é salvo. `scheduledAt` (futuro, ISO) só é guardado; vale quando o post for aprovado e agendado (fase 4). Tamanho e duração do arquivo a Meta confere na publicação (fase 3). Resposta: `{ ok, post }`.

**`POST /accounts/{accountId}/posts/{postId}/approve`** `{ confirmedByOwner: true }` (sem ele → `422 owner_confirmation_required`). Só `draft` → `approved` (outro estado → `409 invalid_state`). Aprovar **não publica**. Registra quem aprovou e quando.

**`DELETE /accounts/{accountId}/posts/{postId}`** apaga rascunho, aprovado, agendado ou falho. Publicado → `422 invalid_state` (continua na rede).

**`GET /accounts/{accountId}/switches`** → `{ accountId, switches: { automation, posts, ads, publishing, like_comments }, explicit: {…}, defaults: {…} }`. `explicit` diz se alguém já ligou/desligou ou se é o padrão.
**`PATCH /accounts/{accountId}/switches`** `{ module, enabled, confirmedByOwner: true }` → mesma resposta do GET. Sem confirmação → 422.

Interruptores por conta (`account_switches`; 1 conta nunca afeta outra):
- `automation`: desligado, as automações de comentário/DM continuam salvas mas não disparam (comentário vira "ignorado", toque em botão não avança fluxo, passos agendados esperam). A IA de atendimento é outro módulo e segue.
- `posts`: desligado, post aprovado não publica nem agenda.
- `ads`: desligado, o Coordenador não cria nem altera anúncio da conta de anúncios vinculada a essa conta (`403 ads_disabled`). Conta de anúncios sem vínculo não tem interruptor para ler.
- `publishing` (mestre): desligado, nada é publicado por nenhum módulo, mesmo aprovado. Em anúncios vale para ligar e para subir orçamento (`422 publishing_disabled`; aprovação pendente fica `blocked`).
- Padrão sem registro: `automation` e `ads` ligados (comportamento de hoje); `posts` e `publishing` **desligados**. O mestre foi ligado pela migration só nas contas cujo anúncio vinculado já ligou algo ou mudou orçamento. Publicar exige mestre ligado **e** aprovação do item; `posts` também precisa estar ligado para posts. Com o mestre desligado, rascunhos continuam permitidos.
- `like_comments`: só em Páginas do Facebook. Desligado por padrão. Ligado (e com `automation` ligado), a Página curte cada comentário novo, no máximo 60 por hora; falha de curtida é registrada e não impede resposta pública nem DM.

### Fase 3: publicar agora (Instagram)
**`POST /accounts/{accountId}/posts/{postId}/publish`** (chave de escrita). Ordem fixa, sem pular passo:
1. o post é do dono, dessa conta, e **o dono já aprovou** (`approved_at`); senão `422 not_approved`.
2. interruptores da conta, **antes de qualquer chamada à Meta**: mestre desligado → `422 publishing_disabled`; módulo posts desligado → `422 posts_disabled`. Nada é enviado e o rascunho fica.
3. conta tem de ser Instagram (`instagram` ou `instagram_fb`; Página do Facebook → `422 unsupported_platform`, fase 5) e `status ok` (senão `409 account_not_ok`).
4. limite de publicação da Meta (`content_publishing_limit`): estourado → `429 rate_limited` com `Retry-After`, post mantido.
5. o post é "reservado" (`publishing`): duas chamadas nunca enviam o mesmo post (`409 publishing_in_progress`; reserva parada há mais de 10 min pode ser retomada).
6. container → espera a Meta terminar de processar → `media_publish` → permalink → primeiro comentário (texto exato aprovado).
Tipos: imagem (`image_url`); vídeo e Reel viram `media_type=REELS` com `video_url` (a Meta não aceita mais VIDEO no feed); carrossel: um container filho por item (`is_carousel_item`), espera todos, depois o pai `CAROUSEL`.
Respostas: `200 { ok, published: true, post }` (com `mediaId`, `permalink`, `publishedAt`); `202 { ok, processing: true }` se a Meta ainda processa (nada publicado; o container fica guardado e a próxima chamada continua dele, sem criar outro); `429` limite da Meta (código 4, 9, 17, 32, 613), post mantido; `409 meta_login_expired` login vencido; `502 meta_error` rejeição da Meta: post vira `failed` com o motivo da Meta (sem token), conteúdo preservado, e o dono pode publicar de novo. Cada tentativa vai em `attemptsLog` e a auditoria registra `post.publish` / `post.publish_failed`. Comentário que falha não desfaz o post (fica no `attemptsLog`). Post já publicado → `409 already_published`.
No painel, o botão "Publicar agora" aparece em post aprovado (ou falho) e segue as mesmas regras.
O status `publishing` é novo (migration 0030): `GET .../posts?status=publishing`.

### Fase 4: agendamento
**`POST /accounts/{accountId}/posts/{postId}/schedule`** `{ scheduledAt }` (chave de escrita). `scheduledAt` no futuro; sem fuso (`2026-12-10T15:00`) vale horário de Brasília (America/Sao_Paulo); com `Z` ou offset vale como escrito. Só post **aprovado pelo dono** (senão `422 not_approved`) e com os interruptores ligados **agora** (senão `422 publishing_disabled` / `posts_disabled`; conta de Página do Facebook → `422 unsupported_platform`). Passado ou data inválida → `422 validation`. Já agendado → `409`. Resposta: `{ ok, post }` com `status: scheduled`. Também aceita post `failed` que já tinha aprovação (reagendar).
**`POST /accounts/{accountId}/posts/{postId}/cancel-schedule`** `scheduled` → `approved` (limpa a data; o rascunho e a aprovação ficam). Outro estado → `409`.

Quem publica na hora é o ciclo do worker (`runCycle`; `/api/cron` e o webhook o executam), pelo mesmo caminho do "publicar agora":
- **nunca antes da hora**: só posts com `scheduledAt` vencido, na ordem da data marcada (máx. 5 por ciclo);
- aprovação e interruptores são conferidos **de novo na hora**: com o mestre (ou posts) desligado o post continua `scheduled` (nunca vira `failed`) e sai depois que o dono ligar. Isso vale também para um post atrasado: depois de ligar, ele sai mesmo passada a hora marcada;
- falha da Meta: o worker tenta de novo no máximo 2 vezes (3 tentativas no total), com 5 min de intervalo, e depois deixa `failed` com o motivo da Meta; o dono decide. Limite da Meta e Reel ainda processando não contam como falha: o post espera;
- a auditoria registra `post.schedule`, `post.cancel_schedule` e a publicação com origem `scheduler`.
No painel: post aprovado ganha campo de data/hora (Brasília) + "Agendar"; post agendado ganha "Cancelar agendamento".
Atenção: com cron externo de 10 em 10 minutos (cron-job.org), a publicação pode sair até ~10 min depois da hora marcada (nunca antes).

### Fase 5: Páginas do Facebook
Uma Página conectada é uma conta (`platform: facebook`) e usa os **mesmos endpoints** de posts, aprovação, interruptores, `publish` e `schedule`, sempre com o `accountId` da Página. Isolamento igual: posts da Página nunca aparecem em outra conta.
- Login: o da Página (`/api/facebook/connect` + `callback`), com o token da Página (não expira). Não é o login unificado do Instagram.
- Permissões: `pages_manage_posts` e `pages_read_engagement`. O que vale é o que a pessoa **de fato concedeu** (o callback grava `/me/permissions`, não o que pedimos). Sem elas a Página aparece como "sem permissão de publicação" no painel e `publish`/`schedule` respondem `422 missing_permission` sem enviar nada.
- Tipos aceitos na Página: `text` (só texto, legenda obrigatória, sem mídia), `image` (jpg, png, gif), `video`, `reel`. Carrossel não existe na Página; `text` não existe no Instagram (`422 validation`). Texto até 63206 caracteres.
- Fluxo de publicação por tipo: texto `POST /{page}/feed`; imagem `POST /{page}/photos` (`url`, `caption`); vídeo `POST /{page}/videos` (`file_url`, `description`); Reel `POST /{page}/video_reels` em 3 fases (`start` → upload por `file_url` em rupload.facebook.com → `finish` com `video_state=PUBLISHED`) e depois consulta `status` até `ready`. Reel ainda processando → `202` e a próxima chamada continua da fase em que parou (`container_id` guarda `fb:<video>[:done]`).
- Limite da Meta: 30 posts por API por Página em 24 h; contamos os nossos e respondemos `429` com `Retry-After` antes de enviar.
- Primeiro comentário, falha com motivo da Meta, tentativas, auditoria, interruptores e agendamento (worker) funcionam como no Instagram.

## Threads no painel de posts

Plano em fases (um PR por fase, cada uma com aprovação do dono): 1 conectar a conta, 2 publicar texto e imagem, 3 vídeo, 4 vários destinos por rascunho, 5 agendamento, 6 automação no Threads (gatilhos, responder comentários, link, lead; só com o que a API do Threads oferecer).

### Fase 1: conectar a conta Threads
- Conectar contas > cartão "Threads": o dono cola o ID e a chave secreta do **app do Threads** (Meta > Casos de uso > API do Threads > Configurações; não são os do Facebook/Instagram; ou `THREADS_APP_ID`/`THREADS_APP_SECRET`), e a URL de redirecionamento é `/api/threads/callback`.
- Login em `/api/threads/connect` (escopos `threads_basic`, `threads_content_publish`). A conta vira uma linha em `ig_accounts` com `platform = 'threads'` (`ig_user_id` = id do Threads), token de 60 dias cifrado, `webhooks_subscribed = false` (o Threads não tem webhook nesta fase). O worker renova o token (`th_refresh_token`) quando faltam menos de 15 dias.
- A tela mostra o que falta (`threads_content_publish` ausente, acesso vencido), nunca o token.
- Já funcionam por conta, sem mudança: `GET /accounts` (traz `platform: "threads"`) e os interruptores `automation`, `posts`, `ads`, `publishing`. Publicar no Threads ainda não existe (fase 2): nenhum endpoint de post aceita a conta Threads até lá.
- Limites da Meta registrados em `src/server/threads.ts` (`THREADS_LIMITS`): texto 500 caracteres, 250 posts/24 h, imagem 8 MB, vídeo 5 min e 1 GB, carrossel 20 itens.

### Fase 2: publicar texto e imagem no Threads
- Mesmos endpoints dos outros destinos, com o `accountId` da conta Threads: `POST /accounts/{accountId}/posts` (rascunho), `.../approve` (`confirmedByOwner:true`), `.../publish`, `GET/DELETE`. Chave read-only → 403 em escrita.
- Tipos aceitos na conta Threads: `text` e `image` (jpg/png, link público https) e, desde a fase 3, `video`; `reel` e `carousel` dão 422. Texto + hashtags até 500 caracteres; `firstComment` (até 500) sai como resposta ao próprio post.
- Fluxo (igual ao Instagram): contêiner `POST /{user-id}/threads` → espera `status = FINISHED` (`GET /{container-id}?fields=status,error_message`) → `POST /{user-id}/threads_publish` → `permalink`. Ainda processando: 202 e a próxima chamada continua do mesmo contêiner. Token vai no cabeçalho `Authorization`, nunca na URL.
- Antes de qualquer chamada à Meta: aprovação do dono deste post, interruptores `publishing` e `posts` da conta (`422 publishing_disabled` / `posts_disabled`), permissão `threads_content_publish` (`422 missing_permission`), limite de publicação da Meta (`threads_publishing_limit`, `429 rate_limited` com `Retry-After`).
- Falha da Meta: o post vira `failed` com o motivo e o rascunho fica; token vencido → `409 meta_login_expired`.
- `GET /accounts` agora devolve `platform: "threads"` para essas contas.
- Agendar em Threads: ver fase 5.

### Fase 3: vídeo no Threads
- Conta Threads agora também aceita `type: "video"` (um link público https de `.mp4` ou `.mov`; `reel` e `carousel` seguem 422). Limites da Meta (em `THREADS_LIMITS`): até 5 minutos e 1 GB.
- Mesmo fluxo da imagem, com `media_type=VIDEO` e `video_url`. Vídeo demora para processar: se passar da espera da chamada, `publish` responde **202** e a próxima chamada continua do mesmo contêiner (nunca cria outro nem publica antes de `FINISHED`). Se a Meta recusar o vídeo, o post vira `failed` com o motivo e o rascunho fica.

### Fase 4: vários destinos por rascunho
- `POST /accounts/{accountId}/posts` aceita `destinations: ["<accountId>", …]` (outras contas do dono; a conta do caminho entra sempre; no máximo 5). Cria **um rascunho por destino**, cada um na sua conta, com o mesmo `groupId`. Cada destino tem a sua aprovação (`.../approve`), o seu envio (`.../publish`), o seu status, o seu erro e os seus agendamentos: publicar em um nunca publica nos outros, e um que falha não bloqueia os demais.
- Resposta `200`: `{ ok, groupId, posts: [post, …] }`. Tudo é conferido antes: cada destino precisa ser conta do dono, com os interruptores `posts` **e** `publishing` ligados, e aceitar o post pelas regras do seu tipo de conta (ex.: Instagram só jpg, Threads também png; carrossel só Instagram; texto só Facebook/Threads). Se um destino for recusado, `422` com `destinations: [{ accountId, platform, ok, error }]` e **nada é criado**.
- `GET /accounts/{accountId}/posts/{postId}` traz `siblings` (os outros destinos do mesmo rascunho: conta, plataforma, status, erro, link) e cada post traz `groupId`. Chave read-only → 403. Excluir um rascunho não afeta os irmãos.
- O Instagram **não** publica no Threads sozinho: o Threads só recebe post quando é listado em `destinations`. A API da Meta não oferece cross-post automático, então não existe essa opção.
- Painel: o formulário de novo rascunho lista, com checkbox, as outras contas que têm Posts e Publicação ligados; os cartões mostram o status de cada destino irmão.

### Fase 5: agendamento no Threads
- `POST /accounts/{accountId}/posts/{postId}/schedule` (`{ scheduledAt, confirmedByOwner:true }`) e `.../cancel-schedule` agora valem para a conta Threads, com as mesmas regras do Instagram e do Facebook: precisa da aprovação do dono do post, dos interruptores `posts` e `publishing` ligados **na hora de agendar** (`422 publishing_disabled` / `posts_disabled`) e da permissão `threads_content_publish` (`422 missing_permission`). Chave read-only → 403.
- O worker (`/api/cron`, a cada 10 min) publica o post vencido pelo mesmo `publishNow` do clique: nunca antes da hora; confere de novo aprovação e interruptores no momento do envio (desligado → continua `scheduled`, nunca `failed`, e sai quando o dono ligar); falha da Meta → até 3 tentativas, 5 min entre elas, depois `failed` com o motivo e o rascunho mantido; limite da Meta ou vídeo ainda processando não são falha.
- Num rascunho com vários destinos, cada destino agenda e publica por conta própria: um que falha não impede o outro.
- Com isso as fases de publicação (1 a 5) estão completas; a automação no Threads (fase 6) é um pedido à parte.

## Automação no Threads (fase 6)

O que a API do Threads oferece (conferido na documentação da Meta em 05/12/2026): ler as respostas de um post (`GET /{post-id}/conversation`, todas as profundidades, e `/replies`), **webhook só do campo `replies`** (exige `threads_read_replies` com Advanced Access e empresa verificada), e responder com `reply_to_id` (exige `threads_manage_replies` e ser dono do post raiz). **Não existe mensagem direta (DM) na API do Threads**: toda resposta e todo link vai em público, na resposta ao comentário. Nada aqui promete DM.

Subfases (um PR cada, com ok do dono): 6a receber respostas (feita); 6b gatilhos por palavra-chave com resposta pública e link; 6c responder qualquer comentário (feita); 6d captura de lead (feita).

### Fase 6a: receber respostas (só leitura, ninguém recebe resposta ainda)
- Conectar contas: a conexão agora pede também `threads_read_replies` e `threads_manage_replies`. Perfis conectados antes só publicam; o cartão mostra, à parte, que faltam as permissões de respostas (reconectar). Publicar não depende delas.
- Duas entradas, as duas gravam em `threads_replies` (migração 0040), uma linha por resposta e conta:
  - **Leitura** (funciona só com a permissão): a cada ciclo do worker (`/api/cron`) lê a conversa dos posts dos últimos 7 dias (até 15) de cada conta Threads com o interruptor `automation` ligado e as permissões de respostas, no máximo uma vez a cada 5 minutos por conta e 5 contas por ciclo.
  - **Webhook** `POST /api/webhooks/threads` (verificação `GET` com o mesmo Verify token dos outros; assinatura `X-Hub-Signature-256` com a chave do app do Threads; sem assinatura válida → 403). Campo `replies`, tópico Moderate. A conta é achada pelo id do Threads de quem recebeu a resposta.
- Nunca grava resposta da própria conta nem resposta escondida; cada resposta uma vez por conta; com o interruptor `automation` desligado nada é lido nem guardado. Tudo isolado por conta.
- `GET /accounts/{accountId}/threads/replies?status=new|ignored|matched|replied|failed&limit=50` (leitura): `{ replies: [{ id, replyId, postId, repliedToId, username, text, permalink, repliedAt, source, status, error }] }`. Conta que não é Threads → 422.

### Fase 6b: gatilhos por palavra-chave (resposta pública com o link)
O Threads não tem DM na API: o gatilho **responde em público**, embaixo da resposta da pessoa, com o texto do dono (o link vai nele). Isso aparece no código (`delivery: "public_reply"`) e na tela (Conectar contas > Threads > Automação por palavra-chave).
- `GET /accounts/{accountId}/threads/triggers` e `GET .../triggers/{triggerId}` (leitura). `POST .../triggers` cria (nasce **desligado e sem aprovação**): `{ name, keywordsInclude: [..], keywordsExclude?: [..], postScope?: "all"|"specific", mediaIds?: [..], replyText }` (até 500 caracteres; ao menos uma palavra; `specific` exige `mediaIds`). `PATCH .../triggers/{triggerId}` edita e **tira a aprovação** (desliga). `POST .../triggers/{triggerId}/approve` `{ confirmedByOwner: true }` liga (sem o sim do dono → 422 `owner_confirmation_required`). `POST .../disable` desliga (e tira a aprovação). `DELETE .../triggers/{triggerId}`. Chave read-only → 403 em toda escrita; tudo auditado em `coordinator_audit` (`threads_trigger.*`).
- O worker responde só quando: o gatilho está ligado e aprovado, o interruptor `automation` da conta está ligado, a conta tem `threads_manage_replies`, a resposta é de outra pessoa, num post da conta e tem no máximo 24 h. Palavra inteira (sem acento, sem maiúscula): `link` casa com "me manda o link!" e não com "linkedin"; palavra de `keywordsExclude` sempre vence. **Uma resposta pública por pessoa, por post e por gatilho** (índice único antes de enviar), no máximo 60 respostas por hora por conta (as demais esperam o próximo ciclo), até 10 por ciclo. Falha da Meta: a resposta fica `failed` com o motivo (sem token) e as outras seguem. Resposta que nenhum gatilho cobre fica `ignored` (a fase 6c pode respondê-la).
- `GET .../threads/replies` agora mostra o resultado de cada resposta: `matched`, `replied`, `failed`, `ignored`.

### Fase 6c: responder qualquer comentário (agente de IA, em público)
Também em público (sem DM na API do Threads; `delivery: "public_reply"`). Por conta, **nasce desligado**; só o sim do dono liga. Usa o agente de IA vinculado à conta (sem agente → 422 `no_agent`) e só a base de conhecimento dele.
- `GET /accounts/{accountId}/threads/auto-reply` → `{ autoReply: { enabled, approvedBy, approvedAt, hasAgent, delivery } }`. `POST .../auto-reply/approve` `{ confirmedByOwner: true }` liga (sem o sim → 422 `owner_confirmation_required`). `POST .../auto-reply/disable` desliga e tira a aprovação (não precisa de sim). Chave read-only → 403; auditado (`threads_auto_reply.approve|disable`). Também no painel: Conectar contas > Threads > "Responder todos os comentários".
- O worker responde só quando: está ligado e aprovado, o interruptor `automation` da conta está ligado, a conta tem `threads_manage_replies` e um agente, a resposta é de outra pessoa (nunca as da própria conta), num post da conta, tem no máximo 24 h e **nenhum gatilho por palavra a pegou** (gatilho aprovado sempre vai primeiro). **Uma resposta por pessoa por post** (índice único; quem já recebeu resposta de gatilho no post não recebe outra), espera de **3 a 8 minutos** antes de responder, no máximo 60 por hora por conta (somado aos gatilhos).
- A IA recebe o texto do post e o comentário e responde em até 2 frases curtas. Se a base não cobre o assunto, ou o texto traria promessa, diagnóstico, link, telefone ou preço, **fica em silêncio** e a resposta fica `ignored` (`error: "auto-reply skipped: left for the team…"`): em público não se convida para DM, porque não existe. Falha da Meta ou da IA: `failed` com o motivo (sem token), sem nova tentativa; resposta presa em envio por mais de 10 min vira `failed` (nunca é reenviada).
- `GET .../threads/replies` mostra `queued`, `sending`, `replied` (com `auto_text`), `failed`, `ignored`.

### Fase 6d: captura de lead no Threads
Quem recebe resposta da automação (gatilho por palavra ou agente de IA) vira **contato da conta Threads** (o CRM é por conta conectada): `source_channel = "threads"`, `source_post_id` = o post, `source_keyword` = a palavra que disparou (vazio quando foi a IA), `source_intent` = as próprias palavras da pessoa (até 200 caracteres) e um cartão no funil da conta. Um contato por usuário por conta (chave `threads:<usuario>`, sem duplicar); o primeiro toque manda na origem. No gatilho o lead nasce quando o gatilho pega a resposta; no agente de IA, só quando a resposta pública realmente sai (o que ficou "para a equipe" não vira lead). Aparece em `GET /contacts` e no funil como qualquer outro; nada de DM (o contato não tem canal de mensagem direta).

## Meta Ads — leitura e criação pausada

O dono conecta em **Anúncios** (`ads_read` para ler; `ads_management` para o Coordenador criar
pausado) e vincula cada conta de anúncio a uma conta conectada, para os números nunca se
misturarem. Nada gasta sem a aprovação do dono: o Coordenador só cria pausado.

### `GET /ads/accounts?accountId=`
`{ connected, expiresAt, adAccounts: [{ id: "act_…", name, currency, accountId, status }] }`. Com
`accountId`, só as contas de anúncio vinculadas a essa conta conectada.

### `GET /ads/campaigns?adAccountId=act_…&period=today|last_7d|last_30d`
Lido na hora da Meta: `{ adAccountId, name, currency, accountId, period, totals { spend,
impressions, clicks }, campaigns: [{ id, name, status, objective, dailyBudget, lifetimeBudget,
spend, impressions, reach, clicks, result { type, count, costPer } }] }`. Valores na moeda da conta
(orçamento já dividido dos centavos; `null` quando o orçamento fica nos conjuntos). `result` é a
primeira ação que existir nesta ordem: conversa iniciada no direct, lead, lead do formulário, lead
do pixel, clique no link. O alcance não é somado entre campanhas (a mesma pessoa vê várias).
Erros: `422 validation`, `404` (conta de anúncio de outro dono ou não listada), `409 not_connected`,
`409 meta_login_expired` (o login de 60 dias venceu: o dono conecta de novo), `409 meta_permission`,
`502 meta_error`. O token nunca aparece nas respostas.

### `GET /ads/report?adAccountId=act_…&period=…&level=campaign|adset|ad[&campaignId=][&adsetId=][&accountId=]`
O mesmo relatório descendo a árvore da Meta: campanhas, conjuntos ou anúncios. `campaignId` filtra
conjuntos e anúncios de uma campanha; `adsetId` filtra anúncios de um conjunto. Com `accountId`, a
conta de anúncio precisa estar vinculada a essa conta conectada (senão `404`). Resposta:
`{ adAccountId, name, currency, igAccountId, period, level, campaignId, adsetId, totals { spend,
impressions, clicks, leads, conversations, costPerLead, costPerConversation }, rows: [{ level, id,
name, campaignId, adsetId, status, objective, dailyBudget, lifetimeBudget, spend, impressions,
reach, clicks, result, leads, conversations, costPerLead, costPerConversation }] }`. `leads` é a
primeira contagem de lead que existir (lead, lead do formulário, lead do pixel; nunca somadas);
`conversations` é conversa iniciada por mensagem; custo = gasto ÷ quantidade, `null` sem nenhuma.
Em conjuntos, `objective` é a meta de otimização. `/ads/campaigns` continua igual.

### `POST /ads/accounts/{adAccountId}/link` `{ accountId: uuid | null, reason? }`
Vincula a conta de anúncio a uma conta conectada do dono (`null` desvincula). A conta conectada
precisa ser do mesmo dono (`404 account_not_found`), então os números nunca se misturam. Fica no
registro (`/ads/actions`, `kind: link|unlink`) com o nome da chave. Liberado pela Akane em 04/12.
Vincular conta a agente de IA é outra coisa e continua exigindo o sim do dono.

### `GET /ads/policy?adAccountId=act_…`
O que o dono permite nessa conta de anúncio: `{ policy: { adAccountId, autonomy, dailyCap,
monthlyCap, currency, igAccountId, isDefault, updatedAt } }`. `autonomy`: `suggest` (só lê e
sugere), `approve` (cria tudo pausado; ativar, publicar ou aumentar gasto espera aprovação do
dono) ou `auto` (age sozinho dentro dos tetos). Tetos na moeda da conta, aplicados pelo servidor
em qualquer nível. Sem nada salvo: `approve`, 30 por dia, 1000 por mês (`isDefault: true`). Só o
dono muda, na página Anúncios: não há endpoint de escrita para isso.

### `GET /ads/actions?adAccountId=act_…&limit=50`
Registro do que foi pedido ou feito nessa conta, mais novo primeiro: `{ actions: [{ id, kind,
targetType, targetId, status (pending|approved|rejected|done|failed|blocked), requestedBy
(owner|coordinator), keyName, reason, before, after, error, createdAt, decidedAt }] }`.

### Criar (sempre PAUSADO): `POST /ads/campaigns`, `POST /ads/adsets`, `POST /ads/ads`
Chave de leitura e escrita. Exige que o login da Meta tenha `ads_management` (senão `409
meta_write_permission`: o dono conecta de novo com uma configuração que a inclua). Antes de chamar
a Meta, o servidor aplica as regras do dono: `suggest` → `403 autonomy_suggest`; orçamento diário
acima do teto → `422 cap_exceeded`. Tudo nasce `PAUSED`: nada gasta. Cada tentativa (feita,
bloqueada ou com erro da Meta) vai para `/ads/actions`. Resposta `201 { id, status: "PAUSED",
actionId }`. `reason` (opcional) explica o porquê e fica no registro.

- `/ads/campaigns`: `{ adAccountId, name, objective (OUTCOME_LEADS, OUTCOME_ENGAGEMENT,
  OUTCOME_TRAFFIC, OUTCOME_AWARENESS, OUTCOME_SALES, OUTCOME_APP_PROMOTION), dailyBudget?,
  specialAdCategories?, reason? }`. Sem `dailyBudget`, o orçamento fica nos conjuntos.
- `/ads/adsets`: `{ adAccountId, campaignId, name, optimizationGoal, targeting, dailyBudget?,
  billingEvent? (IMPRESSIONS), bidStrategy? (LOWEST_COST_WITHOUT_CAP), destinationType?,
  promotedObject?, startTime?, reason? }`. `targeting` e `promotedObject` vão como a Meta define.
- `/ads/ads`: `{ adAccountId, adsetId, name, creativeId? | creative { pageId, instagramUserId?,
  message, link (https), imageUrl? | imageHash?, headline?, description?, callToAction? },
  reason? }`. Com `creative`, o criativo é criado antes do anúncio.

### Ligar, pausar e orçamento
- `POST /ads/{campaigns|adsets|ads}/{id}/status` `{ adAccountId, status: ACTIVE|PAUSED, reason? }`
- `POST /ads/{campaigns|adsets}/{id}/budget` `{ adAccountId, dailyBudget, reason? }`

Pausar e baixar orçamento rodam na hora (`200 { done: true }`). Ligar e aumentar orçamento podem
gastar: o servidor calcula o orçamento diário da conta depois da mudança (campanhas ligadas, com
orçamento próprio ou dos conjuntos ligados, lido na hora da Meta) e aplica as regras do dono.
Acima de um teto → `422 cap_exceeded` (vale também no modo autônomo). No modo `approve` →
`202 { pending: true, actionId, dailyTotalBefore, dailyTotalAfter, dailyCap, monthlyCap }`: o dono
aprova ou recusa na página Anúncios, e na aprovação os tetos são conferidos de novo com números
novos. No modo `auto`, dentro dos tetos, roda na hora. `suggest` → `403 autonomy_suggest`.
Acompanhe em `/ads/actions` (`pending` → `done`, `rejected`, `blocked` ou `failed`).

## Conector MCP

`POST /api/mcp` (fora de `/api/coordinator/v1`) fala MCP por HTTP (Streamable HTTP, respostas
JSON, sem sessão). Usa a mesma chave da API no cabeçalho `Authorization: Bearer <chave>`: sem
chave válida, nada responde (nem `initialize`). Cada ferramenta vira uma chamada à API com a mesma
chave, então valem as mesmas regras: chave só de leitura só lê, `confirmedByOwner` só depois do sim
do dono, anúncios nascem pausados e gasto espera a aprovação e os tetos.

Ferramentas: `plugchat_health`, `plugchat_accounts`, `plugchat_report_daily`, `plugchat_inbox`,
`plugchat_contacts`, `plugchat_contact_timeline`, `plugchat_crm_pipeline`, `plugchat_activity`,
`plugchat_ads_accounts`, `plugchat_ads_report`, `plugchat_ads_policy`, `plugchat_report_weekly`, `plugchat_report_monthly`, `plugchat_catalog`, `plugchat_inbox_state`, `plugchat_contact_field`, `plugchat_card_value`, `plugchat_funnel_stage`, `plugchat_catalog_change`, `plugchat_automation_duplicate`, `plugchat_automation_delete`, `plugchat_knowledge_draft`, `plugchat_api_get` (qualquer
GET desta API) e `plugchat_api_write` (POST, PATCH ou DELETE desta API).

Exemplo no Claude Code (troque `<SUA_CHAVE>` pela chave gerada em Atendente IA › Coordenador):

```
claude mcp add --transport http plugchat https://fchat-gilt.vercel.app/api/mcp --header "Authorization: Bearer <SUA_CHAVE>"
```

Clientes que só aceitam conector com login OAuth (como os conectores personalizados do claude.ai
na web) ainda não funcionam: este conector usa chave no cabeçalho.

## Skills de um agente (fase 4)

Uma skill é uma pasta de instruções do agente (`name`, `description` que diz o que faz e quando usar, `body`). O prompt leva sempre o índice (nome + descrição) das skills ligadas e o corpo só das que casam com o assunto (máx. 3 por turno). Nome: minúsculas e hífens, até 64 caracteres. Descrição: até 1.024. Corpo: até 18.000 caracteres; acima disso é 422, nada é cortado. O corpo não pode mandar a IA ignorar as regras (422 `forbidden_content`). Máx. 50 skills por agente.

- `GET /agents/{id}/skills`: lista (sem corpo; traz `bodyLength`, `version`, `enabled`, `learningMode`).
- `GET /agents/{id}/skills/{name}`: uma skill com o corpo.
- `POST /agents/{id}/skills` `{ name, description, body, enabled?, learningMode?, confirmedByOwner? }`: nasce **desligada**. 409 se o nome já existe no agente.
- `PATCH /agents/{id}/skills/{name}` `{ description?, body?, enabled?, learningMode?, confirmedByOwner? }`: o nome não muda. `version` sobe quando descrição ou corpo mudam.
- `POST /agents/{id}/skills/{name}/disable`: desliga (não precisa de aprovação).
- `DELETE /agents/{id}/skills/{name}` `{ confirmedByOwner: true }`: apaga; as lições da skill ficam como lições soltas do agente.

Precisam de `confirmedByOwner: true` (só depois do ok do dono): ligar uma skill, editar descrição ou corpo de uma skill ligada, deixar uma skill aprender sozinha (`learningMode` `semi` ou `auto`; `null` = segue o modo do agente) e apagar. Chave só de leitura: 403 em qualquer escrita. Sempre filtrado pelo agente do dono: skill de outro agente é 404. Toda escrita vai para `coordinator_audit` (`skill.create|update|disable|delete`) com tamanhos e versão, nunca o texto.

Fase 5: o painel (Atendente IA > Skills) usa a tabela `ai_skill_versions` (migração 0043): cada texto salvo de uma skill, por versão, inclusive os criados e editados por esta API; restaurar grava a versão antiga como versão nova.

Fase 6: biblioteca de skills genéricas (`src/server/ai/skill-library.ts`, espelho de `docs/skills`; um teste falha se divergirem). No painel, "Instalar" copia a skill para o agente, **desligada**; a skill guarda `library_name` e `library_version` (migração 0044). Se a biblioteca tiver versão mais nova, a skill mostra um aviso e continua funcionando como está; "Atualizar" troca o texto e deixa o anterior no histórico. A API do Coordenador não instala nem atualiza da biblioteca (o dono faz no painel).
## Estado da conversa (inbox)

**`POST /inbox/{contactId}/state`** (chave de escrita) `{ read?: true, status?: "open"|"closed", starred?: boolean, remindInHours?: 1..720|null, aiMode?: "auto"|"human", confirmedByOwner? }`. Os mesmos botões da caixa de entrada. Só devolver a conversa à IA (`aiMode: "auto"`) exige `confirmedByOwner: true` (sem ele → `422 owner_confirmation_required`); deixar com a equipe (`human`), encerrar, estrela e lembrete não pedem. Resposta `{ ok, contactId, accountId, state: { unread, status, starred, remindAt, aiMode } }`. Auditado como `inbox.state`.

## Catálogo de contatos (etiquetas, campos, segmentos)

Os mesmos recursos da tela Contatos. Etiquetas e campos valem para todas as contas do dono ao mesmo tempo, como no painel. Tudo auditado. Chave só de leitura → `403 read_only_key` nas escritas.

- **`GET /catalog`** → `{ tags: [{ name, contacts, byAi, color }], fields: [{ key, label, type, options, filled }], segments: [{ id, name, filter }], tagColors, fieldTypes }`.
- **`POST /contacts/{id}/field`** `{ key, value, confirmedByOwner: true }`: grava o valor de um campo do contato (texto vazio apaga). Campo de escolha só aceita uma das opções. Sem o sim do dono → `422 owner_confirmation_required`.
- **Etiquetas**: `POST /catalog/tags` `{ name }` cria (livre). `PATCH /catalog/tags` `{ name, rename?, color?: blue|green|orange|violet|yellow|red|gray|null, confirmedByOwner }` (renomear para um nome que já existe junta as duas). `DELETE /catalog/tags` `{ name, confirmedByOwner }`.
- **Campos**: `POST /catalog/fields` `{ label, type?: text|number|date|boolean|email|url|phone|choice, options?: [2 a 12 textos] }` cria (livre; nome repetido → `409 exists`). `PATCH /catalog/fields` `{ key, label, confirmedByOwner }` renomeia. `DELETE /catalog/fields` `{ key, confirmedByOwner }` apaga o campo e os valores dele em todos os contatos.
- **Segmentos**: `POST /catalog/segments` `{ name, filter: { q?, tag?, source?, email?, optIn? } }` cria (livre, até 20). `DELETE /catalog/segments` `{ id, confirmedByOwner }`.

O identificador de etiqueta, campo e segmento vai no corpo (não na URL), inclusive no `DELETE`.

## Funil: etapas e valor do cartão

Os ids vêm de `GET /crm/pipeline`. Cada etapa é do funil de uma conta. Chave só de leitura → `403`. Tudo auditado.

- **`POST /crm/stages`** `{ pipelineId, name }` adiciona uma etapa aberta (livre; até 12 etapas, nome até 40).
- **`PATCH /crm/stages`** `{ stageId, name?, humanOnly?, move?: -1|1, confirmedByOwner }`: renomear e "só humano" (que impede a IA de mover cartões dali) exigem `confirmedByOwner: true`; só mover para cima/baixo é livre.
- **`DELETE /crm/stages`** `{ stageId, confirmedByOwner }` só apaga etapa vazia (`409 not_empty`) e nunca a última etapa aberta (`409 last_open`).
- **`POST /contacts/{id}/value`** `{ value: reais|null, title?, confirmedByOwner: true }` muda o valor do cartão (mantém o título se não mandar um).

## Automações e conhecimento

- **`POST /automations/{id}/duplicate`** `{ name? }` cria uma cópia em **rascunho** (padrão "nome (cópia)"). Automação desenhada no editor visual não é copiada pela API ainda (`422 unsupported`).
- **`DELETE /automations/{id}`** `{ confirmedByOwner: true }` apaga (e para, se estava no ar).
- **`POST /agents/{id}/knowledge/draft`** `{ url?, useInstagram? }` lê o site e/ou o Instagram da conta e devolve `{ draft, sources, saved: false }`. Não salva nada; para salvar, `PATCH /agents/{id}` `{ knowledge }`. Gasta um pouco do orçamento de IA; sem chave do OpenRouter → `409 no_ai_key`.
- Histórias (resposta e menção) já eram cobertas: `POST /agents/{id}/triggers` com `kind: story_reply | story_mention`.

## Relatórios semanal e mensal

- **`GET /report/weekly?date=YYYY-MM-DD&accountId=`**: os 7 dias que terminam em `date` (padrão hoje, São Paulo).
- **`GET /report/monthly?month=YYYY-MM&accountId=`**: o mês (padrão o atual, até hoje).
- Resposta: `{ kind, label, period, previousPeriod, accounts: [{ ...relatório da conta, changePct: { conversations, comments, newContacts, leads, handoffs, won, aiSpendUsd }, previous }], spendWithoutAccountUsd }`. `changePct` é `null` quando não havia nada antes. Contas nunca se misturam.
