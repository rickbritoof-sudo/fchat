# Referência secundária — GoHighLevel, só SaaS Mode (comportamento visível)

Licença: proprietário. Nenhum código lido. **Conferida em 2026-12-04 só na central de ajuda
pública** (SaaS Mode, rebilling e carteiras/wallets):
https://help.gohighlevel.com/support/solutions/articles/155000001156-what-is-saas-mode e
https://help.gohighlevel.com/support/solutions/articles/155000002095-rebilling-reselling-and-wallets-explained.
Não conferida em conta de teste. Escopo limitado ao SaaS Mode; o resto do produto não foi explorado.

## Comportamento
- Uma conta de agência cria **subcontas** (uma por cliente), isoladas entre si, com
  marca própria.
- Agência define planos e preços; cada subconta é cobrada por assinatura e por **uso**
  (mensagens, IA, ligações); a agência revende com margem (**rebilling**) sobre o custo da
  plataforma. O uso é debitado de uma **carteira pré-paga** da subconta (wallet), recarregada
  pelo cartão do cliente; a agência define o multiplicador de margem por serviço.

## Para o Plugchat
Hoje a Akane planeja uma instalação por clínica (Vercel própria), o que isola dados por
construção, mas não dá cobrança por uso nem painel central. Se um dia houver painel de
agência: subcontas = instalações registradas, uso de IA já medido em `ai_usage`.
- Não implementar agora. **Antes de qualquer revenda, resolver a Commons Clause do fchat
  (ver README).**
