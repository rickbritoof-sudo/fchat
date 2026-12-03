/**
 * Cleans text copied from a chat or a web page before it goes into the knowledge base:
 * removes viewer leftovers ("13 linhas ocultas", "Code", "JSON / Tree / Raw", {{IE_1}} markers,
 * lines with only ":" or "▶") and extra blank lines. The words themselves are kept.
 */
export function cleanPasted(text: string): string {
  const junkLine = /^(?:\d+\s+(?:linhas?\s+ocultas?|l[ií]neas?\s+ocultas?|hidden\s+lines?)|code|json|tree|raw|copy|copiar|copiado|[▶▼►:,{}[\]]+)$/i
  return text
    .replace(/\r\n?/g, "\n")
    .replace(/\{\{\/?IE_\d+\}\}/g, "")
    .replace(/[\u200b-\u200d\ufeff]/g, "")
    .split("\n")
    .map((l) => l.replace(/[ \t]+$/g, ""))
    .filter((l) => !junkLine.test(l.trim()))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
}

/** True when the text still has leftovers that cleanPasted removes. */
export const looksPasted = (text: string) => text.trim() !== "" && cleanPasted(text) !== text.trim()
