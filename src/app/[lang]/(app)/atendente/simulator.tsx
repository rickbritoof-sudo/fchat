"use client"

import { useEffect, useRef, useState, useTransition } from "react"
import { ClipboardListIcon, ExternalLinkIcon, MessageCircleIcon, RotateCcwIcon, SendIcon, UserRoundIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { useT } from "@/components/i18n"
import { fmt } from "@/lib/i18n/locale"
import { cn } from "@/lib/utils"
import { saveLesson, simulate, type SimExtras, type SimMessage } from "./actions"
import { TeachAnswer } from "./teach"

type Line =
  | { kind: "in"; text: string }
  | { kind: "out"; text: string; meta?: string; question?: string; whatsapp?: SimExtras["whatsapp"] }
  | { kind: "note"; text: string; tone: "handoff" | "error" }
  | { kind: "data"; data: NonNullable<SimExtras["data"]> }

export function Simulator() {
  const { t } = useT()
  const a = t.ai
  const [lines, setLines] = useState<Line[]>([])
  const [draft, setDraft] = useState("")
  const [pending, start] = useTransition()
  const end = useRef<HTMLDivElement>(null)
  useEffect(() => {
    end.current?.scrollIntoView({ block: "nearest" })
  }, [lines, pending])

  // the conversation the model sees: patient and AI messages, without notes
  const history = (ls: Line[]): SimMessage[] =>
    ls.flatMap((l): SimMessage[] => (l.kind === "note" || l.kind === "data" ? [] : [{ direction: l.kind, text: l.text }]))

  function send() {
    const text = draft.trim()
    if (!text || pending) return
    const before = lines
    setLines([...before, { kind: "in", text }])
    setDraft("")
    start(async () => {
      const r = await simulate(history(before), text).catch((e) => ({ kind: "error" as const, error: String(e) }))
      setLines((ls) => {
        if (r.kind === "error") return [...ls, { kind: "note", tone: "error", text: r.error }]
        const meta = r.kind === "reply" ? fmt(a.simCost, { model: r.model, cost: r.costUsd.toFixed(4) }) : undefined
        const out: Line[] = [{ kind: "out", text: r.text, meta, question: r.kind === "reply" ? text : undefined, whatsapp: r.whatsapp }]
        if (r.kind === "handoff") out.push({ kind: "note", tone: "handoff", text: fmt(a.simHandoff, { reason: r.reason }) })
        const d = r.data
        if (d && (Object.keys(d.fields).length || d.tags.length || d.summary)) out.push({ kind: "data", data: d })
        return [...ls, ...out]
      })
    })
  }

  return (
    <div className="grid gap-3 rounded-md bg-card p-4 shadow-card sm:p-5">
      <div className="grid max-h-[28rem] min-h-48 content-start gap-2 overflow-y-auto rounded-lg bg-muted/50 p-3" aria-live="polite">
        {lines.length === 0 && <p className="m-auto text-sm text-muted-foreground">{a.simEmpty}</p>}
        {lines.map((l, i) =>
          l.kind === "data" ? (
            <div key={i} className="grid gap-1 justify-self-center rounded-md border border-dashed bg-card/60 px-3 py-2 text-xs text-muted-foreground">
              <p className="flex items-center gap-1.5 font-medium text-foreground">
                <ClipboardListIcon className="size-3.5" aria-hidden /> {a.simData}
              </p>
              {Object.entries(l.data.fields).map(([k, v]) => (
                <p key={k}>
                  <span className="font-medium">{k}:</span> {v}
                </p>
              ))}
              {l.data.tags.length > 0 && (
                <p className="flex flex-wrap items-center gap-1">
                  <span className="font-medium">{a.simTags}:</span>
                  {l.data.tags.map((tg) => (
                    <span key={tg} className="rounded-full bg-muted px-2 py-0.5 text-foreground">
                      {tg}
                    </span>
                  ))}
                </p>
              )}
              {l.data.summary && (
                <p>
                  <span className="font-medium">{a.simSummary}:</span> {l.data.summary}
                </p>
              )}
            </div>
          ) : l.kind === "note" ? (
            <p
              key={i}
              className={cn(
                "flex items-center gap-1.5 justify-self-center rounded-full px-3 py-1 text-xs",
                l.tone === "handoff" ? "bg-warning-subtle text-warning" : "bg-danger-subtle text-destructive",
              )}
            >
              {l.tone === "handoff" && <UserRoundIcon className="size-3.5" aria-hidden />}
              {l.text}
            </p>
          ) : (
            <div key={i} className={cn("grid max-w-[85%] gap-0.5", l.kind === "in" ? "justify-self-end" : "justify-self-start")}>
              <span className="sr-only">{l.kind === "in" ? a.simYou : a.simAi}:</span>
              <p
                className={cn(
                  "rounded-2xl px-3 py-2 text-sm whitespace-pre-wrap",
                  l.kind === "in" ? "rounded-br-sm bg-primary text-primary-foreground" : "rounded-bl-sm bg-card shadow-card",
                )}
              >
                {l.text}
              </p>
              {l.kind === "out" && l.whatsapp && (
                <div className="grid gap-1 rounded-2xl rounded-tl-sm bg-card p-2 shadow-card">
                  <a
                    href={l.whatsapp.url}
                    target="_blank"
                    rel="noreferrer"
                    className="flex items-center justify-center gap-1.5 rounded-lg border px-3 py-1.5 text-sm font-medium text-link hover:bg-accent"
                  >
                    <MessageCircleIcon className="size-4" aria-hidden /> {l.whatsapp.title} <ExternalLinkIcon className="size-3" aria-hidden />
                  </a>
                  <p className="px-1 text-[11px] text-muted-foreground">
                    {a.simWhatsapp} “{l.whatsapp.message}”
                  </p>
                </div>
              )}
              {l.kind === "out" && l.meta && <span className="text-[11px] text-muted-foreground">{l.meta}</span>}
              {l.kind === "out" && l.question && (
                <TeachAnswer
                  answer={l.text}
                  save={(corrected) => saveLesson({ kind: "example", question: l.question, answer: corrected ?? l.text, source: "simulator" })}
                />
              )}
            </div>
          ),
        )}
        {pending && (
          <p className="justify-self-start rounded-2xl rounded-bl-sm bg-card px-3 py-2 text-sm text-muted-foreground shadow-card" aria-label="…">
            <span className="animate-pulse">•••</span>
          </p>
        )}
        <div ref={end} />
      </div>
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault()
          send()
        }}
      >
        <Input
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder={a.simPlaceholder}
          aria-label={a.simPlaceholder}
          maxLength={1000}
          className="min-w-0 flex-1"
        />
        <Button type="submit" loading={pending} disabled={!draft.trim()} aria-label={a.simSend}>
          <SendIcon aria-hidden />
          <span className="hidden sm:inline">{a.simSend}</span>
        </Button>
        <Button type="button" variant="ghost" onClick={() => setLines([])} disabled={pending || !lines.length} aria-label={a.simReset}>
          <RotateCcwIcon aria-hidden />
        </Button>
      </form>
    </div>
  )
}
