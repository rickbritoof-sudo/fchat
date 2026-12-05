// Views, reach, likes, comments, shares and saves of each post, straight from Meta (insights).
// One call per post, in parallel; a post whose numbers Meta refuses still shows up, without them.

import { IgError, type IgMediaItem, type InstagramClient, type PostMetrics } from "./instagram"
import { ThreadsError } from "./threads"

/** permission = the connection lacks the insights permission (reconnect fixes it); unavailable = Meta has no numbers for this post (too new, too old, or a kind without insights). */
export type MetricsProblem = "permission" | "unavailable"

export type MetricsResult = { metrics: PostMetrics | null; problem?: MetricsProblem }

function onlyCounts(item: IgMediaItem): PostMetrics {
  return {
    views: null,
    reach: null,
    likes: item.like_count ?? null,
    comments: item.comments_count ?? null,
    shares: item.shares_count ?? null,
    saves: null,
    avgWatchSeconds: null,
  }
}

function isPermission(e: unknown): boolean {
  if (!(e instanceof IgError) && !(e instanceof ThreadsError)) return false
  return e.code === 10 || e.code === 3 || (e.code !== undefined && e.code >= 200 && e.code < 300) || e.status === 403
}

export async function loadMetrics(client: Pick<InstagramClient, "mediaInsights">, token: string, items: IgMediaItem[]): Promise<Record<string, MetricsResult>> {
  const out: Record<string, MetricsResult> = {}
  await Promise.all(
    items.map(async (it) => {
      if (!client.mediaInsights) {
        out[it.id] = { metrics: onlyCounts(it), problem: "unavailable" }
        return
      }
      try {
        out[it.id] = { metrics: await client.mediaInsights(token, it) }
      } catch (e) {
        out[it.id] = { metrics: onlyCounts(it), problem: isPermission(e) ? "permission" : "unavailable" }
      }
    }),
  )
  return out
}
