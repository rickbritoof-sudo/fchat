import Link from "next/link"
import { Suspense } from "react"
import { KanbanIcon } from "lucide-react"
import { Skeleton } from "@/components/ui/skeleton"
import { EmptyState } from "@/components/mc/feedback"
import { Page, PageHeader } from "@/components/mc/page-header"
import { cn } from "@/lib/utils"
import { fmt } from "@/lib/i18n/locale"
import { getDb } from "@/server/db"
import { getT, pageTitle } from "@/server/i18n"
import { requireUser } from "@/server/session"
import { boardDeals, ensurePipeline } from "@/server/crm"
import { isSourceChannel } from "@/server/contact-origin"
import { Board, StageEditor, type BoardCard } from "./funil-client"

export const generateMetadata = pageTitle((t) => t.crm.title)

type Params = { a?: string }

async function Funnel({ searchParams }: { searchParams: Promise<Params> }) {
  const p = await searchParams
  const user = await requireUser()
  const db = await getDb()
  const { t } = await getT()
  const accounts = await db.query<{ id: string; username: string; platform: string }>(
    `select id, username, platform from ig_accounts where user_id = $1 order by created_at`,
    [user.id],
  )
  if (!accounts.length) return <EmptyState icon={KanbanIcon} illustration="flow" title={t.crm.title} description={t.crm.noAccounts} />
  const account = accounts.find((a) => a.id === p.a) ?? accounts[0]
  const pipeline = await ensurePipeline(db, account.id)
  const deals = await boardDeals(db, pipeline.id)
  const cards: BoardCard[] = deals.map((d) => ({
    id: d.id,
    stageId: d.stage_id,
    contactId: d.contact_id,
    photo: d.profile_pic_url,
    channel: d.platform === "facebook" || d.platform === "whatsapp" ? d.platform : "instagram",
    name: d.name || (d.username ? `@${d.username}` : `ID ${d.igsid}`),
    origin: d.source_channel && isSourceChannel(d.source_channel) ? t.contacts[`origin_${d.source_channel}`] : null,
    keyword: d.source_keyword,
    intent: d.source_intent,
    valueCents: d.value_cents == null ? null : Number(d.value_cents),
    lostReason: d.lost_reason,
    humanMode: d.ai_mode === "human",
    updatedAt: d.updated_at.toISOString(),
  }))
  return (
    <div className="grid gap-4">
      {accounts.length > 1 && (
        <nav className="flex flex-wrap gap-1" aria-label={t.crm.title}>
          {accounts.map((a) => (
            <Link
              key={a.id}
              href={`/funil?a=${a.id}`}
              aria-current={a.id === account.id ? "page" : undefined}
              className={cn(
                "rounded-full border px-3 py-1 text-sm hover:bg-muted",
                a.id === account.id && "border-primary bg-primary text-primary-foreground hover:bg-primary-hover",
              )}
            >
              @{a.username} <span className="text-xs opacity-70">{a.platform === "facebook" ? "Facebook" : a.platform === "whatsapp" ? "WhatsApp" : "Instagram"}</span>
            </Link>
          ))}
        </nav>
      )}
      <p className="text-sm text-muted-foreground">{fmt(t.crm.total, { n: cards.length })}</p>
      <Board stages={pipeline.stages} cards={cards} />
      <StageEditor pipelineId={pipeline.id} stages={pipeline.stages} counts={Object.fromEntries(pipeline.stages.map((s) => [s.id, cards.filter((c) => c.stageId === s.id).length]))} />
    </div>
  )
}

export default async function FunnelPage({ searchParams }: PageProps<"/[lang]/funil">) {
  const { t } = await getT()
  return (
    <Page>
      <PageHeader title={t.crm.title} description={t.crm.description} />
      <Suspense fallback={<Skeleton className="h-64 bg-muted" />}>
        <Funnel searchParams={searchParams as Promise<Params>} />
      </Suspense>
    </Page>
  )
}
