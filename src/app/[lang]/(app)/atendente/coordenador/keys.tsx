"use client"

import { useState, useTransition } from "react"
import { CheckIcon, CopyIcon, KeyRoundIcon, Trash2Icon } from "lucide-react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { useT } from "@/components/i18n"
import { fmt } from "@/lib/i18n/locale"
import { makeKey, removeCoordinatorKey } from "./actions"

export type KeyView = { id: string; name: string; hint: string; scope: "read" | "write"; created: string; lastUsed: string | null }

function CopyButton({ value, label }: { value: string; label: string }) {
  const { t } = useT()
  const [done, setDone] = useState(false)
  return (
    <Button
      type="button"
      size="sm"
      variant="outline"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value)
          setDone(true)
          setTimeout(() => setDone(false), 2000)
        } catch {
          toast.error(t.ai.coordKeyCopyFail)
        }
      }}
    >
      {done ? <CheckIcon aria-hidden /> : <CopyIcon aria-hidden />} {done ? t.ai.coordKeyCopied : label}
    </Button>
  )
}

export function Keys({ keys, apiUrl }: { keys: KeyView[]; apiUrl: string }) {
  const { t } = useT()
  const a = t.ai
  const [name, setName] = useState("")
  const [scope, setScope] = useState<"read" | "write">("read")
  const [fresh, setFresh] = useState<string | null>(null)
  const [pending, start] = useTransition()
  const example = `curl ${apiUrl}/health \\\n  -H "Authorization: Bearer ${fresh ?? "<" + a.coordKeyPlaceholder + ">"}"`

  return (
    <div className="grid gap-4">
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault()
          start(async () => {
            const r = await makeKey(name, scope).catch(() => ({ ok: false as const, error: a.coordKeyFail }))
            if (r.ok) {
              setFresh(r.value)
              setName("")
            } else toast.error(r.error)
          })
        }}
      >
        <label className="grid min-w-48 flex-1 gap-1 text-sm">
          <span className="font-medium">{a.coordKeyName}</span>
          <Input value={name} maxLength={60} placeholder={a.coordKeyNameHint} onChange={(e) => setName(e.target.value)} />
        </label>
        <label className="grid gap-1 text-sm">
          <span className="font-medium">{a.coordKeyAccess}</span>
          <select className="h-9 rounded-md border bg-background px-2 text-sm" value={scope} onChange={(e) => setScope(e.target.value as "read" | "write")}>
            <option value="read">{a.coordKeyRead}</option>
            <option value="write">{a.coordKeyWrite}</option>
          </select>
        </label>
        <Button type="submit" loading={pending}>
          <KeyRoundIcon aria-hidden /> {a.coordKeyGenerate}
        </Button>
      </form>

      {fresh && (
        <div className="grid gap-2 rounded-md border border-amber-500/50 bg-amber-500/10 p-3 text-sm" role="status">
          <p className="font-medium">{a.coordKeyOnce}</p>
          <code className="break-all rounded bg-background p-2 text-xs">{fresh}</code>
          <div className="flex gap-1.5">
            <CopyButton value={fresh} label={a.coordKeyCopy} />
            <Button type="button" size="sm" variant="ghost" onClick={() => setFresh(null)}>
              {a.coordKeyDone}
            </Button>
          </div>
        </div>
      )}

      {keys.length === 0 ? (
        <p className="rounded-md bg-muted/50 p-3 text-sm text-muted-foreground">{a.coordKeyEmpty}</p>
      ) : (
        <ul className="grid gap-2">
          {keys.map((k) => (
            <li key={k.id} className="flex flex-wrap items-center gap-2 rounded-md border p-3 text-sm">
              <div className="grid min-w-0 flex-1 gap-0.5">
                <span className="font-medium">
                  {k.name} <span className="font-normal text-muted-foreground">· …{k.hint}</span>
                </span>
                <span className="text-xs text-muted-foreground">
                  {k.scope === "write" ? a.coordKeyWrite : a.coordKeyRead} · {fmt(a.coordKeyCreated, { when: k.created })} ·{" "}
                  {k.lastUsed ? fmt(a.coordKeyLastUsed, { when: k.lastUsed }) : a.coordKeyNeverUsed}
                </span>
              </div>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={pending}
                onClick={() => {
                  if (!window.confirm(fmt(a.coordKeyRevokeConfirm, { name: k.name }))) return
                  start(async () => {
                    const r = await removeCoordinatorKey(k.id)
                    if (r.ok) toast.success(a.coordKeyRevoked)
                    else toast.error(r.error)
                  })
                }}
              >
                <Trash2Icon aria-hidden /> {a.coordKeyRevoke}
              </Button>
            </li>
          ))}
        </ul>
      )}

      <div className="grid gap-2 border-t pt-3 text-sm">
        <p className="font-medium">{a.coordKeyAddress}</p>
        <div className="flex flex-wrap items-center gap-2">
          <code className="break-all rounded bg-muted px-2 py-1 text-xs">{apiUrl}</code>
          <CopyButton value={apiUrl} label={a.coordKeyCopyAddress} />
        </div>
        <p className="text-muted-foreground">{a.coordKeyExample}</p>
        <pre className="overflow-x-auto rounded bg-muted p-2 text-xs">{example}</pre>
        <div>
          <CopyButton value={example} label={a.coordKeyCopyExample} />
        </div>
      </div>
    </div>
  )
}
