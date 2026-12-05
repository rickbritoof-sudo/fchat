# Plugchat: design system

Direção: **calmo por fora, inteligente por dentro.** Referências da Akane (Tasklify, Tasky, PayPen, Do., Backer.News): fundo cinza quente, cartões brancos bem arredondados, ação em pílula preta, ilustração em traço, um único azul. Proposta aprovada em 05/12/2026.

## Cor (tokens em `src/app/tokens.css`)
| Papel | Valor |
|---|---|
| Fundo da página | `#F3F3F1` |
| Cartão | `#FFFFFF` |
| Fundo de apoio (campos, trilhos) | `#ECECE8` |
| Borda | `#E6E6E2` |
| Tinta (texto e botão principal) | `#0B1020` |
| Texto suave | `#5B6270` |
| Azul Plugchat (foco, seleção, link, símbolo) | `#3D5BF5` |

O gradiente do logo (`#1FC8E8`, `#3D5BF5`, `#D6307A`, `#F58A3C`) vive só no símbolo e em pequenos momentos de marca. Nunca em fundo de tela.

Status em pastel, sempre com texto escuro: Novo `#E6EBFE`/`#1F34B0`, Concluído `#DDF3E8`/`#0F5C38`, Atenção `#FDE6DA`/`#8A3410`, Em revisão `#EBE5FB`/`#4A2C9E`, Aguardando `#FBF0C4`/`#6B5200`, Falhou `#FDE3E3`/`#9B1C1C`.

## Tipografia
- Títulos (h1 a h3): Manrope 700/800, espaçamento -0.03em. Variável `--font-heading`.
- Uma palavra de destaque por título: classe `fc-accent` (Instrument Serif itálico). Só em títulos de página e telas vazias, nunca em rótulos.
- Texto: Inter 400/500/600, 14 px na interface, 16 px em leitura.
- Números e códigos: fonte mono do sistema.

## Forma
Raios: 8 (campos pequenos), 12 (campos e menus), 20 (cartões), pílula (botões, chips, seletores). Sombra: `--shadow-card`, quase invisível. Sem bordas pesadas: cartão branco sobre cinza já separa.

## Componentes
- **Botão principal:** pílula preta. Secundário: pílula cinza. Azul só para "Conectar" e foco.
- **Seletor em pílula:** trilho cinza, item ativo preto com texto branco (visões Quadro, Lista, Agenda).
- **Barra lateral:** cinza, grupos com rótulo pequeno em caixa alta, item ativo branco com sombra leve.
- **Quadro (Funil):** coluna com título em pílula colorida e contador, cartão branco que levanta e inclina ao arrastar.
- **Fluxo de automação:** caixas brancas ligadas por linha pontilhada. Gatilho (azul), Condição (amarelo, com saídas Sim e Não) e Ação (verde).
- **Tela vazia:** ilustração em traço (linha preta de 3 px, uma cor de destaque, fundo pastel), uma frase e um botão.

## Ordem de aplicação
1. Base (tokens, fontes, este documento). 2. Casca (barra lateral, botões, campos, chips). 3. Início e Funil. 4. Telas vazias com ilustração. 5. Painel de fluxo, junto com a outra frente.
