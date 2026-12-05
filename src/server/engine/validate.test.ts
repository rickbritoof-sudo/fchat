import { describe, expect, it } from "vitest"
import { commentToDmGraph, type Graph } from "./graph"
import { hasErrors, validateGraph } from "./validate"

const base = (): Graph =>
  commentToDmGraph({ opening: "Hi", openingButton: "Go", followPrompt: "Follow?", followedButton: "Done", linkText: "Link", links: [{ title: "Go", url: "https://x.com" }] })

describe("validateGraph", () => {
  it("accepts the standard comment → DM graph", () => {
    expect(hasErrors(validateGraph(base()))).toBe(false)
  })
  it("rejects a button pointing nowhere", () => {
    const g = base()
    g.nodes.push({ id: "x", type: "send_message", text: "x", next: "ghost" })
    expect(validateGraph(g).some((i) => i.code === "missing_target" && i.detail === "ghost")).toBe(true)
  })
  it("accepts a condition and rejects a broken one", () => {
    const g = base()
    g.nodes.push({ id: "c", type: "condition", condition: { kind: "has_tag", tag: "cliente" }, yes: "link", no: "ask" })
    expect(hasErrors(validateGraph(g))).toBe(false)
    g.nodes.push({ id: "c2", type: "condition", condition: { kind: "has_tag", tag: " " }, yes: "link", no: "ask" })
    expect(validateGraph(g).some((i) => i.code === "bad_condition" && i.node === "c2")).toBe(true)
  })
  it("rejects conditions that send the person back to each other with no wait", () => {
    const g: Graph = {
      start: "a",
      nodes: [
        { id: "a", type: "condition", condition: { kind: "has_field", field: "phone" }, yes: "b", no: "b" },
        { id: "b", type: "condition", condition: { kind: "has_field", field: "email" }, yes: "a", no: "end" },
      ],
    }
    expect(validateGraph(g).some((i) => i.code === "loop_without_wait")).toBe(true)
  })
  it("warns about nodes nobody reaches, without blocking", () => {
    const g = base()
    g.nodes.push({ id: "lost", type: "send_message", text: "x" })
    const issues = validateGraph(g)
    expect(issues.find((i) => i.code === "unreachable")?.level).toBe("warning")
    expect(hasErrors(issues)).toBe(false)
  })
  it("requires a start and text", () => {
    const g = base()
    g.start = "nope"
    expect(validateGraph(g).some((i) => i.code === "no_start")).toBe(true)
    const h = base()
    ;(h.nodes[0] as { text: string }).text = " "
    expect(validateGraph(h).some((i) => i.code === "empty_text")).toBe(true)
  })
})
