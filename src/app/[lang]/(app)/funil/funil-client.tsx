"use client"

import Link from "next/link"
import { useState, useTransition } from "react"
import { ArrowDownIcon, ArrowUpIcon, PlusIcon, Trash2Icon, UserRoundIcon } from "lucide-react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Switch } from "@/components/ui/switch"
import { useT } from "@/components/i18n"
import { ContactAvatar, type AvatarChannel } from "@/components/mc/contact-avatar"
import { cn } from "@/lib/utils"
import type { Stage } from "@/server/crm"
import { createStage, moveCard, removeStage, renameStage, reorderStage, saveCardValue, setStageHumanOnly, type Result } from "./actions"

export type BoardCard = {
  id: string
  stageId: string
  contactId: string
  photo: string | null
  channel: AvatarChannel
  name: string
  origin: string | null
  keyword: string | null
  intent: string | null
  valueCents: number | null
  lostReason: string | null
  humanMode: boolean
  updatedAt: string
}

function useRun() {
  const { t } = useT()
  const [pending, start] = useTransition()
  const run = (fn: () => Promise<Result>, done?: string) =>
    start(async () => {
      const r = await fn().catch(() => ({ ok: false as const, error: t.crm.errGeneric }))
      if (!r.ok) toast.error(r.error)
      else if (done) toast.success(done)
    })
  return [pending, run] as const
}

const money = (cents: number) => (cents / 100).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })

// Stage title as a pastel pill, like the board in the design system
const kindColor: Record<Stage["kind"], string> = {
  open: "bg-[#E6EBFE] text-[#1F34B0]",
  won: "bg-[#DDF3E8] text-[#0F5C38]",
  lost: "bg-[#FDE3E3] text-[#9B1C1C]",
}

export function Board({ stages, cards }: { stages: Stage[]; cards: BoardCard[] }) {
  const { t } = useT()
  return (
    <div className="flex gap-3 overflow-x-auto pb-2">
      {stages.map((s) => {
        const mine = cards.filter((c) => c.stageId === s.id)
        const total = mine.reduce((n, c) => n + (c.valueCents ?? 0), 0)
        return (
          <section key={s.id} aria-label={s.name} className="flex w-72 shrink-0 flex-col gap-3 rounded-2xl bg-muted/60 p-2">
            <header className="flex items-center justify-between gap-2 px-1 pt-1">
              <h2 className={cn("flex h-7 min-w-0 items-center gap-2 rounded-full px-3 text-xs font-semibold", kindColor[s.kind])}>
                <span className="truncate">{s.name}</span> <span className="font-normal opacity-70">{mine.length}</span>
              </h2>
              {total > 0 && <span className="text-xs text-muted-foreground">R$ {money(total)}</span>}
            </header>
            {s.human_only && <p className="px-1 text-xs text-muted-foreground">{t.crm.humanOnly}</p>}
            {mine.length ? mine.map((c) => <Card key={c.id} card={c} stages={stages} />) : <p className="px-1 py-4 text-center text-xs text-muted-foreground">{t.crm.emptyStage}</p>}
          </section>
        )
      })}
    </div>
  )
}

function Card({ card, stages }: { card: BoardCard; stages: Stage[] }) {
  const { t } = useT()
  const [pending, run] = useRun()
  const [lostTo, setLostTo] = useState<string | null>(null)
  const [reason, setReason] = useState("")
  const [value, setValue] = useState(card.valueCents == null ? "" : money(card.valueCents))

  const move = (stageId: string) => {
    const to = stages.find((s) => s.id === stageId)
    if (!to || to.id === card.stageId) return
    if (to.kind === "lost") {
      setLostTo(to.id)
      return
    }
    run(() => moveCard(card.id, to.id, card.updatedAt), t.crm.moved)
  }

  return (
    <article className="grid gap-2 rounded-2xl bg-card p-4 text-sm shadow-card">
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <ContactAvatar name={card.name} src={card.photo} channel={card.channel} size="sm" />
          <Link href={`/inbox?c=${card.contactId}`} className="truncate font-medium hover:underline" title={t.crm.openChat}>
            {card.name}
          </Link>
        </div>
        {card.humanMode && <UserRoundIcon className="size-4 shrink-0 text-warning" aria-label={t.crm.humanOnly} />}
      </div>
      {(card.origin || card.keyword) && (
        <p className="truncate text-xs text-muted-foreground">{[card.origin, card.keyword && `«${card.keyword}»`].filter(Boolean).join(" · ")}</p>
      )}
      {card.intent && <p className="line-clamp-2 text-xs">{card.intent}</p>}
      {card.lostReason && <p className="text-xs text-destructive">{card.lostReason}</p>}
      <form
        className="flex items-center gap-1"
        onSubmit={(e) => {
          e.preventDefault()
          run(() => saveCardValue(card.id, value))
        }}
      >
        <span className="text-xs text-muted-foreground">R$</span>
        <Input value={value} onChange={(e) => setValue(e.target.value)} inputMode="decimal" aria-label={t.crm.value} placeholder="0,00" className="h-7 text-xs" onBlur={() => value !== (card.valueCents == null ? "" : money(card.valueCents)) && run(() => saveCardValue(card.id, value))} />
      </form>
      <label className="grid gap-1 text-xs text-muted-foreground">
        {t.crm.moveTo}
        <select
          className="h-9 rounded-xl border bg-background px-2 text-sm text-foreground"
          value={lostTo ?? card.stageId}
          disabled={pending}
          onChange={(e) => move(e.target.value)}
        >
          {stages.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>
      </label>
      {lostTo && (
        <form
          className="grid gap-1"
          onSubmit={(e) => {
            e.preventDefault()
            if (!reason.trim()) return toast.error(t.crm.errReason)
            run(() => moveCard(card.id, lostTo, card.updatedAt, reason), t.crm.moved)
            setLostTo(null)
          }}
        >
          <label className="text-xs font-medium" htmlFor={`r-${card.id}`}>
            {t.crm.lostReason}
          </label>
          <Input id={`r-${card.id}`} autoFocus value={reason} onChange={(e) => setReason(e.target.value)} placeholder={t.crm.lostReasonPlaceholder} maxLength={200} className="h-8" />
          <div className="flex gap-1">
            <Button type="submit" size="sm" disabled={pending}>
              {t.crm.confirm}
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => setLostTo(null)}>
              {t.crm.cancel}
            </Button>
          </div>
        </form>
      )}
    </article>
  )
}

export function StageEditor({ pipelineId, stages, counts }: { pipelineId: string; stages: Stage[]; counts: Record<string, number> }) {
  const { t } = useT()
  const [pending, run] = useRun()
  const [name, setName] = useState("")
  return (
    <details className="rounded-2xl bg-card p-5 shadow-card">
      <summary className="cursor-pointer text-sm font-semibold">{t.crm.stagesTitle}</summary>
      <p className="mt-2 text-xs text-muted-foreground">{t.crm.stagesHint}</p>
      <ul className="mt-3 grid gap-2">
        {stages.map((s, i) => (
          <li key={s.id} className="flex flex-wrap items-center gap-2">
            <Input
              defaultValue={s.name}
              aria-label={t.crm.stagesTitle}
              maxLength={40}
              className="h-8 max-w-48"
              onBlur={(e) => e.target.value.trim() !== s.name && run(() => renameStage(s.id, e.target.value))}
            />
            <span className="w-24 text-xs text-muted-foreground">{t.crm[`kind_${s.kind}`]}</span>
            <label className="flex items-center gap-1 text-xs">
              <Switch checked={s.human_only} disabled={pending} onCheckedChange={(v) => run(() => setStageHumanOnly(s.id, Boolean(v)))} />
              {t.crm.humanOnly}
            </label>
            <Button size="icon-sm" variant="ghost" aria-label={t.crm.up} disabled={pending || i === 0} onClick={() => run(() => reorderStage(s.id, -1))}>
              <ArrowUpIcon />
            </Button>
            <Button size="icon-sm" variant="ghost" aria-label={t.crm.down} disabled={pending || i === stages.length - 1} onClick={() => run(() => reorderStage(s.id, 1))}>
              <ArrowDownIcon />
            </Button>
            <Button size="icon-sm" variant="ghost" aria-label={t.crm.delete} disabled={pending || (counts[s.id] ?? 0) > 0} onClick={() => run(() => removeStage(s.id))}>
              <Trash2Icon />
            </Button>
          </li>
        ))}
      </ul>
      <form
        className="mt-3 flex gap-2"
        onSubmit={(e) => {
          e.preventDefault()
          run(() => createStage(pipelineId, name))
          setName("")
        }}
      >
        <Input value={name} onChange={(e) => setName(e.target.value)} placeholder={t.crm.newStage} maxLength={40} className="h-8 max-w-48" aria-label={t.crm.newStage} />
        <Button type="submit" size="sm" disabled={pending || !name.trim()}>
          <PlusIcon /> {t.crm.addStage}
        </Button>
      </form>
    </details>
  )
}
