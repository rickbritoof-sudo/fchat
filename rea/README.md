# rea/ — fichas de comportamento (clean room)

Fase atual: **só fichas e relatório**. Nenhuma tabela, endpoint ou tela foi criada. O Agente
principal (Sares), o Agente Rick 10x e a API do Coordenador não foram tocados.

Cada ficha descreve **o que um sistema de referência faz** (telas, estados, regras, gatilhos,
campos, o que o agente faz). Nenhuma ficha cola código, tela ou texto do sistema original.
Depois da ficha, a implementação no Plugchat é feita do zero, no nosso código e na nossa
linguagem.

## Método

1. Ler/estudar cada referência só dentro do que a licença permite (tabela abaixo).
2. Escrever a ficha do módulo, com a licença da referência registrada nela.
3. Só depois implementar no Plugchat, do zero.
4. Nunca remover ou alterar avisos de licença, autoria ou copyright do código original do
   Plugchat/fchat (`LICENSE`, `README`, `TERMS.md`). Ver "Licença do próprio Plugchat" abaixo.

## Como estas fichas foram feitas (e o que NÃO foi feito)

- DeskcommCRM: li o repositório clonado (código, `ARCHITECTURE.md`, `baseline.sql`,
  migrações) em 2026-12-04. **Não instalei nem rodei o sistema** (exigiria Supabase, WAHA e
  extensões do Postgres, e o método pede homologação com dados fictícios). Por isso as fichas
  dizem "pelo código", não "vi funcionando". A conferência visual fica para uma etapa em
  ambiente de homologação, se a Akane quiser.
- Twenty: só conferi a licença (arquivo `LICENSE`). Não li o código. A ficha usa o conceito
  público de objetos/campos/workflows definidos em código.
- Kommo e GoHighLevel: proprietários. Nenhum código lido. As fichas foram conferidas na
  documentação pública de cada produto (links nas fichas), mas **não numa conta de teste**.
- Revisão (thread Opus, 2026-12-04): conferi de novo no clone do DeskcommCRM a licença MIT,
  a ausência de `ai_actions_log`, os stubs `SELECT 1;` das migrações (inclusive 0013),
  a RLS de `ai_chunks`, o `retrieve_top_k_chunks` `SECURITY DEFINER` e o motor de regras
  consumindo o `event_log`. Tudo bate com as fichas.

## Licenças por referência

| Referência | Licença | O que permite | O que proíbe / cuidado | Como tratamos |
|---|---|---|---|---|
| DeskcommCRM | MIT (`LICENSE`, © 2026 Rafael Melgaço, conferido no clone) | Ler, copiar, modificar, vender, desde que mantenha o aviso | Remover o aviso de copyright se copiar trechos | Lemos o código; implementamos do zero, sem copiar trechos |
| Twenty | AGPL-3.0, com arquivos marcados `/* @license Enterprise */` sob licença comercial e pacotes MIT (CLI/SDK, twenty-ui, twenty-apps) | Estudar, usar sob AGPL | Copiar código AGPL/Enterprise para projeto fechado | Só conceito e comportamento. Não lemos nem copiamos código |
| Kommo | Proprietário | Usar o produto pela conta | Copiar código, tela ou texto | Só comportamento visível |
| GoHighLevel | Proprietário | Usar o produto pela conta | Copiar código, tela ou texto | Só comportamento visível, só SaaS Mode |

Conferido em 2026-12-04 (revisão): a permissão adicional do `LICENSE` do Twenty é a "Twenty
Application Exception" (AGPL seção 7): um aplicativo que só conversa com o Twenty pelas APIs,
webhooks e SDKs publicados, sem incorporar nem modificar o código dele, pode ter licença
fechada. Isso não muda nada para nós: o Plugchat não usa o Twenty, só o conceito.

## Licença do próprio Plugchat

O `fchat` tem origem em `paidbyfacu/fchat`. O `LICENSE` do repositório começa com a
**Commons Clause** (proíbe "Sell" o software, incluindo hospedagem e consultoria/suporte
cobrados) sobre a licença base. Modificar o código não apaga a licença original nem a
restrição de venda. Não assumir que "mexi bastante, então é nosso". Isso já estava registrado
na avaliação de 02/12 (uso só para a própria Sares) e continua valendo: **o CRM construído em
cima do fchat herda essa restrição enquanto usar código do fchat**. Dúvida em aberto para o
dono: revender o CRM exige código próprio do zero ou autorização de quem detém a licença
original.

## Índice

| Ficha | Referência |
|---|---|
| [01-inbox.md](01-inbox.md) | DeskcommCRM |
| [02-funil-kanban.md](02-funil-kanban.md) | DeskcommCRM |
| [03-agente-ia-rag-handoff.md](03-agente-ia-rag-handoff.md) | DeskcommCRM |
| [04-auditoria-da-ia.md](04-auditoria-da-ia.md) | DeskcommCRM |
| [05-contatos-e-origem.md](05-contatos-e-origem.md) | DeskcommCRM + lacunas do Plugchat |
| [06-pagamentos-e-recuperacao.md](06-pagamentos-e-recuperacao.md) | DeskcommCRM |
| [07-automacoes-evento-regra.md](07-automacoes-evento-regra.md) | DeskcommCRM (QUANDO/SE/ENTÃO) |
| [ref-twenty.md](ref-twenty.md), [ref-kommo.md](ref-kommo.md), [ref-gohighlevel.md](ref-gohighlevel.md) | secundárias |
| [RELATORIO.md](RELATORIO.md) | tabela final e respostas às duas perguntas |
