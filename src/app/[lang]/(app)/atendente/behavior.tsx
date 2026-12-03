"use client"

import { useState } from "react"
import { Checkbox } from "@/components/ui/checkbox"
import { Input } from "@/components/ui/input"
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group"
import { Textarea } from "@/components/ui/textarea"
import { keepValues } from "@/lib/keep-values"
import { fmt } from "@/lib/i18n/locale"
import type { AudioMode } from "@/server/ai/settings"
import type { Schedule } from "@/server/ai/schedule"
import type { LearningMode } from "@/server/ai/guardrails"
import { saveAgentBehavior } from "./actions"
import { useAgent } from "./agent-context"
import { cls, useSettingsForm } from "./forms"

export type BehaviorValues = {
  followupEnabled: boolean
  followupHours: number
  followupMax: number
  followupInstruction: string
  audioMode: AudioMode
  schedule: Schedule
  learningMode: LearningMode
}

// Monday first, as people read a work week
const WEEK = [1, 2, 3, 4, 5, 6, 0]

function Choice({ value, title, hint }: { value: string; title: string; hint?: string }) {
  return (
    <label className="flex cursor-pointer items-start gap-2.5 text-sm font-medium">
      <RadioGroupItem value={value} className="mt-0.5" />
      <span className="grid gap-0.5">
        {title}
        {hint && <span className="text-xs font-normal text-muted-foreground">{hint}</span>}
      </span>
    </label>
  )
}

export function BehaviorForm({ values, timeZone }: { values: BehaviorValues; timeZone: string }) {
  const agentId = useAgent()
  const { a, action, err, footer } = useSettingsForm(saveAgentBehavior)
  const [followup, setFollowup] = useState(values.followupEnabled)
  const [mode, setMode] = useState<Schedule["mode"]>(values.schedule.mode)
  const dayNames = a.dayNames.split(",")
  const section = "grid gap-4 rounded-md bg-card p-4 shadow-card sm:p-5"
  const heading = (id: string, title: string, text: string) => (
    <div className="grid gap-1">
      <h3 id={id} className="text-base font-medium">
        {title}
      </h3>
      <p className="text-sm text-muted-foreground">{text}</p>
    </div>
  )

  return (
    <form onSubmit={keepValues(action)} className="grid gap-6" noValidate>
      <input type="hidden" name="agentId" value={agentId} />

      <section aria-labelledby="ai-followup" className="grid gap-3">
        {heading("ai-followup", a.followupTitle, a.followupText)}
        <div className={section}>
          <label className="flex items-start gap-2 text-sm font-medium">
            <Checkbox name="followupEnabled" checked={followup} onCheckedChange={(v) => setFollowup(!!v)} className="mt-0.5" />
            {a.followupLabel}
          </label>
          <div className={followup ? "grid gap-4" : "grid gap-4 opacity-60"}>
            <div className="grid gap-4 sm:grid-cols-2">
              <label className={cls}>
                {a.followupHours}
                <Input name="followupHours" type="number" min={1} max={20} step={1} defaultValue={values.followupHours} className="tabular-nums" />
                <span className="text-xs font-normal text-muted-foreground">{a.followupHoursHint}</span>
              </label>
              <label className={cls}>
                {a.followupMax}
                <Input name="followupMax" type="number" min={1} max={5} step={1} defaultValue={values.followupMax} className="tabular-nums" />
                <span className="text-xs font-normal text-muted-foreground">{a.followupMaxHint}</span>
              </label>
            </div>
            <label className={cls}>
              {a.followupInstruction}
              <Textarea
                name="followupInstruction"
                defaultValue={values.followupInstruction}
                placeholder={a.followupInstructionPlaceholder}
                maxLength={1000}
                className="font-normal"
              />
              <span className="text-xs font-normal text-muted-foreground">{a.followupInstructionHint}</span>
            </label>
          </div>
        </div>
      </section>

      <section aria-labelledby="ai-audio" className="grid gap-3">
        {heading("ai-audio", a.audioTitle, a.audioText)}
        <div className={section}>
          <RadioGroup name="audioMode" defaultValue={values.audioMode} aria-labelledby="ai-audio" className="gap-4">
            <Choice value="transcribe" title={a.audioTranscribe} hint={a.audioTranscribeHint} />
            <Choice value="ask_text" title={a.audioAskText} hint={a.audioAskTextHint} />
            <Choice value="team" title={a.audioTeam} hint={a.audioTeamHint} />
          </RadioGroup>
        </div>
      </section>

      <section aria-labelledby="ai-hours" className="grid gap-3">
        {heading("ai-hours", a.hoursTitle, a.hoursText)}
        <div className={section}>
          <RadioGroup name="scheduleMode" value={mode} onValueChange={(v) => setMode(v as Schedule["mode"])} aria-labelledby="ai-hours" className="gap-3">
            <Choice value="always" title={a.hoursAlways} />
            <Choice value="outside" title={a.hoursOutside} />
            <Choice value="inside" title={a.hoursInside} />
          </RadioGroup>
          <div className={mode === "always" ? "grid gap-4 opacity-60" : "grid gap-4"}>
            <div className="grid gap-1.5">
              <p id="ai-days" className="text-sm font-medium">
                {a.hoursDays}
              </p>
              <div role="group" aria-labelledby="ai-days" className="flex flex-wrap gap-1.5">
                {WEEK.map((d) => (
                  <label key={d} className="relative">
                    <input type="checkbox" name="days" value={d} defaultChecked={values.schedule.days.includes(d)} className="peer sr-only" />
                    <span className="inline-flex h-8 min-w-11 cursor-pointer items-center justify-center rounded-full border border-border px-3 text-sm text-muted-foreground transition-colors peer-checked:border-primary peer-checked:bg-primary peer-checked:text-primary-foreground peer-focus-visible:ring-3 peer-focus-visible:ring-ring/50 peer-disabled:cursor-not-allowed hover:bg-accent peer-checked:hover:bg-primary/90">
                      {dayNames[d]}
                    </span>
                  </label>
                ))}
              </div>
            </div>
            <div className="grid grid-cols-2 gap-4 sm:max-w-xs">
              <label className={cls}>
                {a.hoursStart}
                <Input name="start" type="time" defaultValue={values.schedule.start} className="tabular-nums" />
              </label>
              <label className={cls}>
                {a.hoursEnd}
                <Input name="end" type="time" defaultValue={values.schedule.end} className="tabular-nums" />
              </label>
            </div>
            {err("schedule") ? (
              <p role="alert" className="text-xs text-destructive">
                {err("schedule")}
              </p>
            ) : (
              <p className="text-xs text-muted-foreground">{fmt(a.hoursTz, { tz: timeZone })}</p>
            )}
          </div>
        </div>
      </section>

      <section aria-labelledby="ai-learning" className="grid gap-3">
        {heading("ai-learning", a.learnTitle, a.learnText)}
        <div className={section}>
          <RadioGroup name="learningMode" defaultValue={values.learningMode} aria-labelledby="ai-learning" className="gap-4">
            <Choice value="manual" title={a.learnManual} hint={a.learnManualHint} />
            <Choice value="semi" title={a.learnSemi} hint={a.learnSemiHint} />
            <Choice value="auto" title={a.learnAuto} hint={a.learnAutoHint} />
          </RadioGroup>
        </div>
      </section>

      {footer}
    </form>
  )
}
