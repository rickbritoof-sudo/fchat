import Link from "next/link"
import { Suspense } from "react"
import { ImageIcon } from "lucide-react"
import { Skeleton } from "@/components/ui/skeleton"
import { Banner, EmptyState } from "@/components/mc/feedback"
import { Page, PageHeader } from "@/components/mc/page-header"
import { StatusBadge, type Status } from "@/components/mc/status-badge"
import { cn } from "@/lib/utils"
import { fmt } from "@/lib/i18n/locale"
import { getDb } from "@/server/db"
import { getT, pageTitle } from "@/server/i18n"
import { requireUser } from "@/server/session"
import { listPosts, POST_STATUSES, postView, previewCaption, type PostStatus, type PostView } from "@/server/social-posts"
import { COORDINATOR_TZ } from "@/server/coordinator"
import { canPublishToPage } from "@/server/facebook-publish"
import { getSwitches, SWITCH_MODULES } from "@/server/switches"
import { ApproveButton, CancelScheduleButton, DeleteButton, ScheduleForm, PublishButton, NewDraftForm, Switches } from "./posts-client"

export const generateMetadata = pageTitle((t) => t.posts.title)

type Params = { a?: string; s?: string }

const BADGE: Record<PostStatus, Status> = { draft: "draft", approved: "new", scheduled: "stopped", published: "live", failed: "error", publishing: "stopped" }

const when = (iso: string) => new Date(iso).toLocaleString("pt-BR", { timeZone: COORDINATOR_TZ, dateStyle: "short", timeStyle: "short" })

/** The feed look of one post. It only reads the draft; it never publishes. */
function Preview({ post, username, t }: { post: PostView; username: string; t: Awaited<ReturnType<typeof getT>>["t"] }) {
  const first = post.mediaUrls[0]
  const caption = previewCaption(post)
  return (
    <article className="overflow-hidden rounded-lg border bg-card" aria-label={t.posts.previewTitle}>
      <p className="px-3 py-2 text-sm font-semibold">@{username}</p>
      {post.type !== "text" && (
      <div className="relative grid aspect-square place-items-center bg-muted text-sm text-muted-foreground">
        {first && (post.type === "video" || post.type === "reel") ? (
          <video src={first} muted playsInline preload="metadata" className="size-full object-cover" />
        ) : first ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={first} alt="" className="size-full object-cover" loading="lazy" />
        ) : (
          t.posts.noMedia
        )}
        <span className="absolute top-2 right-2 rounded-pill bg-background/90 px-2 py-0.5 text-xs font-medium">
          {t.posts[`type_${post.type as "image"}`]}
          {post.type === "carousel" ? ` · ${fmt(t.posts.items, { n: post.mediaUrls.length })}` : ""}
        </span>
      </div>
      )}
      {caption && <p className="line-clamp-4 px-3 py-2 text-sm whitespace-pre-line">{caption}</p>}
      <p className="border-t px-3 py-2 text-xs text-muted-foreground">{fmt(t.posts.previewDestination, { account: username })}</p>
    </article>
  )
}

async function Posts({ searchParams }: { searchParams: Promise<Params> }) {
  const p = await searchParams
  const user = await requireUser()
  const db = await getDb()
  const { t } = await getT()
  const accounts = await db.query<{ id: string; username: string; platform: string; scopes: string[] }>(
    `select id, username, platform, scopes from ig_accounts where user_id = $1 and platform <> 'whatsapp' order by created_at`,
    [user.id],
  )
  if (!accounts.length) return <EmptyState icon={ImageIcon} title={t.posts.title} description={t.posts.noAccounts} />
  const account = accounts.find((a) => a.id === p.a) ?? accounts[0]
  const status = (POST_STATUSES as readonly string[]).includes(p.s ?? "") ? (p.s as PostStatus) : null
  const { posts } = await listPosts(db, user.id, account.id, { statuses: status ? [status] : undefined, limit: 50 })
  // a Page without the publishing permission is shown as such: nothing can be published or scheduled from it
  const noPermission = account.platform === "facebook" && !canPublishToPage(account.scopes)
  const sw = await getSwitches(db, account.id)
  const swState = Object.fromEntries(SWITCH_MODULES.map((m) => [m, sw[m].enabled])) as Record<(typeof SWITCH_MODULES)[number], boolean>
  const link = (s: PostStatus | null) => `/posts?a=${account.id}${s ? `&s=${s}` : ""}`
  const pill = (active: boolean) => cn("rounded-full border px-3 py-1 text-sm hover:bg-muted", active && "border-primary bg-primary text-primary-foreground hover:bg-primary-hover")
  return (
    <div className="grid gap-4">
      {accounts.length > 1 && (
        <nav className="flex flex-wrap gap-1" aria-label={t.posts.title}>
          {accounts.map((a) => (
            <Link key={a.id} href={`/posts?a=${a.id}`} aria-current={a.id === account.id ? "page" : undefined} className={pill(a.id === account.id)}>
              @{a.username} <span className="text-xs opacity-70">{a.platform === "facebook" ? "Facebook" : a.platform === "whatsapp" ? "WhatsApp" : "Instagram"}</span>
            </Link>
          ))}
        </nav>
      )}
      {noPermission && (
        <Banner
          tone="warning"
          title={t.posts.noPublishPermission}
          action={
            <a href="/api/facebook/connect" className="shrink-0 text-sm font-medium underline">
              {t.posts.reconnectPage}
            </a>
          }
        >
          {t.posts.noPublishPermissionHint}
        </Banner>
      )}
      <Switches accountId={account.id} state={swState} isPage={account.platform === "facebook"} />
      <div>
        <NewDraftForm accountId={account.id} platform={account.platform} />
      </div>
      <nav className="flex flex-wrap gap-1" aria-label={t.posts.filterAll}>
        <Link href={link(null)} aria-current={!status ? "page" : undefined} className={pill(!status)}>
          {t.posts.filterAll}
        </Link>
        {POST_STATUSES.map((s) => (
          <Link key={s} href={link(s)} aria-current={status === s ? "page" : undefined} className={pill(status === s)}>
            {t.posts[`status_${s}`]}
          </Link>
        ))}
      </nav>
      <p className="text-sm text-muted-foreground">{t.posts.previewHint}</p>
      {!posts.length ? (
        <EmptyState icon={ImageIcon} illustration="person" title={t.posts.title} description={t.posts.empty} />
      ) : (
        <>
          <p className="text-sm text-muted-foreground">{fmt(t.posts.total, { n: posts.length })}</p>
          <ul className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
            {posts.map(postView).map((post) => (
              <li key={post.id} className="grid content-start gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <StatusBadge status={BADGE[post.status as PostStatus]} label={t.posts[`status_${post.status as PostStatus}`]} />
                  <span className="text-xs text-muted-foreground">{t.posts[`createdBy_${post.createdBy as "panel"}`]}</span>
                </div>
                <Preview post={post} username={account.username} t={t} />
                <div className="grid gap-0.5 text-xs text-muted-foreground">
                  {post.scheduledAt && post.status === "scheduled" && <p>{fmt(t.posts.scheduledFor, { date: when(post.scheduledAt) })}</p>}
                  {post.publishedAt && <p>{fmt(t.posts.publishedAt, { date: when(post.publishedAt) })}</p>}
                  {post.approvedBy && <p>{fmt(t.posts.approvedBy, { who: post.approvedBy === "panel" ? t.common.navPanel : post.approvedBy })}</p>}
                  {post.status === "failed" && post.error && <p className="text-destructive">{fmt(t.posts.failedWhy, { error: post.error })}</p>}
                  {post.status === "draft" && <p>{t.posts.approveHint}</p>}
                  {post.permalink && (
                    <a href={post.permalink} target="_blank" rel="noreferrer" className="underline">
                      {t.posts.viewOnInstagram}
                    </a>
                  )}
                </div>
                {!noPermission && (post.status === "approved" || post.status === "failed") && post.approvedAt && <ScheduleForm accountId={account.id} postId={post.id} />}
                {post.status !== "published" && (
                  <div className="flex gap-2">
                    {post.status === "draft" && <ApproveButton accountId={account.id} postId={post.id} />}
                    {!noPermission && (post.status === "approved" || post.status === "failed") && post.approvedAt && <PublishButton accountId={account.id} postId={post.id} />}
                    {post.status === "scheduled" && <CancelScheduleButton accountId={account.id} postId={post.id} />}
                    <DeleteButton accountId={account.id} postId={post.id} />
                  </div>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  )
}

export default async function PostsPage({ searchParams }: PageProps<"/[lang]/posts">) {
  const { t } = await getT()
  return (
    <Page>
      <PageHeader title={t.posts.title} description={t.posts.description} />
      <Suspense fallback={<Skeleton className="h-64 bg-muted" />}>
        <Posts searchParams={searchParams as Promise<Params>} />
      </Suspense>
    </Page>
  )
}
