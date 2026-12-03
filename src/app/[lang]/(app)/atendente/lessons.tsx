"use client"

import { useState, useTransition } from "react"
import { BookOpenIcon, PencilIcon, ScaleIcon, SparklesIcon, Trash2Icon, Undo2Icon } from "lucide-react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Switch } from "@/components/ui/switch"
import { Textarea } from "@/components/ui/textarea"
import { useT } from "@/components/i18n"
import { cn } from "@/lib/utils"
import { editLesson, removeLesson, saveLesson, undoAutoLesson } from "./actions"
import { useAgent } from "./agent-context"

export type LessonView = { id: string; kind: "example" | "rule"; question: string; answer: string; enabled: boolean; source: "manual" | "inbox" | "simulator" | "coordinator" | "auto"; risk: "low" | "high"; autoActivated: boolean; reason: string }

export function Lessons({ lessons }: { lessons: LessonView[] }) {
  const { t } = useT()
  const a = t.ai
  return (
    <div className="grid gap-3 rounded-md bg-card p-4 shadow-card sm:p-5">
      <p className="text-sm text-muted-foreground">{a.lessonsText}</p>
      <AddLesson />
      {lessons.length === 0 ? (
        <p className="rounded-md bg-muted/50 p-3 text-sm text-muted-foreground">{a.lessonsEmpty}</p>
      ) : (
        <ul className="grid gap-2">
          {lessons.map((l) => (
            <LessonItem key={l.id} lesson={l} />
          ))}
        </ul>
      )}
    </div>
  )
}

function AddLesson() {
  const agentId = useAgent()
  const { t } = useT()
  const a = t.ai
  const [kind, setKind] = useState<"rule" | "example">("rule")
  const [question, setQuestion] = useState("")
  const [answer, setAnswer] = useState("")
  const [pending, start] = useTransition()
  const add = () =>
    start(async () => {
      const r = await saveLesson(agentId, { kind, question, answer, source: "manual" })
      if (!r.ok) return void toast.error(r.error)
      setQuestion("")
      setAnswer("")
      toast.success(a.lessonAdded)
    })
  return (
    <div className="grid gap-2 rounded-md border p-3">
      <div className="flex gap-1" role="group">
        {(["rule", "example"] as const).map((k) => (
          <Button key={k} type="button" size="sm" variant={kind === k ? "default" : "ghost"} aria-pressed={kind === k} onClick={() => setKind(k)}>
            {k === "rule" ? a.lessonRule : a.lessonExample}
          </Button>
        ))}
      </div>
      {kind === "example" && <Input value={question} onChange={(e) => setQuestion(e.target.value)} placeholder={a.lessonQuestion} aria-label={a.lessonQuestion} maxLength={1500} />}
      <Textarea
        value={answer}
        onChange={(e) => setAnswer(e.target.value)}
        placeholder={kind === "rule" ? a.lessonRulePlaceholder : a.lessonAnswer}
        aria-label={kind === "rule" ? a.lessonRuleText : a.lessonAnswer}
        maxLength={1500}
        className="min-h-16"
      />
      <div>
        <Button type="button" size="sm" loading={pending} disabled={!answer.trim() || (kind === "example" && !question.trim())} onClick={add}>
          {a.lessonAdd}
        </Button>
      </div>
    </div>
  )
}

function LessonItem({ lesson: l }: { lesson: LessonView }) {
  const { t } = useT()
  const a = t.ai
  const [editing, setEditing] = useState(false)
  const [question, setQuestion] = useState(l.question)
  const [answer, setAnswer] = useState(l.answer)
  const [pending, start] = useTransition()
  const run = (fn: () => Promise<unknown>) => start(async () => void (await fn()))
  const Icon = l.kind === "rule" ? ScaleIcon : BookOpenIcon
  return (
    <li className={cn("grid gap-2 rounded-md border p-3 text-sm", !l.enabled && "opacity-60")}>
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        <Icon className="size-3.5" aria-hidden />
        <span className="font-medium text-foreground">{l.kind === "rule" ? a.lessonRule : a.lessonExample}</span>
        <span>· {a[`lessonFrom_${l.source}`]}</span>
        {l.source === "auto" && l.autoActivated && (
          <span className="inline-flex items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-foreground">
            <SparklesIcon className="size-3" aria-hidden /> {a.lessonAuto}
          </span>
        )}
        {l.risk === "high" && <span className="rounded-full bg-muted px-2 py-0.5">{a.lessonHigh}</span>}
        <label className="ml-auto flex items-center gap-1.5">
          <Switch
            size="sm"
            checked={l.enabled}
            disabled={pending}
            onCheckedChange={(enabled) => run(() => editLesson(l.id, { enabled }))}
            aria-label={a.lessonOn}
          />
          {a.lessonOn}
        </label>
      </div>
      {editing ? (
        <>
          {l.kind === "example" && <Input value={question} onChange={(e) => setQuestion(e.target.value)} aria-label={a.lessonQuestion} maxLength={1500} />}
          <Textarea value={answer} onChange={(e) => setAnswer(e.target.value)} aria-label={a.lessonAnswer} maxLength={1500} className="min-h-16" />
          <div className="flex gap-1.5">
            <Button
              type="button"
              size="sm"
              loading={pending}
              onClick={() =>
                start(async () => {
                  const r = await editLesson(l.id, { question, answer })
                  if (!r.ok) return void toast.error(r.error)
                  setEditing(false)
                })
              }
            >
              {a.lessonSave}
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => setEditing(false)}>
              {a.lessonCancel}
            </Button>
          </div>
        </>
      ) : (
        <div className="grid gap-1">
          {l.kind === "example" && <p className="text-muted-foreground">“{l.question}”</p>}
          <p className="whitespace-pre-wrap">{l.answer}</p>
        </div>
      )}
      {!l.enabled && l.reason.startsWith("consolidated:") && <p className="text-xs text-muted-foreground">{a.lessonOffWhy}</p>}
      {!editing && (
        <div className="flex gap-1">
          {l.autoActivated && l.enabled && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="h-7 px-2 text-muted-foreground"
              loading={pending}
              onClick={() =>
                start(async () => {
                  const r = await undoAutoLesson(l.id)
                  if (r.ok) toast.success(a.lessonUndone)
                  else toast.error(r.error)
                })
              }
            >
              <Undo2Icon aria-hidden /> {a.lessonUndo}
            </Button>
          )}
          <Button type="button" size="sm" variant="ghost" className="h-7 px-2 text-muted-foreground" onClick={() => setEditing(true)}>
            <PencilIcon aria-hidden /> {a.lessonEdit}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="h-7 px-2 text-muted-foreground"
            loading={pending}
            onClick={() =>
              run(async () => {
                await removeLesson(l.id)
                toast.success(a.lessonDeleted)
              })
            }
          >
            <Trash2Icon aria-hidden /> {a.lessonDelete}
          </Button>
        </div>
      )}
    </li>
  )
}
