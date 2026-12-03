"use client"

import { useActionState, useEffect, useOptimistic, useRef, useTransition } from "react"
import { CheckIcon } from "lucide-react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Switch } from "@/components/ui/switch"
import { Textarea } from "@/components/ui/textarea"
import { useT } from "@/components/i18n"
import { keepValues } from "@/lib/keep-values"
import { fmt } from "@/lib/i18n/locale"
import { removeKey, saveKey, saveSettings, toggleAi, type KeyState, type SettingsState } from "./actions"

export function AiToggle({ enabled, canEnable }: { enabled: boolean; canEnable: boolean }) {
  const { t } = useT()
  const [pending, start] = useTransition()
  const [on, setOn] = useOptimistic(enabled)
  return (
    <label className="flex items-center gap-3 text-sm font-medium">
      <Switch
        checked={on}
        disabled={pending || (!on && !canEnable)}
        onCheckedChange={(next) =>
          start(async () => {
            setOn(next)
            const r = await toggleAi(next).catch(() => ({ ok: false as const, error: t.ai.errToggle }))
            if (r.ok) toast.success(next ? t.ai.enabled : t.ai.disabled)
            else toast.error(r.error)
          })
        }
      />
      {t.ai.toggleLabel}
    </label>
  )
}

export function KeyForm({ hasKey }: { hasKey: boolean }) {
  const { t } = useT()
  const [state, action, pending] = useActionState<KeyState, FormData>(saveKey, {})
  const [removing, startRemove] = useTransition()
  const ref = useRef<HTMLFormElement>(null)
  useEffect(() => {
    if (state.ok) {
      ref.current?.reset()
      toast.success(t.ai.keySaved)
    }
  }, [state, t])
  return (
    <form ref={ref} onSubmit={keepValues(action)} className="grid gap-3" noValidate>
      {hasKey && (
        <p className="flex items-center gap-1.5 text-sm text-success">
          <CheckIcon className="size-4" aria-hidden /> {t.ai.keyStored} <span className="text-muted-foreground">{t.ai.keyReplace}</span>
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Input
          name="apiKey"
          type="password"
          autoComplete="off"
          placeholder={t.ai.keyPlaceholder}
          aria-label={t.ai.keyTitle}
          aria-invalid={!!state.error || undefined}
          className="min-w-0 flex-1 sm:max-w-sm"
        />
        <Button type="submit" loading={pending}>
          {t.ai.keySave}
        </Button>
        {hasKey && (
          <Button
            type="button"
            variant="ghost"
            loading={removing}
            onClick={() =>
              startRemove(async () => {
                await removeKey()
                toast.success(t.ai.keyRemoved)
              })
            }
          >
            {t.ai.keyRemove}
          </Button>
        )}
      </div>
      {state.error && (
        <p role="alert" className="text-xs text-destructive">
          {state.error}
        </p>
      )}
    </form>
  )
}

export type SettingsValues = {
  businessName: string
  assistantName: string
  model: string
  fallbackModel: string
  knowledge: string
  tone: string
  handoffMessage: string
  monthlyBudgetUsd: number
  maxReplies: number
}

export function SettingsForm({ values, models }: { values: SettingsValues; models: { id: string; label: string }[] }) {
  const { t } = useT()
  const a = t.ai
  const [state, action, pending] = useActionState<SettingsState, FormData>(saveSettings, {})
  useEffect(() => {
    if (state.ok) toast.success(a.saved)
  }, [state, a])
  const err = (f: SettingsState["field"]) => (state.field === f ? state.error : undefined)
  const hint = (f: SettingsState["field"] | undefined, text: string) =>
    f && err(f) ? (
      <span role="alert" className="text-xs font-normal text-destructive">
        {err(f)}
      </span>
    ) : (
      <span className="text-xs font-normal text-muted-foreground">{text}</span>
    )
  const cls = "grid gap-1.5 text-sm font-medium"
  return (
    <form onSubmit={keepValues(action)} className="grid gap-5 rounded-md bg-card p-4 shadow-card sm:p-5" noValidate>
      <div className="grid gap-4 sm:grid-cols-2">
        <label className={cls}>
          {a.businessName}
          <Input name="businessName" defaultValue={values.businessName} maxLength={120} />
          {hint(undefined, a.businessNameHint)}
        </label>
        <label className={cls}>
          {a.assistantName}
          <Input name="assistantName" defaultValue={values.assistantName} maxLength={60} />
          {hint(undefined, a.assistantNameHint)}
        </label>
        <label className={cls}>
          {a.model}
          <Input name="model" defaultValue={values.model} list="ai-models" autoComplete="off" spellCheck={false} aria-invalid={!!err("model") || undefined} />
          {hint("model", a.modelHint)}
        </label>
        <label className={cls}>
          {a.fallbackModel}
          <Input
            name="fallbackModel"
            defaultValue={values.fallbackModel}
            list="ai-models"
            autoComplete="off"
            spellCheck={false}
            aria-invalid={!!err("fallbackModel") || undefined}
          />
          {hint("fallbackModel", a.fallbackHint)}
        </label>
        <datalist id="ai-models">
          {models.map((m) => (
            <option key={m.id} value={m.id} label={m.label} />
          ))}
        </datalist>
      </div>
      <label className={cls}>
        {a.knowledge}
        <Textarea
          name="knowledge"
          defaultValue={values.knowledge}
          placeholder={a.knowledgePlaceholder}
          className="min-h-64 font-normal"
          aria-invalid={!!err("knowledge") || undefined}
        />
        {hint("knowledge", a.knowledgeHint)}
      </label>
      <div className="grid gap-4 sm:grid-cols-2">
        <label className={cls}>
          {a.tone}
          <Textarea name="tone" defaultValue={values.tone} placeholder={a.tonePlaceholder} maxLength={1000} className="font-normal" />
          {hint(undefined, a.toneHint)}
        </label>
        <label className={cls}>
          {a.handoffMessage}
          <Textarea name="handoffMessage" defaultValue={values.handoffMessage} maxLength={500} className="font-normal" />
          {hint(undefined, a.handoffHint)}
        </label>
        <label className={cls}>
          {a.budget}
          <Input
            name="monthlyBudgetUsd"
            type="number"
            min={0}
            max={1000}
            step="0.01"
            inputMode="decimal"
            defaultValue={values.monthlyBudgetUsd}
            aria-invalid={!!err("monthlyBudgetUsd") || undefined}
          />
          {hint("monthlyBudgetUsd", a.budgetHint)}
        </label>
        <label className={cls}>
          {a.maxReplies}
          <Input name="maxReplies" type="number" min={0} max={50} step={1} defaultValue={values.maxReplies} aria-invalid={!!err("maxReplies") || undefined} />
          {hint("maxReplies", a.maxRepliesHint)}
        </label>
      </div>
      {state.error && !state.field && (
        <p role="alert" className="text-sm text-destructive">
          {state.error}
        </p>
      )}
      <div>
        <Button type="submit" loading={pending}>
          {a.save}
        </Button>
      </div>
    </form>
  )
}

export function Spend({ spent, budget }: { spent: number; budget: number }) {
  const { t } = useT()
  const s = spent.toFixed(2)
  return <span>{budget > 0 ? fmt(t.ai.spend, { spent: s, budget: budget.toFixed(2) }) : fmt(t.ai.spendNoLimit, { spent: s })}</span>
}
