import { describe, expect, it } from "vitest"
import { IgError, httpInstagram, type IgMediaItem, type InstagramClient } from "./instagram"
import { httpFacebook } from "./facebook"
import { loadMetrics } from "./post-insights"

const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status })

describe("Instagram insights", () => {
  it("reads views, reach, saves, shares and watch time; likes and comments come from the post", async () => {
    const urls: string[] = []
    const ig = httpInstagram("v25.0", (async (u: URL) => {
      urls.push(String(u))
      return json({
        data: [
          { name: "reach", values: [{ value: 800 }] },
          { name: "views", values: [{ value: 1500 }] },
          { name: "saved", values: [{ value: 12 }] },
          { name: "shares", values: [{ value: 3 }] },
          { name: "ig_reels_avg_watch_time", values: [{ value: 4200 }] },
        ],
      })
    }) as unknown as typeof fetch)
    const item: IgMediaItem = { id: "m1", media_product_type: "REELS", timestamp: "t", like_count: 40, comments_count: 5 }
    const m = await ig.mediaInsights!("tok", item)
    expect(m).toEqual({ views: 1500, reach: 800, likes: 40, comments: 5, shares: 3, saves: 12, avgWatchSeconds: 4.2 })
    expect(urls[0]).toContain("m1/insights")
    expect(urls[0]).toContain("ig_reels_avg_watch_time")
  })

  it("falls back to the safe metrics when Meta rejects one for this kind of post", async () => {
    let n = 0
    const ig = httpInstagram("v25.0", (async () => {
      n++
      return n === 1 ? json({ error: { message: "bad metric", code: 100 } }, 400) : json({ data: [{ name: "reach", values: [{ value: 9 }] }] })
    }) as unknown as typeof fetch)
    const m = await ig.mediaInsights!("tok", { id: "m2", media_product_type: "FEED", timestamp: "t", like_count: 1 })
    expect(m.reach).toBe(9)
    expect(m.views).toBeNull()
    expect(n).toBe(2)
  })
})

describe("Facebook Page post insights", () => {
  it("maps post_media_view to views and the unique one to reach", async () => {
    const fb = httpFacebook("v25.0", (async () =>
      json({ data: [{ name: "post_media_view", values: [{ value: 300 }] }, { name: "post_total_media_view_unique", values: [{ value: 200 }] }] })) as unknown as typeof fetch)
    const m = await fb.mediaInsights!("tok", { id: "p_1", timestamp: "t", like_count: 7, comments_count: 2, shares_count: 1 })
    expect(m).toMatchObject({ views: 300, reach: 200, likes: 7, comments: 2, shares: 1, saves: null })
  })
})

describe("loadMetrics", () => {
  const items: IgMediaItem[] = [
    { id: "a", timestamp: "t", like_count: 3, comments_count: 1 },
    { id: "b", timestamp: "t", like_count: 4 },
    { id: "c", timestamp: "t" },
  ]
  it("keeps the counts and says why when insights fail", async () => {
    const client = {
      mediaInsights: async (_t: string, it: IgMediaItem) => {
        if (it.id === "a") return { views: 10, reach: 5, likes: 3, comments: 1, shares: 0, saves: 0, avgWatchSeconds: null }
        if (it.id === "b") throw new IgError("(#10) Application does not have permission", 400, 10)
        throw new IgError("nope", 400, 1)
      },
    } as unknown as InstagramClient
    const r = await loadMetrics(client, "tok", items)
    expect(r.a.metrics?.views).toBe(10)
    expect(r.a.problem).toBeUndefined()
    expect(r.b).toMatchObject({ problem: "permission", metrics: { likes: 4, views: null } })
    expect(r.c.problem).toBe("unavailable")
  })
  it("works for a channel without insights", async () => {
    const r = await loadMetrics({} as InstagramClient, "tok", items)
    expect(r.a).toMatchObject({ problem: "unavailable", metrics: { likes: 3 } })
  })
})

describe("Threads feed", () => {
  it("lists posts without reposts and reads views, likes, replies and shares", async () => {
    const { threadsFeedClient, httpThreads } = await import("./threads")
    const calls: string[] = []
    const t = httpThreads((async (u: URL) => {
      calls.push(String(u))
      if (String(u).includes("/insights"))
        return json({ data: [{ name: "views", values: [{ value: 90 }] }, { name: "likes", values: [{ value: 5 }] }, { name: "replies", values: [{ value: 2 }] }, { name: "reposts", values: [{ value: 1 }] }, { name: "quotes", values: [{ value: 1 }] }] })
      return json({
        data: [
          { id: "t1", media_type: "IMAGE", media_url: "https://x/i.jpg", text: "oi", timestamp: "2026-12-01T10:00:00+0000", permalink: "https://threads.net/t1" },
          { id: "t2", media_type: "REPOST_FACADE", timestamp: "2026-12-01T10:00:00+0000" },
        ],
        paging: { cursors: { after: "c2" }, next: "https://next" },
      })
    }) as unknown as typeof fetch)
    const c = threadsFeedClient(t)
    const page = await c.listMedia("tok", "u")
    expect(page.data.map((p) => p.id)).toEqual(["t1"])
    expect(page.after).toBe("c2")
    const m = await c.mediaInsights!("tok", page.data[0])
    expect(m).toMatchObject({ views: 90, likes: 5, comments: 2, shares: 2, reach: null })
    expect(calls[1]).toContain("t1/insights")
  })
})
