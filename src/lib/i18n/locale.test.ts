import { describe, expect, it } from "vitest"
import { intlLocale, localeFromAcceptLanguage, pickLocale } from "./locale"
import { getMessages } from "./index"

describe("Brazilian Portuguese", () => {
  it("is picked from a pt-BR browser", () => {
    expect(localeFromAcceptLanguage("pt-BR,pt;q=0.9,en;q=0.8")).toBe("pt")
    expect(pickLocale(undefined, "pt-BR")).toBe("pt")
    expect(pickLocale("pt", "en-US")).toBe("pt")
  })

  it("formats dates and numbers as pt-BR", () => {
    expect(intlLocale("pt")).toBe("pt-BR")
  })

  it("has every text, with the same placeholders as Spanish", () => {
    const es = getMessages("es") as Record<string, Record<string, string>>
    const pt = getMessages("pt") as Record<string, Record<string, string>>
    const holders = (s: string) => (s.match(/\{\w+\}|<\/?\w+>/g) ?? []).sort().join(",")
    for (const ns of Object.keys(es)) {
      for (const key of Object.keys(es[ns])) {
        expect(pt[ns][key], `${ns}.${key}`).toBeTruthy()
        expect(holders(pt[ns][key]), `${ns}.${key}`).toBe(holders(es[ns][key]))
      }
    }
  })
})
