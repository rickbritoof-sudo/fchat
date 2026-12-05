import { describe, expect, it } from "vitest"
import { canPublishToPage, httpFacebookPublisher } from "./facebook-publish"
import { httpFacebook } from "./facebook"

type Req = { method: string; url: URL; headers: Record<string, string> }

function fakeFetch(answers: Record<string, unknown>) {
  const reqs: Req[] = []
  const fn = (async (input: URL | string, init?: RequestInit) => {
    const url = new URL(String(input))
    reqs.push({ method: init?.method ?? "GET", url, headers: (init?.headers ?? {}) as Record<string, string> })
    const key = Object.keys(answers).find((k) => url.pathname.endsWith(k))
    return new Response(JSON.stringify(key ? answers[key] : {}), { status: 200 })
  }) as typeof fetch
  return { fn, reqs }
}

describe("Facebook Page publisher (HTTP shapes)", () => {
  it("text, photo, video go to /feed, /photos, /videos with the Page token", async () => {
    const { fn, reqs } = fakeFetch({ "/feed": { id: "1_1" }, "/photos": { id: "p", post_id: "1_2" }, "/videos": { id: "v" } })
    const pub = httpFacebookPublisher("v21.0", fn)
    expect(await pub.publishText("TOKEN", "123", "Olá")).toEqual({ id: "1_1" })
    expect(await pub.publishPhoto("TOKEN", "123", "https://x/a.jpg", "Legenda")).toEqual({ id: "p", postId: "1_2" })
    expect(await pub.publishVideo("TOKEN", "123", "https://x/v.mp4", "Desc")).toEqual({ id: "v" })
    expect(reqs.map((r) => `${r.method} ${r.url.pathname}`)).toEqual(["POST /v21.0/123/feed", "POST /v21.0/123/photos", "POST /v21.0/123/videos"])
    expect(reqs[0].url.searchParams.get("message")).toBe("Olá")
    expect(reqs[1].url.searchParams.get("url")).toBe("https://x/a.jpg")
    expect(reqs[2].url.searchParams.get("file_url")).toBe("https://x/v.mp4")
    expect(reqs.every((r) => r.url.searchParams.get("access_token") === "TOKEN")).toBe(true)
  })

  it("Reel: start, upload by file_url on rupload, finish as PUBLISHED, status", async () => {
    const { fn, reqs } = fakeFetch({ "/video_reels": { video_id: "r1" }, "/r1": { status: { video_status: "ready" }, success: true } })
    const pub = httpFacebookPublisher("v21.0", fn)
    expect(await pub.reelStart("T", "123")).toEqual({ videoId: "r1" })
    await pub.reelUpload("T", "r1", "https://x/v.mp4")
    await pub.reelFinish("T", "123", "r1", "Desc")
    expect(await pub.reelStatus("T", "r1")).toEqual({ status: "ready" })
    expect(reqs[0].url.searchParams.get("upload_phase")).toBe("start")
    expect(reqs[1].url.host).toBe("rupload.facebook.com")
    expect(reqs[1].headers).toMatchObject({ Authorization: "OAuth T", file_url: "https://x/v.mp4" })
    expect(reqs[2].url.searchParams.get("upload_phase")).toBe("finish")
    expect(reqs[2].url.searchParams.get("video_state")).toBe("PUBLISHED")
    expect(reqs[2].url.searchParams.get("video_id")).toBe("r1")
  })

  it("Reel status: processing and error are told apart", async () => {
    const proc = httpFacebookPublisher("v21.0", fakeFetch({ "/r1": { status: { video_status: "processing" } } }).fn)
    expect((await proc.reelStatus("T", "r1")).status).toBe("processing")
    const bad = httpFacebookPublisher("v21.0", fakeFetch({ "/r1": { status: { video_status: "error" } } }).fn)
    expect((await bad.reelStatus("T", "r1")).status).toBe("error")
  })

  it("grantedPermissions keeps only what the person granted", async () => {
    const { fn } = fakeFetch({ "/me/permissions": { data: [{ permission: "pages_manage_posts", status: "granted" }, { permission: "pages_messaging", status: "declined" }, { permission: "pages_read_engagement", status: "granted" }] } })
    const fb = httpFacebook("v21.0", fn)
    const granted = await fb.grantedPermissions("USER")
    expect(granted).toEqual(["pages_manage_posts", "pages_read_engagement"])
    expect(canPublishToPage(granted)).toBe(true)
    expect(canPublishToPage(["pages_read_engagement"])).toBe(false)
    expect(canPublishToPage(null)).toBe(false)
  })
})
