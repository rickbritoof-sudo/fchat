"use client"

import { useState, useTransition } from "react"
import { HistoryIcon, PencilIcon, PlusIcon, Trash2Icon, WandSparklesIcon } from "lucide-react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Switch } from "@/components/ui/switch"
import { Textarea } from "@/components/ui/textarea"
import { useT } from "@/components/i18n"
import { fmt } from "@/lib/i18n/locale"
import { cn } from "@/lib/utils"
import { addSkill, editSkill, removeSkill, restoreSkill, type SkillActionResult } from "./actions"
import { useAgent } from "./agent-context"

export type SkillView = {
  id: string
  name: string
  description: string
  body: string
  enabled: boolean
  version: number
  history: { version: number; description: string; body: string; at: string }[]
}

export function Skills({ skills }: { skills: SkillView[] }) {
  const { t } = useT()
  const a = t.ai
  return (
    <div className="grid gap-3 rounded-md bg-card p-4 shadow-card sm:p-5">
      <p className="text-sm text-muted-foreground">{a.skillsText}</p>
      <NewSkill />
      {skills.length === 0 ? (
        <p className="rounded-md bg-muted/50 p-3 text-sm text-muted-foreground">{a.skillsEmpty}</p>
      ) : (
        <ul className="grid gap-2">
          {skills.map((s) => (
            <SkillItem key={s.id} skill={s} />
          ))}
        </ul>
      )}
    </div>
  )
}

function useRun() {
  const [pending, start] = useTransition()
  const run = (fn: () => Promise<SkillActionResult>, okText?: string, after?: () => void) =>
    start(async () => {
      const r = await fn()
      if (!r.ok) return void toast.error(r.error)
      if (okText) toast.success(okText)
      after?.()
    })
  return { pending, run }
}

function NewSkill() {
  const agentId = useAgent()
  const { t } = useT()
  const a = t.ai
  const [open, setOpen] = useState(false)
  const [name, setName] = useState("")
  const [description, setDescription] = useState("")
  const [body, setBody] = useState("")
  const { pending, run } = useRun()
  if (!open) {
    return (
      <div>
        <Button type="button" size="sm" variant="outline" onClick={() => setOpen(true)}>
          <PlusIcon aria-hidden /> {a.skillNew}
        </Button>
      </div>
    )
  }
  return (
    <div className="grid gap-2 rounded-md border p-3">
      <label className="grid gap-1 text-sm">
        <span className="font-medium">{a.skillName}</span>
        <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={64} placeholder="responder-comentario" />
        <span className="text-xs text-muted-foreground">{a.skillNameHelp}</span>
      </label>
      <label className="grid gap-1 text-sm">
        <span className="font-medium">{a.skillDescription}</span>
        <Textarea value={description} onChange={(e) => setDescription(e.target.value)} maxLength={1024} className="min-h-16" />
        <span className="text-xs text-muted-foreground">{a.skillDescriptionHelp}</span>
      </label>
      <label className="grid gap-1 text-sm">
        <span className="font-medium">{a.skillBody}</span>
        <Textarea value={body} onChange={(e) => setBody(e.target.value)} maxLength={18000} className="min-h-40 font-mono text-xs" />
      </label>
      <div className="flex gap-1.5">
        <Button
          type="button"
          size="sm"
          loading={pending}
          disabled={!name.trim() || !description.trim() || !body.trim()}
          onClick={() =>
            run(
              () => addSkill(agentId, { name: name.trim(), description, body }),
              a.skillCreated,
              () => {
                setName("")
                setDescription("")
                setBody("")
                setOpen(false)
              },
            )
          }
        >
          {a.skillAdd}
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={() => setOpen(false)}>
          {a.skillCancel}
        </Button>
      </div>
    </div>
  )
}

function SkillItem({ skill: s }: { skill: SkillView }) {
  const agentId = useAgent()
  const { t } = useT()
  const a = t.ai
  const [editing, setEditing] = useState(false)
  const [showHistory, setShowHistory] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [description, setDescription] = useState(s.description)
  const [body, setBody] = useState(s.body)
  const { pending, run } = useRun()
  return (
    <li className={cn("grid gap-2 rounded-md border p-3 text-sm", !s.enabled && "opacity-60")}>
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <WandSparklesIcon className="size-3.5" aria-hidden />
        <span className="font-mono text-sm font-medium text-foreground">{s.name}</span>
        <span>· {fmt(a.skillVersion, { n: s.version })}</span>
        <label className="ml-auto flex items-center gap-1.5">
          <Switch size="sm" checked={s.enabled} disabled={pending} onCheckedChange={(enabled) => run(() => editSkill(agentId, s.id, { enabled }))} aria-label={a.skillOn} />
          {a.skillOn}
        </label>
      </div>
      {editing ? (
        <>
          <label className="grid gap-1">
            <span className="text-xs font-medium">{a.skillDescription}</span>
            <Textarea value={description} onChange={(e) => setDescription(e.target.value)} maxLength={1024} className="min-h-16" />
          </label>
          <label className="grid gap-1">
            <span className="text-xs font-medium">{a.skillBody}</span>
            <Textarea value={body} onChange={(e) => setBody(e.target.value)} maxLength={18000} className="min-h-48 font-mono text-xs" />
          </label>
          <div className="flex gap-1.5">
            <Button type="button" size="sm" loading={pending} onClick={() => run(() => editSkill(agentId, s.id, { description, body }), a.skillSaved, () => setEditing(false))}>
              {a.skillSave}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => {
                setDescription(s.description)
                setBody(s.body)
                setEditing(false)
              }}
            >
              {a.skillCancel}
            </Button>
          </div>
        </>
      ) : (
        <p className="whitespace-pre-wrap text-muted-foreground">{s.description}</p>
      )}
      {showHistory && (
        <div className="grid gap-1.5 rounded-md bg-muted/50 p-3">
          <span className="text-xs font-medium">{a.skillHistory}</span>
          {s.history.length === 0 ? (
            <p className="text-xs text-muted-foreground">{a.skillHistoryEmpty}</p>
          ) : (
            <ul className="grid gap-1">
              {s.history.map((v) => (
                <li key={v.version} className="flex items-center gap-2 text-xs">
                  <span className="font-medium">{fmt(a.skillVersion, { n: v.version })}</span>
                  <span className="text-muted-foreground">{new Date(v.at).toLocaleString()}</span>
                  {v.version !== s.version && (
                    <Button type="button" size="sm" variant="ghost" className="ml-auto h-6 px-2" loading={pending} onClick={() => run(() => restoreSkill(agentId, s.id, v.version), a.skillRestored)}>
                      {a.skillRestore}
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      {!editing && (
        <div className="flex flex-wrap gap-1">
          <Button type="button" size="sm" variant="ghost" className="h-7 px-2 text-muted-foreground" onClick={() => setEditing(true)}>
            <PencilIcon aria-hidden /> {a.skillEdit}
          </Button>
          <Button type="button" size="sm" variant="ghost" className="h-7 px-2 text-muted-foreground" aria-pressed={showHistory} onClick={() => setShowHistory((v) => !v)}>
            <HistoryIcon aria-hidden /> {a.skillHistory}
          </Button>
          {confirmDelete ? (
            <>
              <Button type="button" size="sm" variant="destructive" className="h-7 px-2" loading={pending} onClick={() => run(() => removeSkill(agentId, s.id), a.skillDeleted)}>
                <Trash2Icon aria-hidden /> {a.skillDeleteConfirm}
              </Button>
              <Button type="button" size="sm" variant="ghost" className="h-7 px-2" onClick={() => setConfirmDelete(false)}>
                {a.skillCancel}
              </Button>
            </>
          ) : (
            <Button type="button" size="sm" variant="ghost" className="h-7 px-2 text-muted-foreground" onClick={() => setConfirmDelete(true)}>
              <Trash2Icon aria-hidden /> {a.skillDelete}
            </Button>
          )}
        </div>
      )}
    </li>
  )
}
