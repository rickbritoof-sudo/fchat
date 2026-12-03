"use client"

import { useTransition } from "react"
import { BookOpenIcon, CheckIcon, ScaleIcon, XIcon } from "lucide-react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { useT } from "@/components/i18n"
import { approveDraft, rejectDraft } from "./actions"

export type DraftView = { id: string; kind: "example" | "rule"; question: string; answer: string; when: string; agent: string }

export function Drafts({ drafts, showAgent }: { drafts: DraftView[]; showAgent: boolean }) {
  const { t } = useT()
  const a = t.ai
  if (!drafts.length) return <p className="rounded-md bg-muted/50 p-3 text-sm text-muted-foreground">{a.coordDraftsEmpty}</p>
  return (
    <ul className="grid gap-2">
      {drafts.map((d) => (
        <Draft key={d.id} draft={d} showAgent={showAgent} />
      ))}
    </ul>
  )
}

function Draft({ draft: d, showAgent }: { draft: DraftView; showAgent: boolean }) {
  const { t } = useT()
  const a = t.ai
  const [pending, start] = useTransition()
  const run = (fn: () => Promise<{ ok: boolean; error?: string }>, done: string) =>
    start(async () => {
      const r = await fn()
      if (r.ok) toast.success(done)
      else toast.error(r.error ?? a.lessonNotFound)
    })
  const Icon = d.kind === "rule" ? ScaleIcon : BookOpenIcon
  return (
    <li className="grid gap-2 rounded-md border p-3 text-sm">
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <Icon className="size-3.5" aria-hidden />
        <span className="font-medium text-foreground">{d.kind === "rule" ? a.lessonRule : a.lessonExample}</span>
        {showAgent && d.agent && <span>· {d.agent}</span>}
        <span>· {d.when}</span>
      </div>
      {d.kind === "example" && d.question && <p className="text-muted-foreground">“{d.question}”</p>}
      <p className="whitespace-pre-wrap">{d.answer}</p>
      <div className="flex gap-1.5">
        <Button type="button" size="sm" loading={pending} onClick={() => run(() => approveDraft(d.id), a.coordApproved)}>
          <CheckIcon aria-hidden /> {a.coordApprove}
        </Button>
        <Button type="button" size="sm" variant="ghost" disabled={pending} onClick={() => run(() => rejectDraft(d.id), a.coordRejected)}>
          <XIcon aria-hidden /> {a.coordReject}
        </Button>
      </div>
    </li>
  )
}
