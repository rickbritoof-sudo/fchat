# Ficha 06 — Pagamentos e recuperação (DeskcommCRM)

Licença da referência: MIT. Fonte: `lib/cobranca`, `lib/financeiro`, rotas `api/v1/cobranca`
e `financeiro`. Não executado.

## Dois assuntos diferentes no mesmo repositório
1. **Cobrança do revendedor** (`lib/cobranca`): cobrar a *assinatura de quem usa o
   software*. Provedores Asaas, Efí e Stripe atrás de um contrato comum; planos, prorata,
   troca de plano, limites de uso, teste grátis, pagamento manual. Não é cobrança do
   paciente/cliente final.
2. **Financeiro do negócio** (`lib/financeiro`): quando o negócio vira ganho, gera uma
   **comanda** a partir do catálogo de itens; comissão por item; recorrência no fechamento.

## Régua de cobrança (comportamento)
Função pura que diz o que fazer com uma assinatura agora: nada, reativar, suspender, avisar
ou cancelar. Garantias: ninguém é suspenso sem aviso final gravado há pelo menos 48 h; com
provedor, não suspende com leitura de mais de 1 h; teste grátis vencido sem pagamento vira
dívida; tolerância mínima de 5 dias (boleto/Pix levam até 1 dia útil, fim de semana
incluso); suspensão administrativa é do dono e a régua não mexe. Pix e boleto aparecem como
meios de pagamento dos provedores; **não há fluxo de recuperação de cobrança de paciente**.

## Relevância para a Sares
Hoje nenhuma. O CRM da Sares precisa de funil e origem antes de dinheiro. A régua serve de
referência **só** se a Akane revender o Plugchat como assinatura (e aí a restrição da
Commons Clause do fchat precisa ser resolvida antes, ver README).

## Implementar / não implementar
- Não implementar agora: nada desta ficha.
- Futuro, se pedido: valor e data de pagamento no card do funil (campo simples) e um
  lembrete de cobrança por mensagem, sem provedor de pagamento.
