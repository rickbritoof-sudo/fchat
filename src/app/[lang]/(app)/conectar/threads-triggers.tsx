"use client"

import { useState } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { useT } from "@/components/i18n"
import { approveThreadsAutoReplyAction, approveThreadsTriggerAction, disableThreadsAutoReplyAction, createThreadsTriggerAction, deleteThreadsTriggerAction, disableThreadsTriggerAction, type ThreadsTriggerResult } from "./actions"

export type TriggerItem = { id: string; name: string; keywords: string[]; exclude: string[]; replyText: string; active: boolean }

/** Keyword triggers of one Threads profile: public reply with the owner's text. Born off, turned on only by Approve. */
export function ThreadsTriggers({ accountId, triggers, canReply, autoReply, hasAgent }: { accountId: string; triggers: TriggerItem[]; canReply: boolean; autoReply: boolean; hasAgent: boolean }) {
  const t = useT().t.threads
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [f, setF] = useState({ name: "", keywords: "", exclude: "", replyText: "" })
  const run = async (fn: () => Promise<ThreadsTriggerResult>) => {
    setPending(true)
    const r = await fn()
    setPending(false)
    setError(r.ok ? null : r.error)
    return r.ok
  }
  return (
    <div className="grid gap-3 rounded-md border border-border p-3">
      <h3 className="text-sm font-semibold">{t.autoTitle}</h3>
      <p className="text-xs text-muted-foreground">{t.autoNoDm}</p>
      {!canReply && <p role="alert" className="text-xs text-destructive">{t.autoNeedsReplyScopes}</p>}
      <div className="grid gap-1 rounded-md bg-muted/40 p-2 text-sm">
        <span className="font-medium">
          {t.autoAnyTitle} · <span className={autoReply ? "text-success" : "text-muted-foreground"}>{autoReply ? t.autoOn : t.autoOff}</span>
        </span>
        <span className="text-xs text-muted-foreground">{t.autoAnyHelp}</span>
        {!hasAgent && <span role="alert" className="text-xs text-destructive">{t.autoAnyNoAgent}</span>}
        {autoReply ? (
          <Button size="sm" variant="outline" className="w-fit" disabled={pending} onClick={() => run(() => disableThreadsAutoReplyAction(accountId))}>
            {t.autoDisable}
          </Button>
        ) : (
          <Button size="sm" className="w-fit" disabled={pending || !canReply || !hasAgent} onClick={() => run(() => approveThreadsAutoReplyAction(accountId))}>
            {t.autoApprove}
          </Button>
        )}
      </div>
      {triggers.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t.autoEmpty}</p>
      ) : (
        <ul className="grid gap-2">
          {triggers.map((x) => (
            <li key={x.id} className="grid gap-1 rounded-md bg-muted/40 p-2 text-sm">
              <span className="font-medium">
                {x.name} · <span className={x.active ? "text-success" : "text-muted-foreground"}>{x.active ? t.autoOn : t.autoOff}</span>
              </span>
              <span className="text-xs text-muted-foreground">{x.keywords.join(", ")}{x.exclude.length ? ` · ✕ ${x.exclude.join(", ")}` : ""}</span>
              <span className="whitespace-pre-wrap text-xs">{x.replyText}</span>
              <span className="flex flex-wrap gap-2">
                {x.active ? (
                  <Button size="sm" variant="outline" disabled={pending} onClick={() => run(() => disableThreadsTriggerAction(accountId, x.id))}>
                    {t.autoDisable}
                  </Button>
                ) : (
                  <Button size="sm" disabled={pending || !canReply} onClick={() => run(() => approveThreadsTriggerAction(accountId, x.id))}>
                    {t.autoApprove}
                  </Button>
                )}
                <Button size="sm" variant="ghost" disabled={pending} onClick={() => confirm(t.autoDeleteConfirm) && run(() => deleteThreadsTriggerAction(accountId, x.id))}>
                  {t.autoDelete}
                </Button>
              </span>
            </li>
          ))}
        </ul>
      )}
      <form
        className="grid gap-2"
        onSubmit={async (e) => {
          e.preventDefault()
          if (await run(() => createThreadsTriggerAction(accountId, f))) setF({ name: "", keywords: "", exclude: "", replyText: "" })
        }}
      >
        <label className="grid gap-1 text-sm">
          {t.autoName}
          <Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required maxLength={80} />
        </label>
        <label className="grid gap-1 text-sm">
          {t.autoKeywords}
          <Input value={f.keywords} onChange={(e) => setF({ ...f, keywords: e.target.value })} required placeholder="link, quero, preço" />
        </label>
        <label className="grid gap-1 text-sm">
          {t.autoExclude}
          <Input value={f.exclude} onChange={(e) => setF({ ...f, exclude: e.target.value })} />
        </label>
        <label className="grid gap-1 text-sm">
          {t.autoReply}
          <Textarea value={f.replyText} onChange={(e) => setF({ ...f, replyText: e.target.value })} rows={3} maxLength={500} required />
        </label>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <Button type="submit" variant="outline" className="w-fit" disabled={pending}>
          {t.autoCreate}
        </Button>
      </form>
    </div>
  )
}
