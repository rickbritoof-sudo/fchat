import { describe, expect, it } from "vitest"
import { commentToDmGraph, type Graph } from "@/server/engine/graph"
import { addButton, addNode, connect, disconnect, editorEdges, removeButton, removeNode } from "./edit"
import { END_ID, TRIGGER_ID } from "./layout"

const base = (): Graph =>
  commentToDmGraph({
    opening: "Hi",
    openingButton: "Go",
    followPrompt: "F?",
    followedButton: "Done",
    linkText: "Link",
    links: [{ title: "Go", url: "https://x.com" }],
  })

describe("flow editing", () => {
  it("new nodes get unique ids and never mutate the old graph", () => {
    const g = base()
    const a = addNode(g, "condition", { x: 1.4, y: 2 })!
    const b = addNode(a.graph, "condition", { x: 0, y: 0 })!
    expect(a.id).not.toBe(b.id)
    expect(g.nodes).toHaveLength(4)
    expect(a.graph.nodes.find((n) => n.id === a.id)?.pos).toEqual({
      x: 1,
      y: 2,
    })
  })
  it("connects a button, a condition exit and the end", () => {
    const added = addNode(base(), "condition", { x: 0, y: 0 })!
    const id = added.id
    let graph = added.graph
    graph = connect(graph, id, "yes", "link")
    graph = connect(graph, id, "no", END_ID)
    graph = connect(graph, "open", "btn:yes", id)
    const c = graph.nodes.find((n) => n.id === id) as {
      yes: string
      no: string
    }
    expect([c.yes, c.no]).toEqual(["link", "end"])
    expect(editorEdges(graph).some((e) => e.from === "open" && e.handle === "btn:yes" && e.to === id)).toBe(true)
    expect(editorEdges(graph).some((e) => e.from === id && e.handle === "no" && e.to === END_ID)).toBe(true)
  })
  it("the trigger connection moves the start", () => {
    const g = connect(base(), TRIGGER_ID, "next", "check")
    expect(g.start).toBe("check")
  })
  it("disconnect empties the exit; a condition keeps '' (flagged by validation)", () => {
    const { graph, id } = addNode(base(), "condition", { x: 0, y: 0 })!
    const g = disconnect(connect(graph, id, "yes", "link"), id, "yes")
    expect((g.nodes.find((n) => n.id === id) as { yes: string }).yes).toBe("")
  })
  it("removing a node clears every connection to it, but not the start", () => {
    const g = removeNode(base(), "ask")
    expect(g.nodes.some((n) => n.id === "ask")).toBe(false)
    expect((g.nodes.find((n) => n.id === "check") as { no: string }).no).toBe("")
    expect(removeNode(base(), "open").nodes).toHaveLength(4)
  })
  it("buttons: at most 3, removable", () => {
    let g = base()
    g = addButton(g, "link", "postback")
    g = addButton(g, "link", "url")
    g = addButton(g, "link", "profile")
    const n = g.nodes.find((x) => x.id === "link") as {
      buttons: { id: string }[]
    }
    expect(n.buttons).toHaveLength(3)
    g = removeButton(g, "link", n.buttons[1].id)
    expect((g.nodes.find((x) => x.id === "link") as { buttons: unknown[] }).buttons).toHaveLength(2)
  })
})
