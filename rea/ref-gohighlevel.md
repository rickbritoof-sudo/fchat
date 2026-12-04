# Referência secundária — GoHighLevel, só SaaS Mode (comportamento visível)

Licença: proprietário. Nenhum código lido. **Ficha de conhecimento público, não conferida em
conta de teste.** Escopo limitado ao SaaS Mode; o resto do produto não foi explorado.

## Comportamento
- Uma conta de agência cria **subcontas** (uma por cliente), isoladas entre si, com
  marca própria.
- Agência define planos e preços; cada subconta é cobrada por assinatura e por **uso**
  (mensagens, IA, ligações); a agência revende com margem (**rebilling**) sobre o custo da
  plataforma.

## Para o Plugchat
Hoje a Akane planeja uma instalação por clínica (Vercel própria), o que isola dados por
construção, mas não dá cobrança por uso nem painel central. Se um dia houver painel de
agência: subcontas = instalações registradas, uso de IA já medido em `ai_usage`.
- Não implementar agora. **Antes de qualquer revenda, resolver a Commons Clause do fchat
  (ver README).**
