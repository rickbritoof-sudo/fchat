import Link from "next/link"
import { notFound } from "next/navigation"
import { Suspense } from "react"
import { ArrowLeftIcon, MessageCircleIcon } from "lucide-react"
import { Skeleton } from "@/components/ui/skeleton"
import { ContactAvatar, type AvatarChannel } from "@/components/mc/contact-avatar"
import { Page } from "@/components/mc/page-header"
import { fmt } from "@/lib/i18n/locale"
import type { Messages } from "@/lib/i18n"
import { getDb } from "@/server/db"
import { getT, pageTitle } from "@/server/i18n"
import { contactState } from "@/server/ai/contact-data"
import { contactFicha, type TimelineEvent } from "@/server/contact-timeline"
import { isSourceChannel } from "@/server/contact-origin"
import { getConversationContact } from "@/server/inbox"
import { requireUser } from "@/server/session"
import { ContactCard } from "../contact-client"

export const generateMetadata = pageTitle((t) => t.contacts.fic_ficha)

type T = Messages["contacts"]

function eventText(e: TimelineEvent, t: T): string {
  const dict = t as Record<string, string>
  switch (e.type) {
    case "first_contact":
      return e.channel && isSourceChannel(e.channel) ? fmt(t.fic_ev_first_via, { channel: t[`origin_${e.channel}`] }) + (e.keyword ? ` («${e.keyword}»)` : "") : t.fic_ev_first
    case "comment":
      return fmt(t.fic_ev_comment, { text: e.text })
    case "step":
      return fmt(dict[`fic_st_${e.step}`] ?? e.step, { automation: e.automation })
    case "deal":
      return e.kind === "moved"
        ? fmt(t.fic_ev_moved, { from: e.from ?? "—", to: e.to ?? "—" })
        : e.kind === "note"
          ? fmt(t.fic_ev_note, { note: e.note ?? "" })
          : dict[`fic_ev_${e.kind}`]
    case "handoff":
      return fmt(t.fic_ev_handoff, { reason: dict[`fic_hand_${e.reason}`] ?? t.fic_hand_other })
    case "whatsapp":
      return t.fic_ev_whatsapp
  }
}

async function Ficha({ params }: { params: PageProps<"/[lang]/contacts/[id]">["params"] }) {
  const { id } = await params
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound()
  const [user, { locale, t: all }] = await Promise.all([requireUser(), getT()])
  const t = all.contacts
  const db = await getDb()
  const contact = await getConversationContact(user.id, id, db)
  if (!contact) notFound()
  const [state, ficha, em, acc] = await Promise.all([
    contactState(db, contact.id, contact.account_id),
    contactFicha(db, contact.id),
    db.query<{ email: string | null; email_status: string }>(`select email, email_status from contacts where id = $1`, [contact.id]),
    db.query<{ platform: string }>(`select case when platform = 'instagram_fb' then 'instagram' else platform end platform from ig_accounts where id = $1`, [contact.account_id]),
  ])
  const email = em[0]
  const platform = (acc[0]?.platform ?? "instagram") as AvatarChannel
  const name = state.fields.find((f) => f.key === "nome")?.value || contact.name || (contact.username ? `@${contact.username}` : `ID ${contact.igsid}`)
  const when = new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })
  return (
    <>
      <Link href="/contacts" className="inline-flex w-fit items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeftIcon className="size-4" aria-hidden /> {t.fic_back}
      </Link>
      <div className="grid gap-4 lg:grid-cols-[360px_1fr]">
        <section className="grid content-start gap-4 rounded-2xl bg-card p-5 shadow-card">
          <div className="flex items-center gap-3">
            <ContactAvatar name={name} src={contact.profile_pic_url} channel={platform} size="lg" className="[&_[data-slot=avatar]]:size-14" />
            <div className="min-w-0">
              <h1 className="truncate text-lg">{name}</h1>
              <p className="truncate text-xs text-muted-foreground">
                {contact.username ? `@${contact.username} · ` : ""}
                {fmt(t.onAccount, { account: contact.account })}
              </p>
            </div>
          </div>
          <dl className="grid grid-cols-2 gap-3 text-sm">
            <div className="grid gap-0.5">
              <dt className="text-xs text-muted-foreground">{t.originTitle}</dt>
              <dd>{ficha.origin.channel && isSourceChannel(ficha.origin.channel) ? t[`origin_${ficha.origin.channel}`] : "—"}</dd>
            </div>
            <div className="grid gap-0.5">
              <dt className="text-xs text-muted-foreground">{t.fic_stage}</dt>
              <dd>{ficha.stage ? <span className="rounded-full bg-[#E6EBFE] px-2.5 py-0.5 text-xs font-medium text-[#1F34B0]">{ficha.stage.name}</span> : <span className="text-muted-foreground">{t.fic_noStage}</span>}</dd>
            </div>
          </dl>
          {email?.email && (
            <p className="flex flex-wrap items-center gap-2 text-sm">
              <span className="min-w-0 truncate">{email.email}</span>
              <span className="rounded-full bg-muted px-2.5 py-0.5 text-xs font-medium">{(t as Record<string, string>)[`fic_em_${email.email_status}`]}</span>
            </p>
          )}
          <p className="text-xs text-muted-foreground">{fmt(t.fic_msgs, { n: ficha.messages.total, in: ficha.messages.inbound })}</p>
          <Link href={`/inbox?c=${contact.id}`} className="inline-flex w-fit items-center gap-1.5 rounded-full bg-foreground px-4 py-2 text-sm font-semibold text-background hover:opacity-90">
            <MessageCircleIcon className="size-4" aria-hidden /> {t.fic_openChat}
          </Link>
          <div className="border-t border-border pt-4">
            <ContactCard
              key={contact.id}
              contactId={contact.id}
              fields={state.fields.map((f) => ({ key: f.key, label: f.label, value: f.value, byAi: f.byAi, type: f.type, options: f.options ?? null }))}
              tags={state.tags}
              summary={state.summary}
              whatsappSent={null}
            />
          </div>
        </section>
        <section className="rounded-2xl bg-card p-5 shadow-card" aria-labelledby="timeline">
          <h2 id="timeline" className="mb-3 text-base">
            {t.fic_timeline}
          </h2>
          {ficha.events.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t.fic_noTimeline}</p>
          ) : (
            <ol className="grid">
              {ficha.events.map((e, i) => (
                <li key={i} className="flex gap-3 border-t border-border/60 py-2.5 text-sm first:border-t-0">
                  <span className="mt-1.5 size-2 shrink-0 rounded-full bg-primary" aria-hidden />
                  <span className="min-w-0 flex-1">{eventText(e, t)}</span>
                  <time dateTime={e.at.toISOString()} className="shrink-0 text-xs text-muted-foreground">
                    {when.format(e.at)}
                  </time>
                </li>
              ))}
            </ol>
          )}
        </section>
      </div>
    </>
  )
}

export default function ContactPage({ params }: PageProps<"/[lang]/contacts/[id]">) {
  return (
    <Page>
      <Suspense fallback={<Skeleton className="h-96 bg-muted" />}>
        <Ficha params={params} />
      </Suspense>
    </Page>
  )
}
