// The account's real feed (what is published on Instagram or on the Page), with our numbers
// for each post. Read only. A short in-memory cache keeps page reloads from asking Meta again.

import type { Db } from "./db"
import { decrypt } from "./crypto"
import { secrets } from "./config"
import { feedClientFor } from "./channels"
import { IgError, type IgMediaItem, type PostMetrics } from "./instagram"
import { loadMetrics, type MetricsProblem } from "./post-insights"
import { postStats, type PostStat } from "./post-stats"

export type FeedItem = {
  id: string
  caption: string
  thumbnail: string | null
  kind: "post" | "reel" | "carousel"
  timestamp: string
  permalink: string | null
  stat: PostStat
  /** What Meta says (views, reach, likes...). null only when nothing at all could be read. */
  metrics: PostMetrics | null
  metricsProblem?: MetricsProblem
}

const cache = new Map<string, { at: number; value: { items: Omit<FeedItem, "stat" | "metrics" | "metricsProblem">[]; after?: string; metrics: Record<string, { metrics: PostMetrics | null; problem?: MetricsProblem }> } }>()
const TTL = 5 * 60_000

export async function loadFeed(db: Db, userId: string, accountId: string, after?: string): Promise<{ ok: true; items: FeedItem[]; after?: string } | { ok: false; error: string }> {
  const [acc] = await db.query<{ ig_user_id: string; access_token_enc: Uint8Array; platform: string }>(
    `select ig_user_id, access_token_enc, platform from ig_accounts where id = $1 and user_id = $2 and status = 'ok'`,
    [accountId, userId],
  )
  if (!acc) return { ok: false, error: "account" }
  const key = `${accountId}:${after ?? ""}`
  let page = cache.get(key)
  if (!page || Date.now() - page.at > TTL) {
    try {
      const client = feedClientFor(acc.platform)
      const token = decrypt(acc.access_token_enc, await secrets.tokenEncKey())
      const r = await client.listMedia(token, acc.ig_user_id, after)
      const shown: IgMediaItem[] = r.data.filter((m) => m.media_product_type !== "STORY" && m.media_product_type !== "AD")
      const metrics = await loadMetrics(client, token, shown)
      page = {
        at: Date.now(),
        value: {
          items: r.data
            .filter((m) => m.media_product_type !== "STORY" && m.media_product_type !== "AD")
            .map((m) => ({
              id: m.id,
              caption: m.caption?.slice(0, 200) ?? "",
              thumbnail: (m.media_type === "VIDEO" ? m.thumbnail_url : m.media_url) ?? null,
              kind: m.media_product_type === "REELS" ? ("reel" as const) : m.media_type === "CAROUSEL_ALBUM" ? ("carousel" as const) : ("post" as const),
              timestamp: m.timestamp,
              permalink: m.permalink ?? null,
            })),
          after: r.after,
          metrics,
        },
      }
      cache.set(key, page)
    } catch (e) {
      return { ok: false, error: e instanceof IgError ? e.message : "meta" }
    }
  }
  const stats = await postStats(db, accountId, page.value.items.map((i) => i.id))
  return {
    ok: true,
    items: page.value.items.map((i) => ({ ...i, stat: stats[i.id], metrics: page.value.metrics[i.id]?.metrics ?? null, metricsProblem: page.value.metrics[i.id]?.problem })),
    after: page.value.after,
  }
}
