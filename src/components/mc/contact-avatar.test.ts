import { describe, expect, it } from "vitest"
import { fallbackTone, initialsOf } from "./contact-avatar"

describe("initialsOf", () => {
  it("uses first and last word", () => expect(initialsOf("Ana Paula Souza")).toBe("AS"))
  it("handles usernames", () => expect(initialsOf("@ana.paula_dr")).toBe("AD"))
  it("handles one word", () => expect(initialsOf("Marcos")).toBe("M"))
  it("handles nothing", () => {
    expect(initialsOf(null)).toBe("?")
    expect(initialsOf("  ")).toBe("?")
  })
})

describe("fallbackTone", () => {
  it("is stable for the same name", () => expect(fallbackTone("Ana")).toBe(fallbackTone("Ana")))
})
