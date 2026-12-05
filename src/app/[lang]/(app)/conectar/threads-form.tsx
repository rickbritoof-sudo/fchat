"use client"

import { useActionState } from "react"
import { CheckIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { keepValues } from "@/lib/keep-values"
import { useT } from "@/components/i18n"
import { saveThreadsAppAction, type ThreadsAppState } from "./actions"

/** Threads app ID and secret. The saved secret is never sent back to the page. */
export function ThreadsAppForm({ savedId }: { savedId?: string }) {
  const [state, action, pending] = useActionState<ThreadsAppState, FormData>(saveThreadsAppAction, {})
  const all = useT().t
  const t = all.threads
  const c = all.conectar
  const err = (k: ThreadsAppState["field"]) => (state.field === k ? state.error : undefined)
  return (
    <form onSubmit={keepValues(action)} className="grid gap-3" noValidate>
      <div className="grid gap-3 md:grid-cols-2">
        <label className="grid gap-1.5 text-sm font-medium">
          {t.appId}
          <Input name="appId" inputMode="numeric" autoComplete="off" defaultValue={savedId} aria-invalid={!!err("appId") || undefined} />
          {err("appId") && <span role="alert" className="text-xs font-normal text-destructive">{err("appId")}</span>}
        </label>
        <label className="grid gap-1.5 text-sm font-medium">
          {t.appSecret}
          <Input
            name="appSecret"
            type="password"
            autoComplete="off"
            placeholder={savedId ? c.appSecretSaved : c.appSecretPlaceholder}
            aria-invalid={!!err("appSecret") || undefined}
          />
          {err("appSecret") && <span role="alert" className="text-xs font-normal text-destructive">{err("appSecret")}</span>}
        </label>
      </div>
      {state.error && !state.field && (
        <p role="alert" className="text-sm text-destructive">
          {state.error}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" loading={pending}>
          {savedId ? c.saveChanges : c.saveContinue}
        </Button>
        {state.ok && (
          <span role="status" className="flex items-center gap-1 text-sm text-success">
            <CheckIcon className="size-4" aria-hidden /> {c.saved}
          </span>
        )}
        <span className="text-xs text-muted-foreground">{c.encrypted}</span>
      </div>
    </form>
  )
}
