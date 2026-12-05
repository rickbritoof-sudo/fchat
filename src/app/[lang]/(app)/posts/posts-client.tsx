"use client"

import { useState, useTransition } from "react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Switch } from "@/components/ui/switch"
import { Textarea } from "@/components/ui/textarea"
import { useT } from "@/components/i18n"
import { approvePostAction, cancelScheduleAction, createDraftAction, deletePostAction, publishPostAction, schedulePostAction, setSwitchAction, type Result } from "./actions"

const MODULES = ["automation", "posts", "ads", "publishing", "like_comments"] as const

export function Switches({ accountId, state, isPage }: { accountId: string; state: Record<(typeof MODULES)[number], boolean>; isPage?: boolean }) {
  const { t } = useT()
  const [pending, start] = useTransition()
  return (
    <section aria-label={t.posts.switchesTitle} className="grid gap-2 rounded-lg border p-3">
      <h2 className="text-sm font-semibold">{t.posts.switchesTitle}</h2>
      <p className="text-xs text-muted-foreground">{t.posts.switchesHint}</p>
      <ul className="grid gap-2 sm:grid-cols-2">
        {MODULES.filter((m) => m !== "like_comments" || isPage).map((m) => (
          <li key={m} className="flex items-center justify-between gap-3 rounded-md bg-muted/50 px-3 py-2">
            <label htmlFor={`sw-${m}`} className="grid gap-0.5 text-sm">
              <span className="font-medium">{t.posts[`switch_${m}`]}</span>
              <span className="text-xs text-muted-foreground">{t.posts[`switchHelp_${m}`]}</span>
            </label>
            <span className="flex items-center gap-2 text-xs font-medium">
              {state[m] ? t.posts.on : t.posts.off}
              <Switch id={`sw-${m}`} checked={state[m]} disabled={pending} onCheckedChange={(v) => start(async () => void (await setSwitchAction(accountId, m, Boolean(v))))} />
            </span>
          </li>
        ))}
      </ul>
    </section>
  )
}

function useAction() {
  const [pending, start] = useTransition()
  const run = (fn: () => Promise<Result>) =>
    start(async () => {
      const r = await fn()
      if (!r.ok) toast.error(r.error)
    })
  return { pending, run }
}

export function ApproveButton({ accountId, postId }: { accountId: string; postId: string }) {
  const { t } = useT()
  const { pending, run } = useAction()
  return (
    <Button size="sm" disabled={pending} onClick={() => run(() => approvePostAction(accountId, postId))}>
      {t.posts.approve}
    </Button>
  )
}

export function PublishButton({ accountId, postId }: { accountId: string; postId: string }) {
  const { t } = useT()
  const [pending, start] = useTransition()
  return (
    <Button
      size="sm"
      disabled={pending}
      onClick={() =>
        confirm(t.posts.publishConfirm) &&
        start(async () => {
          const r = await publishPostAction(accountId, postId)
          if (!r.ok) toast.error(r.error)
          else toast.success(r.processing ? t.posts.stillProcessing : t.posts.publishedOk)
        })
      }
    >
      {t.posts.publishNow}
    </Button>
  )
}

export function ScheduleForm({ accountId, postId }: { accountId: string; postId: string }) {
  const { t } = useT()
  const { pending, run } = useAction()
  const [at, setAt] = useState("")
  return (
    <form
      className="flex flex-wrap items-center gap-2"
      onSubmit={(e) => {
        e.preventDefault()
        if (at) run(() => schedulePostAction(accountId, postId, at))
      }}
    >
      <Input type="datetime-local" value={at} onChange={(e) => setAt(e.target.value)} required aria-label={t.posts.scheduleAt} className="h-8 w-auto" />
      <Button size="sm" variant="outline" type="submit" disabled={pending}>
        {t.posts.schedule}
      </Button>
    </form>
  )
}

export function CancelScheduleButton({ accountId, postId }: { accountId: string; postId: string }) {
  const { t } = useT()
  const { pending, run } = useAction()
  return (
    <Button size="sm" variant="outline" disabled={pending} onClick={() => run(() => cancelScheduleAction(accountId, postId))}>
      {t.posts.cancelSchedule}
    </Button>
  )
}

export function DeleteButton({ accountId, postId }: { accountId: string; postId: string }) {
  const { t } = useT()
  const { pending, run } = useAction()
  return (
    <Button size="sm" variant="outline" disabled={pending} onClick={() => confirm(t.posts.deleteConfirm) && run(() => deletePostAction(accountId, postId))}>
      {t.posts.delete}
    </Button>
  )
}

export function NewDraftForm({ accountId, platform, destinations = [] }: { accountId: string; platform: string; destinations?: { id: string; label: string }[] }) {
  const { t } = useT()
  const { pending, run } = useAction()
  const [open, setOpen] = useState(false)
  const [dest, setDest] = useState<string[]>([])
  const [f, setF] = useState({ type: "image", mediaUrls: "", caption: "", hashtags: "", firstComment: "" })
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }))
  if (!open) return <Button onClick={() => setOpen(true)}>{t.posts.newDraft}</Button>
  return (
    <form
      className="grid gap-3 rounded-lg border p-4"
      onSubmit={(e) => {
        e.preventDefault()
        run(async () => {
          const r = await createDraftAction(accountId, f, dest)
          if (r.ok) {
            setOpen(false)
            setDest([])
            setF({ type: "image", mediaUrls: "", caption: "", hashtags: "", firstComment: "" })
            toast.success(t.posts.draftSaved)
          }
          return r
        })
      }}
    >
      <label className="grid gap-1 text-sm">
        {t.posts.fieldType}
        <select className="h-9 rounded-md border bg-background px-2" value={f.type} onChange={set("type")}>
          {((platform === "facebook" ? ["text", "image", "video", "reel"] : platform === "threads" ? ["text", "image", "video"] : ["image", "video", "reel", "carousel"]) as ("text" | "image" | "video" | "reel" | "carousel")[]).map((x) => (
            <option key={x} value={x}>
              {t.posts[`type_${x}`]}
            </option>
          ))}
        </select>
      </label>
      <label className="grid gap-1 text-sm">
        {t.posts.fieldMedia}
        <Textarea value={f.mediaUrls} onChange={set("mediaUrls")} rows={3} placeholder="https://…/foto.jpg" required={f.type !== "text"} disabled={f.type === "text"} />
        <span className="text-xs text-muted-foreground">{t.posts.fieldMediaHint}</span>
      </label>
      <label className="grid gap-1 text-sm">
        {t.posts.fieldCaption}
        <Textarea value={f.caption} onChange={set("caption")} rows={4} maxLength={platform === "threads" ? 500 : 2200} />
      </label>
      <label className="grid gap-1 text-sm">
        {t.posts.fieldHashtags}
        <Input value={f.hashtags} onChange={set("hashtags")} placeholder="#odontologia #sares" />
      </label>
      <label className="grid gap-1 text-sm">
        {t.posts.fieldFirstComment}
        <Input value={f.firstComment} onChange={set("firstComment")} />
      </label>
      <fieldset className="grid gap-1 text-sm">
        <legend className="font-medium">{t.posts.destinations}</legend>
        {destinations.length === 0 ? (
          <span className="text-xs text-muted-foreground">{t.posts.noDestinations}</span>
        ) : (
          destinations.map((d) => (
            <label key={d.id} className="flex items-center gap-2">
              <input type="checkbox" checked={dest.includes(d.id)} onChange={(e) => setDest((x) => (e.target.checked ? [...x, d.id] : x.filter((i) => i !== d.id)))} />
              {d.label}
            </label>
          ))
        )}
        <span className="text-xs text-muted-foreground">{t.posts.destinationsHint}</span>
      </fieldset>
      <div className="flex gap-2">
        <Button type="submit" disabled={pending}>
          {t.posts.saveDraft}
        </Button>
        <Button type="button" variant="outline" onClick={() => setOpen(false)}>
          {t.posts.cancel}
        </Button>
      </div>
    </form>
  )
}
