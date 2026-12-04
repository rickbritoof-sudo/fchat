"use client"

import { useState, useTransition } from "react"
import { AtSignIcon, CircleDotIcon, KeyRoundIcon, LinkIcon, PencilIcon, Trash2Icon } from "lucide-react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Switch } from "@/components/ui/switch"
import { Textarea } from "@/components/ui/textarea"
import { useT } from "@/components/i18n"
import { fmt } from "@/lib/i18n/locale"
import { cn } from "@/lib/utils"
import { changeAnswerAll, changeAnswerComments, createKeywordTrigger, editKeywordTrigger, removeKeywordTrigger, saveStory } from "./actions"
import { useAgent } from "./agent-context"

export type TriggerView = {
  id: string
  kind: "keyword" | "story_reply" | "story_mention"
  keywords: string[]
  instruction: string
  linkTitle: string
  linkUrl: string
  enabled: boolean
  hits7d: number
}

export function Triggers({
  triggers,
  answerAll,
  answerComments,
  aiOn,
}: {
  triggers: TriggerView[]
  answerAll: boolean
  answerComments: boolean
  aiOn: boolean
}) {
  const { t } = useT()
  const a = t.ai
  const story = (kind: "story_reply" | "story_mention") => triggers.find((x) => x.kind === kind)
  const keywords = triggers.filter((x) => x.kind === "keyword")
  return (
    <div className="grid gap-3">
      <div className="grid gap-3 rounded-md bg-card p-4 shadow-card sm:p-5">
        <p className="text-sm text-muted-foreground">{a.trigText}</p>
        {!aiOn && <p className="rounded-md bg-muted/50 p-3 text-sm text-muted-foreground">{a.trigNeedAi}</p>}
        <Scope answerAll={answerAll} />
        <AnswerComments on={answerComments} />
      </div>

      <div className="grid gap-3 rounded-md bg-card p-4 shadow-card sm:p-5">
        <h3 className="font-medium">{a.trigStoriesTitle}</h3>
        <StoryCase kind="story_reply" current={story("story_reply")} />
        <StoryCase kind="story_mention" current={story("story_mention")} />
      </div>

      <div className="grid gap-3 rounded-md bg-card p-4 shadow-card sm:p-5">
        <h3 className="font-medium">{a.trigKeywordsTitle}</h3>
        <TriggerEditor mode="new" />
        {keywords.length === 0 ? (
          <p className="rounded-md bg-muted/50 p-3 text-sm text-muted-foreground">{a.trigEmpty}</p>
        ) : (
          <ul className="grid gap-2">
            {keywords.map((k) => (
              <KeywordItem key={k.id} trigger={k} />
            ))}
          </ul>
        )}
      </div>
    </div>
  )
}

function Scope({ answerAll }: { answerAll: boolean }) {
  const agentId = useAgent()
  const { t } = useT()
  const a = t.ai
  const [pending, start] = useTransition()
  return (
    <div className="grid gap-1.5">
      <span className="text-sm font-medium">{a.trigScopeLabel}</span>
      <div className="flex flex-wrap gap-1" role="group" aria-label={a.trigScopeLabel}>
        {[true, false].map((v) => (
          <Button
            key={String(v)}
            type="button"
            size="sm"
            variant={answerAll === v ? "default" : "outline"}
            aria-pressed={answerAll === v}
            disabled={pending}
            onClick={() => start(() => changeAnswerAll(agentId, v))}
          >
            {v ? a.trigScopeAll : a.trigScopeTriggers}
          </Button>
        ))}
      </div>
      <p className="text-xs text-muted-foreground">{a.trigScopeHelp}</p>
    </div>
  )
}

function AnswerComments({ on }: { on: boolean }) {
  const agentId = useAgent()
  const { t } = useT()
  const a = t.ai
  const [pending, start] = useTransition()
  return (
    <div className="flex items-start justify-between gap-3 border-t pt-3">
      <div className="grid gap-1">
        <span className="text-sm font-medium">{a.trigCommentsLabel}</span>
        <p className="text-xs text-muted-foreground">{a.trigCommentsHelp}</p>
      </div>
      <Switch
        checked={on}
        disabled={pending}
        aria-label={a.trigCommentsLabel}
        onCheckedChange={(v) => start(() => changeAnswerComments(agentId, v))}
      />
    </div>
  )
}

function StoryCase({ kind, current }: { kind: "story_reply" | "story_mention"; current?: TriggerView }) {
  const agentId = useAgent()
  const { t } = useT()
  const a = t.ai
  const [enabled, setEnabled] = useState(current?.enabled ?? false)
  const [instruction, setInstruction] = useState(current?.instruction ?? "")
  const [linkTitle, setLinkTitle] = useState(current?.linkTitle ?? "")
  const [linkUrl, setLinkUrl] = useState(current?.linkUrl ?? "")
  const [pending, start] = useTransition()
  const Icon = kind === "story_reply" ? CircleDotIcon : AtSignIcon
  const save = (next = enabled) =>
    start(async () => {
      const r = await saveStory(agentId, kind, { enabled: next, instruction, linkTitle, linkUrl })
      if (!r.ok) {
        setEnabled(current?.enabled ?? false)
        return void toast.error(r.error)
      }
      toast.success(a.trigSaved)
    })
  return (
    <div className={cn("grid gap-2 rounded-md border p-3", !enabled && "bg-muted/30")}>
      <label className="flex items-start gap-2">
        <Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
        <span className="grid flex-1 gap-0.5">
          <span className="text-sm font-medium">{kind === "story_reply" ? a.trigStoryReply : a.trigStoryMention}</span>
          <span className="text-xs text-muted-foreground">{kind === "story_reply" ? a.trigStoryReplyHelp : a.trigStoryMentionHelp}</span>
        </span>
        <Switch
          checked={enabled}
          disabled={pending}
          onCheckedChange={(v) => {
            setEnabled(v)
            save(v)
          }}
          aria-label={kind === "story_reply" ? a.trigStoryReply : a.trigStoryMention}
        />
      </label>
      {current && current.hits7d > 0 && <p className="text-xs text-muted-foreground">{fmt(a.trigHits, { n: current.hits7d })}</p>}
      <Textarea
        value={instruction}
        onChange={(e) => setInstruction(e.target.value)}
        placeholder={kind === "story_reply" ? a.trigStoryReplyPh : a.trigStoryMentionPh}
        aria-label={a.trigInstruction}
        maxLength={1000}
        className="min-h-16"
      />
      <LinkFields title={linkTitle} url={linkUrl} setTitle={setLinkTitle} setUrl={setLinkUrl} />
      <div>
        <Button type="button" size="sm" variant="outline" loading={pending} onClick={() => save()}>
          {a.trigSave}
        </Button>
      </div>
    </div>
  )
}

function LinkFields({ title, url, setTitle, setUrl }: { title: string; url: string; setTitle: (v: string) => void; setUrl: (v: string) => void }) {
  const { t } = useT()
  const a = t.ai
  return (
    <div className="grid gap-1">
      <div className="grid gap-2 sm:grid-cols-[1fr_2fr]">
        <Input value={title} onChange={(e) => setTitle(e.target.value)} placeholder={a.trigLinkTitle} aria-label={a.trigLinkTitle} maxLength={20} />
        <Input value={url} onChange={(e) => setUrl(e.target.value)} placeholder={a.trigLinkUrl} aria-label={a.trigLinkUrl} maxLength={500} inputMode="url" />
      </div>
      <p className="text-xs text-muted-foreground">{a.trigLinkHelp}</p>
    </div>
  )
}

function TriggerEditor({ mode, trigger, done }: { mode: "new" | "edit"; trigger?: TriggerView; done?: () => void }) {
  const agentId = useAgent()
  const { t } = useT()
  const a = t.ai
  const [keywords, setKeywords] = useState(trigger?.keywords.join(", ") ?? "")
  const [instruction, setInstruction] = useState(trigger?.instruction ?? "")
  const [linkTitle, setLinkTitle] = useState(trigger?.linkTitle ?? "")
  const [linkUrl, setLinkUrl] = useState(trigger?.linkUrl ?? "")
  const [pending, start] = useTransition()
  const submit = () =>
    start(async () => {
      const f = { keywords, instruction, linkTitle, linkUrl }
      const r = mode === "new" ? await createKeywordTrigger(agentId, f) : await editKeywordTrigger(trigger!.id, f)
      if (!r.ok) return void toast.error(r.error)
      if (mode === "new") {
        setKeywords("")
        setInstruction("")
        setLinkTitle("")
        setLinkUrl("")
        toast.success(a.trigAdded)
      }
      done?.()
    })
  return (
    <div className={cn("grid gap-2", mode === "new" && "rounded-md border p-3")}>
      <Input value={keywords} onChange={(e) => setKeywords(e.target.value)} placeholder={a.trigKeywordsPh} aria-label={a.trigKeywords} maxLength={400} />
      <Textarea
        value={instruction}
        onChange={(e) => setInstruction(e.target.value)}
        placeholder={a.trigKeywordInstructionPh}
        aria-label={a.trigInstruction}
        maxLength={1000}
        className="min-h-16"
      />
      <LinkFields title={linkTitle} url={linkUrl} setTitle={setLinkTitle} setUrl={setLinkUrl} />
      <div className="flex gap-1.5">
        <Button type="button" size="sm" loading={pending} disabled={!keywords.trim() || !instruction.trim()} onClick={submit}>
          {mode === "new" ? a.trigAdd : a.trigSave}
        </Button>
        {mode === "edit" && (
          <Button type="button" size="sm" variant="ghost" onClick={done}>
            {a.trigCancel}
          </Button>
        )}
      </div>
    </div>
  )
}

function KeywordItem({ trigger: k }: { trigger: TriggerView }) {
  const { t } = useT()
  const a = t.ai
  const [editing, setEditing] = useState(false)
  const [pending, start] = useTransition()
  return (
    <li className={cn("grid gap-2 rounded-md border p-3 text-sm", !k.enabled && "opacity-60")}>
      <div className="flex flex-wrap items-center gap-1.5">
        <KeyRoundIcon className="size-3.5 text-muted-foreground" aria-hidden />
        {k.keywords.map((w) => (
          <span key={w} className="rounded-full bg-muted px-2 py-0.5 text-xs font-medium">
            {w}
          </span>
        ))}
        <label className="ml-auto flex items-center gap-1.5 text-xs text-muted-foreground">
          <Switch
            size="sm"
            checked={k.enabled}
            disabled={pending}
            onCheckedChange={(enabled) => start(async () => void (await editKeywordTrigger(k.id, { enabled })))}
            aria-label={a.trigOn}
          />
          {a.trigOn}
        </label>
      </div>
      {editing ? (
        <TriggerEditor mode="edit" trigger={k} done={() => setEditing(false)} />
      ) : (
        <>
          <p className="whitespace-pre-wrap">{k.instruction}</p>
          {k.linkUrl && (
            <p className="flex items-center gap-1 text-xs text-muted-foreground">
              <LinkIcon className="size-3" aria-hidden /> {k.linkTitle} · <span className="truncate">{k.linkUrl}</span>
            </p>
          )}
          {k.hits7d > 0 && <p className="text-xs text-muted-foreground">{fmt(a.trigHits, { n: k.hits7d })}</p>}
          <div className="flex gap-1">
            <Button type="button" size="sm" variant="ghost" className="h-7 px-2 text-muted-foreground" onClick={() => setEditing(true)}>
              <PencilIcon aria-hidden /> {a.trigEdit}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="h-7 px-2 text-muted-foreground"
              loading={pending}
              onClick={() =>
                start(async () => {
                  await removeKeywordTrigger(k.id)
                  toast.success(a.trigDeleted)
                })
              }
            >
              <Trash2Icon aria-hidden /> {a.trigDelete}
            </Button>
          </div>
        </>
      )}
    </li>
  )
}
