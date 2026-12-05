"use client"

import { useState, useTransition } from "react"
import { BotIcon, CheckIcon, PencilIcon, PlusIcon, Trash2Icon, XIcon } from "lucide-react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { useT } from "@/components/i18n"
import { fmt } from "@/lib/i18n/locale"
import { chipClass, TAG_COLORS, TAG_DOT, isTagColor } from "@/lib/tag-colors"
import { cn } from "@/lib/utils"
import Link from "next/link"
import type { SegmentFilter } from "@/server/contact-segments"
import { addField, addTag, removeField, removeSegment, saveSegment, removeTag, renameField, renameTag, saveContactField, setTagColor, tagContact, untagContact, type Result } from "./actions"

function useRun() {
  const { t } = useT()
  const [pending, start] = useTransition()
  const run = (fn: () => Promise<Result | void>, done?: string) =>
    start(async () => {
      const r = await fn().catch(() => ({ ok: false as const, error: t.contacts.errSave }))
      if (r && !r.ok) toast.error(r.error)
      else if (done) toast.success(done)
    })
  return [pending, run] as const
}

// ─── one contact (inbox side panel) ──────────────────────────────────────

export type CardField = { key: string; label: string; value: string | null; byAi: boolean; type?: string; options?: string[] | null }

export function ContactCard({
  contactId,
  fields,
  tags,
  summary,
  whatsappSent,
}: {
  contactId: string
  fields: CardField[]
  tags: { name: string; byAi: boolean; color?: string | null }[]
  summary: string | null
  whatsappSent: string | null
}) {
  const { t } = useT()
  const c = t.contacts
  return (
    <div className="grid gap-4">
      {summary && (
        <div className="grid gap-1 rounded-md bg-subtle p-3 text-xs">
          <p className="flex items-center gap-1 font-semibold text-foreground">
            <BotIcon className="size-3.5" aria-hidden /> {c.summary}
          </p>
          <p className="text-muted-foreground">{summary}</p>
        </div>
      )}
      {whatsappSent && <p className="text-xs text-success">{fmt(c.whatsappSent, { when: whatsappSent })}</p>}
      <div className="grid gap-2">
        <p className="text-xs font-semibold">{c.fieldsTitle}</p>
        {fields.map((f) => (
          <FieldInput key={f.key} contactId={contactId} field={f} />
        ))}
      </div>
      <TagEditor contactId={contactId} tags={tags} />
      <p className="text-[0.6875rem] text-muted-foreground">{c.aiHint}</p>
    </div>
  )
}

function FieldInput({ contactId, field }: { contactId: string; field: CardField }) {
  const { t } = useT()
  const [value, setValue] = useState(field.value ?? "")
  const [pending, run] = useRun()
  const dirty = value.trim() !== (field.value ?? "")
  const save = () => dirty && run(() => saveContactField(contactId, field.key, value), t.contacts.saved)
  return (
    <label className="grid gap-0.5 text-xs text-muted-foreground">
      <span className="flex items-center gap-1">
        {field.label}
        {field.byAi && field.value && (
          <span title={t.contacts.byAi} className="inline-flex items-center gap-0.5 text-primary">
            <BotIcon className="size-3" aria-hidden />
            <span className="sr-only">{t.contacts.byAi}</span>
          </span>
        )}
      </span>
      <span className="flex gap-1">
        {field.type === "choice" && field.options?.length ? (
          <select
            value={value}
            onChange={(e) => {
              setValue(e.target.value)
              run(() => saveContactField(contactId, field.key, e.target.value), t.contacts.saved)
            }}
            disabled={pending}
            className="h-8 w-full rounded-md border border-input bg-background px-2 text-sm text-foreground"
          >
            <option value="" />
            {field.options.map((o) => (
              <option key={o} value={o}>
                {o}
              </option>
            ))}
          </select>
        ) : (
          <Input
            value={value}
            onChange={(e) => setValue(e.target.value)}
            onBlur={save}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault()
                save()
              }
            }}
            disabled={pending}
            maxLength={200}
            type={field.type === "phone" ? "tel" : "text"}
            className="h-8 text-sm text-foreground"
          />
        )}
        {dirty && (
          <Button type="button" size="icon-sm" variant="ghost" onClick={save} aria-label={t.contacts.save} loading={pending}>
            <CheckIcon aria-hidden />
          </Button>
        )}
      </span>
    </label>
  )
}

function TagEditor({ contactId, tags }: { contactId: string; tags: { name: string; byAi: boolean; color?: string | null }[] }) {
  const { t } = useT()
  const c = t.contacts
  const [draft, setDraft] = useState("")
  const [pending, run] = useRun()
  const add = () => {
    const name = draft.trim()
    if (!name) return
    setDraft("")
    run(() => tagContact(contactId, name))
  }
  return (
    <div className="grid gap-2">
      <p className="text-xs font-semibold">{c.tagsTitle}</p>
      <div className="flex flex-wrap gap-1">
        {tags.length === 0 && <span className="text-xs text-muted-foreground">{c.noTags}</span>}
        {tags.map((tg) => (
          <span key={tg.name} className={cn("inline-flex items-center gap-1 rounded-full py-0.5 pr-1 pl-2 text-xs", chipClass(tg.color))}>
            {tg.byAi && <BotIcon className="size-3 text-primary" aria-label={c.byAi} />}
            {tg.name}
            <button
              type="button"
              className="rounded-full p-0.5 hover:bg-accent"
              aria-label={fmt(c.removeTag, { tag: tg.name })}
              disabled={pending}
              onClick={() => run(() => untagContact(contactId, tg.name))}
            >
              <XIcon className="size-3" aria-hidden />
            </button>
          </span>
        ))}
      </div>
      <form
        className="flex gap-1"
        onSubmit={(e) => {
          e.preventDefault()
          add()
        }}
      >
        <Input value={draft} onChange={(e) => setDraft(e.target.value)} placeholder={c.addTagPlaceholder} maxLength={40} className="h-8 text-sm" aria-label={c.addTag} />
        <Button type="submit" size="icon-sm" variant="outline" aria-label={c.addTag} loading={pending} disabled={!draft.trim()}>
          <PlusIcon aria-hidden />
        </Button>
      </form>
    </div>
  )
}

// ─── managers (tags and fields page) ─────────────────────────────────────

export function TagsManager({ tags }: { tags: { name: string; contacts: number; byAi: number; color: string | null }[] }) {
  const { t } = useT()
  const c = t.contacts
  const [draft, setDraft] = useState("")
  const [pending, run] = useRun()
  return (
    <div className="grid gap-3 rounded-md bg-card p-4 shadow-card sm:p-5">
      <p className="text-sm text-muted-foreground">{c.tagsManagerText}</p>
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault()
          if (!draft.trim()) return
          run(() => addTag(draft), c.saved)
          setDraft("")
        }}
      >
        <Input value={draft} onChange={(e) => setDraft(e.target.value)} placeholder={c.newTagPlaceholder} maxLength={40} className="min-w-0 flex-1 sm:max-w-xs" aria-label={c.newTag} />
        <Button type="submit" variant="outline" loading={pending} disabled={!draft.trim()}>
          <PlusIcon aria-hidden /> {c.newTag}
        </Button>
      </form>
      {tags.length === 0 ? (
        <p className="text-sm text-muted-foreground">{c.noTagsYet}</p>
      ) : (
        <ul className="grid divide-y divide-border">
          {tags.map((tg) => (
            <EditableRow
              key={tg.name}
              value={tg.name}
              detail={fmt(c.tagCount, { n: tg.contacts, ai: tg.byAi })}
              href={`/contacts?tag=${encodeURIComponent(tg.name)}`}
              onRename={(to) => renameTag(tg.name, to)}
              onDelete={() => removeTag(tg.name)}
              confirmText={fmt(c.confirmDeleteTag, { tag: tg.name })}
              chip={chipClass(tg.color)}
              extra={<ColorPicker name={tg.name} color={tg.color} />}
            />
          ))}
        </ul>
      )}
    </div>
  )
}

export function FieldsManager({ fields }: { fields: { key: string; label: string; filled: number; type: string; options: string[] | null }[] }) {
  const { t } = useT()
  const c = t.contacts
  const [draft, setDraft] = useState("")
  const [type, setType] = useState<string>("text")
  const [options, setOptions] = useState("")
  const [pending, run] = useRun()
  const typeLabel = (k: string) => (c as Record<string, string>)[`fieldType_${k}`] ?? k
  return (
    <div className="grid gap-3 rounded-md bg-card p-4 shadow-card sm:p-5">
      <p className="text-sm text-muted-foreground">{c.fieldsManagerText}</p>
      <form
        className="grid gap-2"
        onSubmit={(e) => {
          e.preventDefault()
          if (!draft.trim()) return
          run(() => addField(draft, type as never, options), c.saved)
          setDraft("")
          setOptions("")
        }}
      >
        <div className="flex flex-wrap gap-2">
          <Input value={draft} onChange={(e) => setDraft(e.target.value)} placeholder={c.newFieldPlaceholder} maxLength={60} className="min-w-0 flex-1 sm:max-w-xs" aria-label={c.newField} />
          <select value={type} onChange={(e) => setType(e.target.value)} aria-label={c.fieldType} className="h-9 rounded-md border border-input bg-background px-2 text-sm">
            {FIELD_TYPE_KEYS.map((k) => (
              <option key={k} value={k}>
                {typeLabel(k)}
              </option>
            ))}
          </select>
          <Button type="submit" variant="outline" loading={pending} disabled={!draft.trim() || (type === "choice" && !options.trim())}>
            <PlusIcon aria-hidden /> {c.newField}
          </Button>
        </div>
        {type === "choice" && <Input value={options} onChange={(e) => setOptions(e.target.value)} placeholder={c.optionsPlaceholder} maxLength={300} aria-label={c.options} className="sm:max-w-md" />}
      </form>
      <ul className="grid divide-y divide-border">
        {fields.map((f) => (
          <EditableRow
            key={f.key}
            value={f.label}
            detail={`${typeLabel(f.type)}${f.type === "choice" && f.options ? ` (${f.options.join(", ")})` : ""} · ${fmt(c.fieldCount, { n: f.filled, key: f.key })}`}
            onRename={(to) => renameField(f.key, to)}
            onDelete={() => removeField(f.key)}
            confirmText={fmt(c.confirmDeleteField, { field: f.label })}
          />
        ))}
      </ul>
    </div>
  )
}

function EditableRow({
  value,
  detail,
  href,
  onRename,
  onDelete,
  confirmText,
  chip,
  extra,
}: {
  value: string
  detail: string
  chip?: string
  extra?: React.ReactNode
  href?: string
  onRename: (to: string) => Promise<Result>
  onDelete: () => Promise<void>
  confirmText: string
}) {
  const { t } = useT()
  const c = t.contacts
  const [editing, setEditing] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [draft, setDraft] = useState(value)
  const [pending, run] = useRun()
  return (
    <li className="flex flex-wrap items-center gap-2 py-2 text-sm">
      {editing ? (
        <form
          className="flex min-w-0 flex-1 gap-1"
          onSubmit={(e) => {
            e.preventDefault()
            setEditing(false)
            if (draft.trim() && draft.trim() !== value) run(() => onRename(draft), c.saved)
          }}
        >
          <Input value={draft} onChange={(e) => setDraft(e.target.value)} autoFocus maxLength={60} className="h-8 min-w-0 flex-1 sm:max-w-xs" aria-label={c.rename} />
          <Button type="submit" size="icon-sm" variant="ghost" aria-label={c.save}>
            <CheckIcon aria-hidden />
          </Button>
        </form>
      ) : (
        <span className="grid min-w-0 flex-1 gap-0.5">
          {href ? (
            <a href={href} className={cn("w-fit max-w-full truncate font-medium hover:underline", chip && `rounded-full px-2.5 py-0.5 ${chip}`)}>
              {value}
            </a>
          ) : (
            <span className="truncate font-medium">{value}</span>
          )}
          <span className="text-xs text-muted-foreground">{detail}</span>
        </span>
      )}
      {extra && !editing && !confirming && extra}
      {confirming ? (
        <span className="flex items-center gap-1 text-xs">
          {confirmText}
          <Button size="sm" variant="destructive" loading={pending} onClick={() => run(onDelete, c.deleted)}>
            {c.delete}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setConfirming(false)}>
            {c.cancel}
          </Button>
        </span>
      ) : (
        !editing && (
          <span className="flex gap-1">
            <Button size="icon-sm" variant="ghost" aria-label={c.rename} onClick={() => setEditing(true)}>
              <PencilIcon aria-hidden />
            </Button>
            <Button size="icon-sm" variant="ghost" aria-label={c.delete} onClick={() => setConfirming(true)}>
              <Trash2Icon aria-hidden />
            </Button>
          </span>
        )
      )}
    </li>
  )
}

const FIELD_TYPE_KEYS = ["text", "number", "date", "boolean", "email", "url", "phone", "choice"] as const

function ColorPicker({ name, color }: { name: string; color: string | null }) {
  const { t } = useT()
  const [pending, run] = useRun()
  const current = isTagColor(color) ? color : null
  return (
    <span className="flex items-center gap-1" role="radiogroup" aria-label={t.contacts.tagColor}>
      {TAG_COLORS.map((k) => (
        <button
          key={k}
          type="button"
          role="radio"
          aria-checked={current === k}
          aria-label={(t.contacts as Record<string, string>)[`color_${k}`] ?? k}
          disabled={pending}
          onClick={() => run(() => setTagColor(name, current === k ? null : k))}
          className={cn("size-4 rounded-full ring-offset-2 ring-offset-card transition", TAG_DOT[k], current === k ? "ring-2 ring-foreground" : "opacity-60 hover:opacity-100")}
        />
      ))}
    </span>
  )
}

// ─── saved segments of the contacts list ─────────────────────────────────

export function SegmentBar({ segments, filter, canSave }: { segments: { id: string; name: string; href: string; active: boolean }[]; filter: SegmentFilter; canSave: boolean }) {
  const { t } = useT()
  const c = t.contacts
  const [name, setName] = useState("")
  const [pending, run] = useRun()
  if (!segments.length && !canSave) return null
  return (
    <div className="flex flex-wrap items-center gap-2" role="group" aria-label={c.seg_title}>
      <span className="text-xs font-medium text-muted-foreground">{c.seg_title}</span>
      {segments.map((sg) => (
        <span key={sg.id} className={cn("inline-flex items-center gap-1 rounded-full py-0.5 pr-1 pl-2.5 text-xs", sg.active ? "bg-foreground text-background" : "bg-card shadow-card")}>
          <Link href={sg.href} aria-current={sg.active ? "true" : undefined} className="hover:underline">
            {sg.name}
          </Link>
          <button type="button" className="rounded-full p-0.5 opacity-70 hover:opacity-100" aria-label={fmt(c.seg_remove, { name: sg.name })} disabled={pending} onClick={() => run(() => removeSegment(sg.id), c.deleted)}>
            <XIcon className="size-3" aria-hidden />
          </button>
        </span>
      ))}
      {canSave && (
        <form
          className="flex items-center gap-1"
          onSubmit={(e) => {
            e.preventDefault()
            if (!name.trim()) return
            run(() => saveSegment(name, filter), c.saved)
            setName("")
          }}
        >
          <Input value={name} onChange={(e) => setName(e.target.value)} placeholder={c.seg_namePlaceholder} maxLength={40} className="h-7 w-44 text-xs" aria-label={c.seg_namePlaceholder} />
          <Button type="submit" size="sm" variant="outline" loading={pending} disabled={!name.trim()}>
            {c.seg_save}
          </Button>
        </form>
      )}
    </div>
  )
}
