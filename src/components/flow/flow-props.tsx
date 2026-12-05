"use client"

// The side panel of the visual editor: the properties of the selected step.

import { PlusIcon, Trash2Icon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { useT } from "@/components/i18n"
import { LIMITS } from "@/lib/message"
import { LEAD_FIELDS } from "@/lib/wizard"
import { addButton, removeButton, setCondition, updateNode } from "@/lib/flow/edit"
import { ORIGIN_CHANNELS, type Condition, type Graph, type GraphNode } from "@/server/engine/graph"
import type { GraphIssue } from "@/server/engine/validate"

const select = "h-10 w-full rounded-md border border-border bg-card px-3 text-sm"

export function issueText(t: ReturnType<typeof useT>["t"]["flow"], i: GraphIssue): string {
  switch (i.code) {
    case "empty":
      return t.issueEmpty
    case "no_start":
      return t.issueNoStart
    case "duplicate_id":
      return t.issueDuplicate
    case "missing_target":
      return i.detail === "" ? t.issueNoExit : t.issueMissingTarget
    case "loop_without_wait":
      return t.issueLoop
    case "bad_condition":
      return t.issueCondition
    case "empty_text":
      return t.issueText
    case "bad_button":
      return t.issueButton
    case "unreachable":
      return t.issueUnreachable
  }
}

export function FlowProps({
  graph,
  node,
  issues,
  onChange,
  onDelete,
}: {
  graph: Graph
  node: GraphNode
  issues: GraphIssue[]
  onChange: (g: Graph) => void
  onDelete: () => void
}) {
  const t = useT().t.flow
  const set = (patch: Partial<GraphNode>) => onChange(updateNode(graph, node.id, patch))
  const isStart = node.id === graph.start
  return (
    <div className="grid gap-4">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-base">
          {node.type === "condition" ? t.condition : node.type === "check_follow" ? t.addFollow : node.type === "collect" ? t.addCollect : t.addMessage}
        </h2>
        {!isStart && (
          <Button variant="ghost" size="sm" onClick={onDelete}>
            <Trash2Icon aria-hidden /> {t.delete}
          </Button>
        )}
      </div>
      {issues.length > 0 && (
        <ul className="grid gap-1 rounded-md bg-amber-50 p-3 text-xs text-amber-900">
          {[...new Set(issues.map((i) => issueText(t, i)))].map((m) => (
            <li key={m}>{m}</li>
          ))}
        </ul>
      )}

      {node.type === "send_message" && (
        <>
          {node.private_reply && <p className="text-xs text-muted-foreground">{t.firstMessage}</p>}
          <div className="grid gap-1.5">
            <Label htmlFor="p-text">{t.text}</Label>
            <Textarea id="p-text" rows={5} maxLength={LIMITS.text} value={node.text} onChange={(e) => set({ text: e.target.value })} />
            <span className="text-right text-xs text-muted-foreground">
              {node.text.length}/{LIMITS.text}
            </span>
          </div>
          <div className="grid gap-2">
            <Label>{t.buttons}</Label>
            {(node.buttons ?? []).map((b) => (
              <div key={b.id} className="grid gap-1.5 rounded-md bg-muted p-2">
                <div className="flex items-center gap-2">
                  <Input
                    aria-label={t.buttonTitle}
                    placeholder={b.type === "profile" ? t.buttonProfile : t.buttonTitle}
                    maxLength={LIMITS.buttonTitle}
                    value={b.title}
                    onChange={(e) =>
                      onChange(
                        updateNode(graph, node.id, {
                          buttons: node.buttons?.map((x) => (x.id === b.id ? { ...x, title: e.target.value } : x)),
                        } as Partial<GraphNode>),
                      )
                    }
                  />
                  <Button variant="ghost" size="icon-sm" aria-label={t.removeButton} onClick={() => onChange(removeButton(graph, node.id, b.id))}>
                    <Trash2Icon aria-hidden />
                  </Button>
                </div>
                <span className="px-1 text-xs text-muted-foreground">
                  {b.type === "postback" ? t.buttonReply : b.type === "url" ? t.buttonLink : t.buttonProfile}
                </span>
                {b.type === "url" && (
                  <Input
                    aria-label={t.buttonUrl}
                    placeholder={t.buttonUrl}
                    value={b.url}
                    onChange={(e) =>
                      onChange(
                        updateNode(graph, node.id, {
                          buttons: node.buttons?.map((x) => (x.id === b.id && x.type === "url" ? { ...x, url: e.target.value } : x)),
                        } as Partial<GraphNode>),
                      )
                    }
                  />
                )}
              </div>
            ))}
            {(node.buttons?.length ?? 0) < LIMITS.buttons && (
              <div className="flex flex-wrap gap-1.5">
                {(["postback", "url", "profile"] as const).map((k) => (
                  <Button key={k} variant="outline" size="sm" onClick={() => onChange(addButton(graph, node.id, k))}>
                    <PlusIcon aria-hidden /> {k === "postback" ? t.addReplyButton : k === "url" ? t.addLinkButton : t.addProfileButton}
                  </Button>
                ))}
              </div>
            )}
          </div>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" className="size-4" checked={!!node.handoff} onChange={(e) => set({ handoff: e.target.checked || undefined })} /> {t.handoff}
          </label>
        </>
      )}

      {node.type === "check_follow" && <p className="text-sm text-muted-foreground">{t.followNote}</p>}

      {node.type === "condition" && <ConditionForm c={node.condition} onChange={(c) => onChange(setCondition(graph, node.id, c))} />}

      {node.type === "collect" && (
        <>
          <div className="grid gap-1.5">
            <Label htmlFor="p-text">{t.text}</Label>
            <Textarea id="p-text" rows={4} maxLength={LIMITS.text} value={node.text} onChange={(e) => set({ text: e.target.value })} />
          </div>
          <div className="grid gap-1.5">
            <Label>{t.collectFields}</Label>
            <div className="flex flex-wrap gap-3 text-sm">
              {LEAD_FIELDS.map((f) => (
                <label key={f} className="flex items-center gap-1.5">
                  <input
                    type="checkbox"
                    className="size-4"
                    checked={node.fields.includes(f)}
                    onChange={(e) =>
                      set({
                        fields: e.target.checked ? [...node.fields, f] : node.fields.filter((x) => x !== f),
                      })
                    }
                  />
                  {f === "name" ? t.nameField : f === "phone" ? t.phoneField : t.emailField}
                </label>
              ))}
            </div>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="p-retry">{t.collectRetry}</Label>
            <Textarea id="p-retry" rows={2} maxLength={LIMITS.text} value={node.retry_text} onChange={(e) => set({ retry_text: e.target.value })} />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="p-max">{t.collectMax}</Label>
            <Input
              id="p-max"
              type="number"
              min={1}
              max={5}
              value={node.max_asks}
              onChange={(e) =>
                set({
                  max_asks: Math.min(5, Math.max(1, Number(e.target.value) || 1)),
                })
              }
            />
          </div>
        </>
      )}
    </div>
  )
}

function ConditionForm({ c, onChange }: { c: Condition; onChange: (c: Condition) => void }) {
  const t = useT().t.flow
  const channel = (k: string) =>
    ({
      instagram_comment: t.channelInstagramComment,
      instagram_dm: t.channelInstagramDm,
      instagram_story: t.channelInstagramStory,
      facebook_comment: t.channelFacebookComment,
      facebook_dm: t.channelFacebookDm,
      whatsapp: t.channelWhatsapp,
      threads: t.channelThreads,
      manual: t.channelManual,
    })[k] ?? k
  const days = [t.day0, t.day1, t.day2, t.day3, t.day4, t.day5, t.day6]
  return (
    <div className="grid gap-3">
      <div className="grid gap-1.5">
        <Label htmlFor="c-kind">{t.condKind}</Label>
        <select
          id="c-kind"
          className={select}
          value={c.kind}
          onChange={(e) => {
            const k = e.target.value as Condition["kind"]
            onChange(
              k === "has_tag"
                ? { kind: k, tag: "" }
                : k === "origin"
                  ? { kind: k, channels: [] }
                  : k === "office_hours"
                    ? {
                        kind: k,
                        days: [1, 2, 3, 4, 5],
                        start: "09:00",
                        end: "18:00",
                      }
                    : { kind: "has_field", field: "phone" },
            )
          }}
        >
          <option value="has_field">{t.condHasField}</option>
          <option value="has_tag">{t.condHasTag}</option>
          <option value="origin">{t.condOrigin}</option>
          <option value="office_hours">{t.condHours}</option>
        </select>
      </div>
      {c.kind === "has_field" && (
        <div className="grid gap-1.5">
          <Label htmlFor="c-field">{t.condField}</Label>
          <select
            id="c-field"
            className={select}
            value={c.field}
            onChange={(e) =>
              onChange({
                kind: "has_field",
                field: e.target.value as "name" | "phone" | "email",
              })
            }
          >
            <option value="name">{t.nameField}</option>
            <option value="phone">{t.phoneField}</option>
            <option value="email">{t.emailField}</option>
          </select>
        </div>
      )}
      {c.kind === "has_tag" && (
        <div className="grid gap-1.5">
          <Label htmlFor="c-tag">{t.condTag}</Label>
          <Input id="c-tag" maxLength={60} value={c.tag} onChange={(e) => onChange({ kind: "has_tag", tag: e.target.value })} />
        </div>
      )}
      {c.kind === "origin" && (
        <div className="grid gap-1.5">
          <Label>{t.condChannels}</Label>
          {ORIGIN_CHANNELS.map((ch) => (
            <label key={ch} className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                className="size-4"
                checked={c.channels.includes(ch)}
                onChange={(e) =>
                  onChange({
                    kind: "origin",
                    channels: e.target.checked ? [...c.channels, ch] : c.channels.filter((x) => x !== ch),
                  })
                }
              />
              {channel(ch)}
            </label>
          ))}
        </div>
      )}
      {c.kind === "office_hours" && (
        <>
          <div className="grid gap-1.5">
            <Label>{t.condDays}</Label>
            <div className="flex flex-wrap gap-1.5">
              {days.map((d, i) => {
                const on = c.days.includes(i)
                return (
                  <Button
                    key={i}
                    size="sm"
                    variant={on ? "default" : "outline"}
                    aria-pressed={on}
                    onClick={() =>
                      onChange({
                        ...c,
                        days: on ? c.days.filter((x) => x !== i) : [...c.days, i].sort(),
                      })
                    }
                  >
                    {d}
                  </Button>
                )
              })}
            </div>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div className="grid gap-1.5">
              <Label htmlFor="c-start">{t.condStart}</Label>
              <Input id="c-start" type="time" value={c.start} onChange={(e) => onChange({ ...c, start: e.target.value })} />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="c-end">{t.condEnd}</Label>
              <Input id="c-end" type="time" value={c.end} onChange={(e) => onChange({ ...c, end: e.target.value })} />
            </div>
          </div>
          <p className="text-xs text-muted-foreground">{t.condHoursNote}</p>
        </>
      )}
    </div>
  )
}
