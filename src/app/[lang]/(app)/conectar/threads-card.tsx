import { AtSignIcon } from "lucide-react"
import { buttonVariants } from "@/components/ui/button"
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar"
import { cn } from "@/lib/utils"
import { threadsApp } from "@/server/config"
import { getDb } from "@/server/db"
import { requireUser } from "@/server/session"
import { getT } from "@/server/i18n"
import { threadsGaps, threadsLacksReplyScopes, type ThreadsGap } from "@/server/threads"
import { fmt } from "@/lib/i18n/locale"
import { CopyField } from "./conectar-client"
import { ThreadsAppForm } from "./threads-form"
import { ThreadsTriggers } from "./threads-triggers"
import { listTriggers } from "@/server/threads-triggers"
import { getAutoReply } from "@/server/threads-auto"

type Row = { id: string; username: string; profile_pic_url: string | null; status: string; token_expires_at: Date; scopes: string[] | null }

/** Connect Threads: app ID/secret, the login button and what is still missing on each profile (never a token). */
export async function ThreadsCard({ origin }: { origin: string }) {
  const user = await requireUser()
  const db = await getDb()
  const [app, accounts, { t: all }] = await Promise.all([
    threadsApp().catch(() => null),
    db.query<Row>(
      `select id, username, profile_pic_url, status, token_expires_at, scopes from ig_accounts
       where user_id = $1 and platform = 'threads' and status <> 'disconnected' order by created_at`,
      [user.id],
    ),
    getT(),
  ])
  const now = new Date().getTime()
  const trg = Object.fromEntries(await Promise.all(accounts.map(async (a) => [a.id, (await listTriggers(db, user.id, a.id)).map((x) => ({ id: x.id, name: x.name, keywords: x.keywords_include, exclude: x.keywords_exclude, replyText: x.reply_text, active: x.is_active }))] as const)))
  const auto = Object.fromEntries(await Promise.all(accounts.map(async (a) => { const r = await getAutoReply(db, user.id, a.id); return [a.id, r.ok ? r.autoReply : { enabled: false, hasAgent: false }] as const })))
  const t = all.threads
  const gapText: Record<ThreadsGap, string> = { publish_permission: t.gapPublish, token_expired: t.gapToken }
  return (
    <section aria-labelledby="threads" className="grid content-start gap-3 rounded-lg bg-card p-4 shadow-card sm:p-5">
      <div className="flex flex-wrap items-center gap-3">
        <span className="grid size-9 shrink-0 place-items-center rounded-md bg-black text-white">
          <AtSignIcon className="size-5" aria-hidden />
        </span>
        <span className="grid flex-1 gap-0.5">
          <h2 id="threads" className="text-base font-semibold">
            {t.title}
          </h2>
          <span className="text-xs text-muted-foreground">{t.text}</span>
        </span>
        {app && (
          <a href="/api/threads/connect" className={cn(buttonVariants({ size: "sm" }), "w-fit")}>
            {accounts.length ? t.connectMore : t.connect}
          </a>
        )}
      </div>
      {accounts.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t.noAccounts}</p>
      ) : (
        <ul className="grid gap-2">
          {accounts.map((a) => {
            const gaps = threadsGaps(a)
            const days = Math.max(0, Math.ceil((new Date(a.token_expires_at).getTime() - now) / 86_400_000))
            return (
              <li key={a.id} className="flex flex-wrap items-center gap-3 rounded-md border border-border p-3">
                <Avatar size="lg">
                  {a.profile_pic_url && <AvatarImage src={a.profile_pic_url} alt="" />}
                  <AvatarFallback>{a.username.slice(0, 1).toUpperCase()}</AvatarFallback>
                </Avatar>
                <div className="grid min-w-0 flex-1 gap-1">
                  <span className="truncate font-semibold">@{a.username}</span>
                  {gaps.length === 0 ? (
                    <p className="text-xs text-muted-foreground">
                      {t.statusOk} · {fmt(t.renews, { n: days })}
                    </p>
                  ) : (
                    gaps.map((g) => (
                      <p key={g} role="alert" className="text-xs text-destructive">
                        {gapText[g]}
                      </p>
                    ))
                  )}
                </div>
                <div className="basis-full">
                  <ThreadsTriggers accountId={a.id} triggers={trg[a.id] ?? []} canReply={!threadsLacksReplyScopes(a.scopes) && gaps.length === 0} autoReply={auto[a.id]?.enabled ?? false} hasAgent={auto[a.id]?.hasAgent ?? false} />
                </div>
                {gaps.length === 0 && threadsLacksReplyScopes(a.scopes) && <p className="basis-full text-xs text-muted-foreground">{t.gapReplies}</p>}
                {(gaps.length > 0 || threadsLacksReplyScopes(a.scopes)) && app && (
                  <a href="/api/threads/connect" className={buttonVariants({ size: "sm" })}>
                    {t.reconnect}
                  </a>
                )}
              </li>
            )
          })}
        </ul>
      )}
      <details open={!app} className="grid gap-3 text-sm">
        <summary className="cursor-pointer text-muted-foreground">{t.appHelp}</summary>
        {app?.source === "env" ? <p className="text-muted-foreground">{t.errEnv}</p> : <ThreadsAppForm savedId={app?.appId} />}
        <p className="text-muted-foreground">{t.redirectHelp}</p>
        <CopyField label="redirect_uri" value={`${origin}/api/threads/callback`} />
      </details>
    </section>
  )
}
