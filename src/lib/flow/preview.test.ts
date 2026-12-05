import { describe, expect, it } from "vitest"
import { commentToDmGraph, type Graph } from "@/server/engine/graph"
import { graphPreview } from "./preview"

const g = (): Graph =>
  commentToDmGraph({
    opening: "Oi",
    openingButton: "Quero",
    followPrompt: "Segue?",
    followedButton: "Já sigo",
    linkText: "Link",
    links: [{ title: "Abrir", url: "https://x.com" }],
  })

describe("graphPreview", () => {
  it("follows the default way: opening → (follows) → link", () => {
    expect(graphPreview(g()).map((m) => m.text)).toEqual(["Oi", "Link"])
    expect(graphPreview(g())[0].privateReply).toBe(true)
  })
  it("goes through the selected step", () => {
    expect(graphPreview(g(), "ask").map((m) => m.text)).toEqual(["Oi", "Segue?", "Link"])
  })
  it("a loop ends the walk and empty steps are not shown", () => {
    const x = g()
    x.nodes.push({ id: "blank", type: "send_message", text: "  " })
    expect(graphPreview(x, "blank").map((m) => m.text)).toEqual(["Oi", "Link"])
  })
  it("a condition takes its yes side", () => {
    const x: Graph = {
      start: "c",
      nodes: [
        { id: "c", type: "condition", condition: { kind: "has_tag", tag: "a" }, yes: "a", no: "b" },
        { id: "a", type: "send_message", text: "sim" },
        { id: "b", type: "send_message", text: "nao" },
      ],
    }
    expect(graphPreview(x).map((m) => m.text)).toEqual(["sim"])
    expect(graphPreview(x, "b").map((m) => m.text)).toEqual(["nao"])
  })
})
