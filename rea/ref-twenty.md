# Referência secundária — Twenty (conceito, sem código)

Licença: AGPL-3.0 com arquivos `/* @license Enterprise */` sob licença comercial e alguns
pacotes MIT (CLI/SDK, twenty-ui, twenty-apps). Conferido no arquivo `LICENSE` do repositório.
**Código não lido e não copiado.** O que segue é o conceito público do produto.

## Comportamento
- CRM com **objetos** (pessoas, empresas, oportunidades) e **campos** definidos como
  metadados; o usuário pode criar objetos e campos próprios, e a interface (tabelas,
  kanban, filtros, visões salvas) é gerada a partir dessa definição.
- **Workflows** e extensões são definidos em código versionado, não em canvas manual.
- Padrão de UX moderna: tabela estilo planilha, visões salvas, filtros combináveis, comando
  de busca global.

## Para o Plugchat
- Implementar (ideia): campos personalizados no contato e no card (o Plugchat já tem
  `custom_fields` e `contact_field_values`), visões salvas simples (filtros por origem/etapa).
- Não implementar: objetos criados pelo usuário, workflows como código.
- Atenção: AGPL é copyleft. Copiar código para o Plugchat contaminaria o projeto. Não fazer.
