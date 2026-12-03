import { describe, expect, it } from "vitest"
import { cleanPasted, looksPasted } from "./clean-paste"

describe("cleanPasted", () => {
  it("removes viewer leftovers and keeps the content", () => {
    const raw = "Perfil\n\n{{IE_30000}}clinicasares{{/IE_30000}}\nCode\n1. Saudação\n\n\n\n13 linhas ocultas\nJSON\nTree\nRaw\n▶\n{\n\"canal\"\n:\n\"IA\",\n}\nFim"
    expect(cleanPasted(raw)).toBe('Perfil\n\nclinicasares\n1. Saudação\n\n"canal"\n"IA",\nFim')
    expect(looksPasted(raw)).toBe(true)
    expect(looksPasted("SERVIÇOS\n- Limpeza: R$ 150")).toBe(false)
  })
})
