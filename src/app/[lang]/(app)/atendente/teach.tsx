"use client"

import { useState, useTransition } from "react"
import { CheckIcon, PencilIcon, ThumbsUpIcon } from "lucide-react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/textarea"
import { useT } from "@/components/i18n"

type Result = { ok: true } | { ok: false; error: string }

/** Approve or correct one AI answer: either way it becomes an example the AI follows. */
export function TeachAnswer({ answer, save }: { answer: string; save: (corrected: string | null) => Promise<Result> }) {
  const { t } = useT()
  const a = t.ai
  const [done, setDone] = useState<"approved" | "corrected" | null>(null)
  const [editing, setEditing] = useState(false)
  const [text, setText] = useState(answer)
  const [pending, start] = useTransition()
  const run = (corrected: string | null) =>
    start(async () => {
      const r = await save(corrected).catch(() => ({ ok: false as const, error: a.errToggle }))
      if (!r.ok) return void toast.error(r.error)
      setDone(corrected === null ? "approved" : "corrected")
      setEditing(false)
      toast.success(corrected === null ? a.approved : a.corrected)
    })
  if (done)
    return (
      <span className="flex items-center gap-1 text-[11px] text-success">
        <CheckIcon className="size-3" aria-hidden /> {done === "approved" ? a.approved : a.corrected}
      </span>
    )
  if (editing)
    return (
      <div className="grid gap-1.5">
        <Textarea value={text} onChange={(e) => setText(e.target.value)} placeholder={a.correctPlaceholder} className="min-h-20 bg-background text-sm" autoFocus />
        <div className="flex gap-1.5">
          <Button type="button" size="sm" loading={pending} disabled={!text.trim()} onClick={() => run(text)}>
            {a.saveCorrection}
          </Button>
          <Button type="button" size="sm" variant="ghost" onClick={() => setEditing(false)}>
            {a.lessonCancel}
          </Button>
        </div>
      </div>
    )
  return (
    <span className="flex gap-1">
      <Button type="button" size="sm" variant="ghost" className="h-7 px-2 text-muted-foreground" loading={pending} onClick={() => run(null)}>
        <ThumbsUpIcon aria-hidden /> {a.approve}
      </Button>
      <Button type="button" size="sm" variant="ghost" className="h-7 px-2 text-muted-foreground" onClick={() => setEditing(true)}>
        <PencilIcon aria-hidden /> {a.correct}
      </Button>
    </span>
  )
}
