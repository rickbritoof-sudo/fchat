# Referência secundária — Kommo (só comportamento visível)

Licença: proprietário. Nenhum código lido. **Conferida em 2026-12-04 só na documentação
pública do Kommo** (etapa de entrada "Incoming leads", Salesbot por etapa):
https://www.kommo.com/support/crm/incoming-leads/ e https://support.kommo.com/docs/salesbot-overview.
Não foi vista numa conta de teste: confirmar visualmente antes de decidir detalhes de tela.

## Ideia central: a conversa é o funil
- Cada conversa de mensageria (WhatsApp, Instagram, Facebook…) pertence a um **lead**, e o
  lead está numa etapa do funil. A caixa de entrada mostra a etapa do lead junto da conversa.
- Leads novos de mensagem caem numa etapa de entrada ("não classificado"); mover o card é
  mover a conversa, no mesmo lugar.
- Automação por etapa ("Salesbot"): ao entrar numa etapa, dispara um roteiro de mensagens.

## Para o Plugchat
- Implementar: mostrar etapa do funil e origem dentro da conversa (painel lateral), e mover
  etapa sem sair da conversa. Etapa de entrada automática para quem vem de comentário/DM.
- Não implementar: roteiros visuais, copiar nomes ou telas do produto.
