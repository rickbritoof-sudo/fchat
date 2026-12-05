import { describe, expect, it } from "vitest"
import { isSkip, parseAnswer } from "./answer"

describe("parseAnswer", () => {
  it("choice matches an option ignoring case and accents", () => {
    const d = { type: "choice", options: ["Botox", "Harmonização"] }
    expect(parseAnswer(d, "harmonizacao")).toBe("Harmonização")
    expect(parseAnswer(d, "lentes")).toBeNull()
  })
  it("checks email, number, phone, date, yes/no and link", () => {
    expect(parseAnswer({ type: "email" }, "Ana@Mail.com")).toBe("ana@mail.com")
    expect(parseAnswer({ type: "email" }, "ana@")).toBeNull()
    expect(parseAnswer({ type: "number" }, "12,5")).toBe("12,5")
    expect(parseAnswer({ type: "number" }, "doze")).toBeNull()
    expect(parseAnswer({ type: "phone" }, "+55 (11) 98888-7777")).toBe("+5511988887777")
    expect(parseAnswer({ type: "phone" }, "123")).toBeNull()
    expect(parseAnswer({ type: "date" }, "03/12/1990")).toBe("03/12/1990")
    expect(parseAnswer({ type: "date" }, "ontem")).toBeNull()
    expect(parseAnswer({ type: "boolean" }, "Não")).toBe("Não")
    expect(parseAnswer({ type: "boolean" }, "talvez")).toBeNull()
    expect(parseAnswer({ type: "url" }, "https://x.com/a")).toBe("https://x.com/a")
    expect(parseAnswer({ type: "url" }, "x")).toBeNull()
  })
  it("text takes anything non-empty, cut to 200", () => {
    expect(parseAnswer({ type: "text" }, "  Guarulhos ")).toBe("Guarulhos")
    expect(parseAnswer({ type: "text" }, "   ")).toBeNull()
    expect(parseAnswer({ type: "text" }, "a".repeat(300))).toHaveLength(200)
  })
  it("skip by the button label or the usual words", () => {
    expect(isSkip("Pular", "Pular")).toBe(true)
    expect(isSkip("skip", undefined)).toBe(true)
    expect(isSkip("Guarulhos", "Pular")).toBe(false)
  })
})
