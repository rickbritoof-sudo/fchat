import { describe, expect, it } from "vitest"
import { commentToDmGraph } from "@/server/engine/graph"
import { END_ID, TRIGGER_ID, layoutGraph } from "./layout"

const g = commentToDmGraph({
  opening: "Hi",
  openingButton: "Send",
  followPrompt: "Follow?",
  followedButton: "Done",
  linkText: "Here",
  links: [{ title: "Go", url: "https://x.com" }],
})

describe("layoutGraph", () => {
  const v = layoutGraph(g)
  it("starts at the trigger and reaches every node", () => {
    expect(v.nodes[0].id).toBe(TRIGGER_ID)
    expect(v.nodes.map((n) => n.id)).toEqual(expect.arrayContaining(["open", "check", "ask", "link"]))
  })
  it("draws yes and no from the follow check", () => {
    expect(
      v.edges
        .filter((e) => e.from === "check")
        .map((e) => [e.kind, e.to])
        .sort(),
    ).toEqual([
      ["no", "ask"],
      ["yes", "link"],
    ])
  })
  it("marks the retry as a loop", () => {
    expect(v.edges.find((e) => e.from === "ask" && e.to === "check")?.loop).toBe(true)
    expect(v.edges.find((e) => e.from === "ask" && e.kind === "limit")?.to).toBe("link")
  })
  it("ends after the final DM", () => {
    expect(v.edges.some((e) => e.from === "link" && e.to === END_ID)).toBe(true)
  })
  it("places columns left to right", () => {
    const x = (id: string) => v.nodes.find((n) => n.id === id)!.x
    expect(x("open")).toBeLessThan(x("check"))
    expect(x("check")).toBeLessThan(x("link"))
  })
  it("ignores nodes nobody reaches", () => {
    const w = layoutGraph({
      ...g,
      nodes: [...g.nodes, { id: "orphan", type: "send_message", text: "x" }],
    })
    expect(w.nodes.some((n) => n.id === "orphan")).toBe(false)
  })
  it("draws yes and no from a condition", () => {
    const w = layoutGraph({
      start: "c",
      nodes: [
        {
          id: "c",
          type: "condition",
          condition: { kind: "has_tag", tag: "cliente" },
          yes: "a",
          no: "b",
        },
        { id: "a", type: "send_message", text: "a" },
        { id: "b", type: "send_message", text: "b" },
      ],
    })
    expect(
      w.edges
        .filter((e) => e.from === "c")
        .map((e) => [e.kind, e.to])
        .sort(),
    ).toEqual([
      ["no", "b"],
      ["yes", "a"],
    ])
  })
})
