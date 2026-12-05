"use client"

import { useState, useTransition } from "react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { PhonePreview } from "@/components/mc/phone-preview"
import { useT } from "@/components/i18n"
import { defaultWizard, previewMessages } from "@/lib/wizard"
import { createFlowAction } from "../wizard-actions"

/** "Visual" on a new automation: a name and an account, then the editor opens with a draft. */
export function VisualStart({ accounts }: { accounts: { id: string; username: string }[] }) {
  const { locale, t: all } = useT()
  const t = all.automations
  const f = all.flow
  const [name, setName] = useState("")
  const [accountId, setAccountId] = useState(accounts[0].id)
  const [pending, start] = useTransition()
  const first = previewMessages(defaultWizard(accountId, locale), locale).slice(0, 1)
  const username = accounts.find((a) => a.id === accountId)?.username ?? t.yourAccount
  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_340px]">
      <form
        className="grid content-start gap-4 rounded-md bg-card p-4 shadow-card"
        onSubmit={(e) => {
          e.preventDefault()
          if (!name.trim()) return void toast.error(t.fixBeforePublish)
          start(async () => {
            const r = await createFlowAction(accountId, name)
            if (r && !r.ok) toast.error(t.saveFailed)
          })
        }}
      >
        <p className="text-sm text-muted-foreground">{f.newVisualHint}</p>
        <div className="grid gap-1.5">
          <Label htmlFor="v-name">{t.internalName}</Label>
          <Input id="v-name" value={name} maxLength={80} placeholder={t.internalNamePlaceholder} onChange={(e) => setName(e.target.value)} />
        </div>
        {accounts.length > 1 && (
          <div className="grid gap-1.5">
            <Label htmlFor="v-acc">{t.account}</Label>
            <select
              id="v-acc"
              className="h-10 rounded-lg border border-input bg-card px-3 text-sm"
              value={accountId}
              onChange={(e) => setAccountId(e.target.value)}
            >
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  @{a.username}
                </option>
              ))}
            </select>
          </div>
        )}
        <div>
          <Button type="submit" loading={pending}>
            {f.startVisual}
          </Button>
        </div>
      </form>
      <aside aria-label={t.preview} className="lg:sticky lg:top-6 lg:self-start">
        <PhonePreview username={username} comment={t.sampleCommentAny} messages={first} />
      </aside>
    </div>
  )
}
