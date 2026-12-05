"use client";

import {
  useActionState,
  useEffect,
  useOptimistic,
  useRef,
  useState,
  useTransition,
} from "react";
import { CheckIcon, SparklesIcon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { useT } from "@/components/i18n";
import { keepValues } from "@/lib/keep-values";
import { fmt } from "@/lib/i18n/locale";
import { cleanPasted, looksPasted } from "@/lib/clean-paste";
import {
  importKnowledge,
  removeKey,
  saveAgent,
  saveKey,
  saveModel,
  saveProviderChoice,
  toggleAi,
  type KeyState,
  type SettingsState,
} from "./actions";
import { useAgent } from "./agent-context";
import type { Provider } from "@/server/ai/client";
import { META_MODELS } from "@/server/ai/meta";

export function AiToggle({
  enabled,
  canEnable,
}: {
  enabled: boolean;
  canEnable: boolean;
}) {
  const agentId = useAgent();
  const { t } = useT();
  const [pending, start] = useTransition();
  const [on, setOn] = useOptimistic(enabled);
  return (
    <label className="flex items-center gap-3 text-sm font-medium">
      <Switch
        checked={on}
        disabled={pending || (!on && !canEnable)}
        onCheckedChange={(next) =>
          start(async () => {
            setOn(next);
            const r = await toggleAi(agentId, next).catch(() => ({
              ok: false as const,
              error: t.ai.errToggle,
            }));
            if (r.ok) toast.success(next ? t.ai.enabled : t.ai.disabled);
            else toast.error(r.error);
          })
        }
      />
      {t.ai.toggleLabel}
    </label>
  );
}

export function KeyForm({
  hasKey,
  provider = "openrouter",
}: {
  hasKey: boolean;
  provider?: Provider;
}) {
  const { t } = useT();
  const [state, action, pending] = useActionState<KeyState, FormData>(
    saveKey,
    {},
  );
  const [removing, startRemove] = useTransition();
  const ref = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (state.ok) {
      ref.current?.reset();
      toast.success(t.ai.keySaved);
    }
  }, [state, t]);
  return (
    <form
      ref={ref}
      onSubmit={keepValues(action)}
      className="grid gap-3"
      noValidate
    >
      <input type="hidden" name="provider" value={provider} />
      {hasKey && (
        <p className="flex items-center gap-1.5 text-sm text-success">
          <CheckIcon className="size-4" aria-hidden /> {t.ai.keyStored}{" "}
          <span className="text-muted-foreground">{t.ai.keyReplace}</span>
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Input
          name="apiKey"
          type="password"
          autoComplete="off"
          placeholder={
            provider === "meta" ? t.ai.metaKeyPlaceholder : t.ai.keyPlaceholder
          }
          aria-label={provider === "meta" ? t.ai.metaKeyTitle : t.ai.keyTitle}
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
                await removeKey(provider);
                toast.success(t.ai.keyRemoved);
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
  );
}

/** Above this, free models get slow or answer empty. */
const LONG_KNOWLEDGE = 12_000;

export function useSettingsForm(
  save: (prev: SettingsState, form: FormData) => Promise<SettingsState>,
) {
  const { t } = useT();
  const a = t.ai;
  const [state, action, pending] = useActionState<SettingsState, FormData>(
    save,
    {},
  );
  useEffect(() => {
    if (state.ok) toast.success(a.saved);
  }, [state, a]);
  const err = (f: SettingsState["field"]) =>
    state.field === f ? state.error : undefined;
  const hint = (f: SettingsState["field"] | undefined, text: string) =>
    f && err(f) ? (
      <span role="alert" className="text-xs font-normal text-destructive">
        {err(f)}
      </span>
    ) : (
      <span className="text-xs font-normal text-muted-foreground">{text}</span>
    );
  const footer = (
    <>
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
    </>
  );
  return { a, action, err, hint, footer };
}

export const cls = "grid gap-1.5 text-sm font-medium";

export type ModelValues = {
  provider: Provider;
  /** The OpenRouter model. */
  model: string;
  metaModel: string;
  fallbackModel: string;
  monthlyBudgetUsd: number;
  privacyStrict: boolean;
};

/** OpenRouter or Meta. Each has its own key; the choice applies to every agent. */
export function ProviderForm({ provider }: { provider: Provider }) {
  const { a, action, footer } = useSettingsForm(saveProviderChoice);
  return (
    <form
      onSubmit={keepValues(action)}
      className="grid gap-4 rounded-md bg-card p-4 shadow-card sm:p-5"
      noValidate
    >
      <p className="text-sm text-muted-foreground">{a.providerText}</p>
      <fieldset className="flex flex-wrap gap-4 text-sm font-medium">
        <legend className="sr-only">{a.providerTitle}</legend>
        {(["openrouter", "meta"] as const).map((p) => (
          <label key={p} className="flex items-center gap-2">
            <input
              type="radio"
              name="provider"
              value={p}
              defaultChecked={provider === p}
            />
            {p === "meta" ? a.providerMeta : a.providerOpenrouter}
          </label>
        ))}
      </fieldset>
      {footer}
    </form>
  );
}

/** Shared by every agent: model, fallback, monthly limit and privacy. */
export function ModelForm({
  values,
  models,
  freeModels,
}: {
  values: ModelValues;
  models: { id: string; label: string }[];
  freeModels: string[];
}) {
  const { a, action, err, hint, footer } = useSettingsForm(saveModel);
  const [model, setModel] = useState(values.model);
  const meta = values.provider === "meta";
  const usd = (n: number) => (n < 1 ? n.toFixed(2) : String(n));
  return (
    <form
      onSubmit={keepValues(action)}
      className="grid gap-5 rounded-md bg-card p-4 shadow-card sm:p-5"
      noValidate
    >
      <div className="grid gap-4 sm:grid-cols-2">
        {meta ? (
          <>
            {/* the OpenRouter choices stay as saved while Meta is the provider */}
            <input type="hidden" name="model" value={model} />
            <input
              type="hidden"
              name="privacyStrict"
              value={values.privacyStrict ? "on" : ""}
            />
            <fieldset className="grid gap-2 text-sm font-medium sm:col-span-2">
              <legend className="pb-1">{a.metaModel}</legend>
              {META_MODELS.map((m) => (
                <label
                  key={m.id}
                  className="flex items-center gap-2 font-normal"
                >
                  <input
                    type="radio"
                    name="metaModel"
                    value={m.id}
                    defaultChecked={values.metaModel === m.id}
                  />
                  <span className="font-mono text-xs">{m.id}</span>
                  {m.preview && (
                    <span className="rounded-full border px-1.5 text-[11px] text-muted-foreground">
                      {a.metaPreview}
                    </span>
                  )}
                  <span className="text-xs text-muted-foreground">
                    {fmt(a.metaPrice, {
                      in: usd(m.inPerM),
                      out: usd(m.outPerM),
                    })}
                  </span>
                </label>
              ))}
              {hint("metaModel", a.metaModelHint)}
            </fieldset>
          </>
        ) : (
          <>
            <input type="hidden" name="metaModel" value={values.metaModel} />
            <label className={cls}>
              {a.model}
              <Input
                name="model"
                value={model}
                onChange={(e) => setModel(e.target.value)}
                list="ai-models"
                autoComplete="off"
                spellCheck={false}
                aria-invalid={!!err("model") || undefined}
              />
              {hint("model", a.modelHint)}
            </label>
          </>
        )}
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
          {hint("fallbackModel", meta ? a.metaFallbackHint : a.fallbackHint)}
        </label>
        <datalist id="ai-models">
          {models.map((m) => (
            <option key={m.id} value={m.id} label={m.label} />
          ))}
        </datalist>
      </div>
      {!meta && (
        <div className="grid gap-2 rounded-md bg-muted/50 p-3 text-xs text-muted-foreground">
          <p>{a.freeHint}</p>
          <div className="flex flex-wrap items-center gap-1.5">
            <span>{a.freeModels}</span>
            {freeModels.map((id) => (
              <button
                key={id}
                type="button"
                onClick={() => setModel(id)}
                aria-pressed={model === id}
                className="rounded-full border px-2 py-0.5 font-mono text-[11px] hover:bg-accent aria-pressed:border-primary aria-pressed:text-foreground"
              >
                {id}
              </button>
            ))}
          </div>
          <label className="flex items-start gap-2 pt-1 text-sm font-medium text-foreground">
            <Checkbox
              name="privacyStrict"
              defaultChecked={values.privacyStrict}
              className="mt-0.5"
            />
            <span className="grid gap-0.5">
              {a.privacyLabel}
              <span className="text-xs font-normal text-muted-foreground">
                {a.privacyHint}
              </span>
            </span>
          </label>
        </div>
      )}
      <label className={`${cls} sm:max-w-[calc(50%-0.5rem)]`}>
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
      {footer}
    </form>
  );
}

export type AgentValues = {
  businessName: string;
  assistantName: string;
  knowledge: string;
  tone: string;
  handoffMessage: string;
  maxReplies: number;
  fillContacts: boolean;
  whatsappNumber: string;
  whatsappButton: string;
  whatsappMessage: string;
};

/** What one agent knows and how it talks. */
export function AgentForm({
  values,
  hasInstagram,
}: {
  values: AgentValues;
  hasInstagram: boolean;
}) {
  const agentId = useAgent();
  const { a, action, err, hint, footer } = useSettingsForm(saveAgent);
  const [knowledge, setKnowledge] = useState(values.knowledge);
  return (
    <form
      onSubmit={keepValues(action)}
      className="grid gap-5 rounded-md bg-card p-4 shadow-card sm:p-5"
      noValidate
    >
      <input type="hidden" name="agentId" value={agentId} />
      <div className="grid gap-4 sm:grid-cols-2">
        <label className={cls}>
          {a.businessName}
          <Input
            name="businessName"
            defaultValue={values.businessName}
            maxLength={120}
          />
          {hint(undefined, a.businessNameHint)}
        </label>
        <label className={cls}>
          {a.assistantName}
          <Input
            name="assistantName"
            defaultValue={values.assistantName}
            maxLength={60}
          />
          {hint(undefined, a.assistantNameHint)}
        </label>
      </div>
      <ImportPanel
        hasInstagram={hasInstagram}
        onDraft={(draft, mode) =>
          setKnowledge((k) =>
            mode === "append" && k.trim() ? `${k.trim()}\n\n${draft}` : draft,
          )
        }
      />
      <label className={cls}>
        <span className="flex flex-wrap items-center justify-between gap-2">
          {a.knowledge}
          {!knowledge.trim() ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => setKnowledge(a.template)}
            >
              {a.templateButton}
            </Button>
          ) : (
            looksPasted(knowledge) && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => {
                  setKnowledge(cleanPasted(knowledge));
                  toast.success(a.cleanDone);
                }}
              >
                {a.cleanButton}
              </Button>
            )
          )}
        </span>
        <Textarea
          name="knowledge"
          value={knowledge}
          onChange={(e) => setKnowledge(e.target.value)}
          placeholder={a.knowledgePlaceholder}
          className="h-[min(28rem,60vh)] min-h-48 resize-y overflow-y-auto font-normal [field-sizing:fixed]"
          aria-invalid={!!err("knowledge") || undefined}
        />
        {hint("knowledge", a.knowledgeHint)}
        {looksPasted(knowledge) && (
          <span className="text-xs font-normal text-warning">
            {a.pastedWarning}
          </span>
        )}
        {knowledge.length > LONG_KNOWLEDGE && (
          <span className="text-xs font-normal text-warning">
            {fmt(a.longWarning, { n: knowledge.length.toLocaleString() })}
          </span>
        )}
      </label>
      <div className="grid gap-4 sm:grid-cols-2">
        <label className={cls}>
          {a.tone}
          <Textarea
            name="tone"
            defaultValue={values.tone}
            placeholder={a.tonePlaceholder}
            maxLength={1000}
            className="font-normal"
          />
          {hint(undefined, a.toneHint)}
        </label>
        <label className={cls}>
          {a.handoffMessage}
          <Textarea
            name="handoffMessage"
            defaultValue={values.handoffMessage}
            maxLength={500}
            className="font-normal"
          />
          {hint(undefined, a.handoffHint)}
        </label>
        <label className={cls}>
          {a.maxReplies}
          <Input
            name="maxReplies"
            type="number"
            min={0}
            max={50}
            step={1}
            defaultValue={values.maxReplies}
            aria-invalid={!!err("maxReplies") || undefined}
          />
          {hint("maxReplies", a.maxRepliesHint)}
        </label>
      </div>
      <fieldset className="grid gap-4 rounded-md border p-3 sm:p-4">
        <legend className="px-1 text-sm font-medium">{a.leadsTitle}</legend>
        <label className="flex items-start gap-2 text-sm font-medium">
          <Checkbox
            name="fillContacts"
            defaultChecked={values.fillContacts}
            className="mt-0.5"
          />
          <span className="grid gap-0.5">
            {a.fillContactsLabel}
            <span className="text-xs font-normal text-muted-foreground">
              {a.fillContactsHint}
            </span>
          </span>
        </label>
        <p className="text-xs text-muted-foreground">{a.whatsappText}</p>
        <div className="grid gap-4 sm:grid-cols-2">
          <label className={cls}>
            {a.whatsappNumber}
            <Input
              name="whatsappNumber"
              defaultValue={values.whatsappNumber}
              inputMode="tel"
              autoComplete="off"
              placeholder="5511999999999"
              maxLength={40}
              aria-invalid={!!err("whatsappNumber") || undefined}
            />
            {hint("whatsappNumber", a.whatsappNumberHint)}
          </label>
          <label className={cls}>
            {a.whatsappButton}
            <Input
              name="whatsappButton"
              defaultValue={values.whatsappButton}
              placeholder={a.whatsappButtonPlaceholder}
              maxLength={20}
            />
            {hint(undefined, a.whatsappButtonHint)}
          </label>
        </div>
        <label className={cls}>
          {a.whatsappMessage}
          <Textarea
            name="whatsappMessage"
            defaultValue={values.whatsappMessage}
            placeholder={a.whatsappMessagePlaceholder}
            maxLength={500}
            className="font-normal"
          />
          {hint(undefined, a.whatsappMessageHint)}
        </label>
      </fieldset>
      {footer}
    </form>
  );
}

function ImportPanel({
  hasInstagram,
  onDraft,
}: {
  hasInstagram: boolean;
  onDraft: (draft: string, mode: "replace" | "append") => void;
}) {
  const agentId = useAgent();
  const { t } = useT();
  const a = t.ai;
  const [url, setUrl] = useState("");
  const [useIg, setUseIg] = useState(hasInstagram);
  const [pending, start] = useTransition();
  const [draft, setDraft] = useState<{
    text: string;
    sources: string[];
  } | null>(null);
  const [error, setError] = useState("");
  const run = () =>
    start(async () => {
      setError("");
      const r = await importKnowledge(agentId, url, useIg).catch(() => ({
        ok: false as const,
        error: a.importFetch,
      }));
      if (r.ok) setDraft({ text: r.draft, sources: r.sources });
      else setError(r.error);
    });
  const use = (mode: "replace" | "append") => {
    if (!draft) return;
    onDraft(draft.text, mode);
    setDraft(null);
    toast.success(a.importDone);
  };
  return (
    <details className="group rounded-md border p-3 open:pb-4">
      <summary className="flex cursor-pointer items-center gap-2 text-sm font-medium">
        <SparklesIcon className="size-4 text-primary" aria-hidden />
        {a.importTitle}
      </summary>
      <div className="mt-3 grid gap-3">
        <p className="text-xs text-muted-foreground">{a.importText}</p>
        <label className="grid gap-1.5 text-sm font-medium">
          {a.importUrl}
          <Input
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                run();
              }
            }}
            placeholder={a.importUrlPlaceholder}
            inputMode="url"
            autoComplete="off"
            spellCheck={false}
          />
        </label>
        <label className="flex items-start gap-2 text-sm font-medium">
          <Checkbox
            checked={useIg}
            onCheckedChange={(v) => setUseIg(v === true)}
            disabled={!hasInstagram}
            className="mt-0.5"
          />
          <span className="grid gap-0.5">
            {a.importUseInstagram}
            <span className="text-xs font-normal text-muted-foreground">
              {hasInstagram ? a.importInstagramHint : a.importNoInstagram}
            </span>
          </span>
        </label>
        <div>
          <Button
            type="button"
            variant="outline"
            loading={pending}
            onClick={run}
          >
            <SparklesIcon aria-hidden /> {a.importRun}
          </Button>
        </div>
        {error && (
          <p role="alert" className="text-xs text-destructive">
            {error}
          </p>
        )}
        {draft && (
          <div className="grid gap-2 rounded-md bg-muted/50 p-3">
            <p className="text-sm font-medium">
              {fmt(a.importDraftTitle, { sources: draft.sources.join(" + ") })}
            </p>
            <p className="text-xs text-muted-foreground">{a.importDraftHint}</p>
            <Textarea
              value={draft.text}
              onChange={(e) => setDraft({ ...draft, text: e.target.value })}
              className="min-h-48 bg-background font-normal"
            />
            <div className="flex flex-wrap gap-2">
              <Button type="button" size="sm" onClick={() => use("replace")}>
                {a.importReplace}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => use("append")}
              >
                {a.importAppend}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => setDraft(null)}
              >
                {a.importDiscard}
              </Button>
            </div>
          </div>
        )}
      </div>
    </details>
  );
}

export function Spend({ spent, budget }: { spent: number; budget: number }) {
  const { t } = useT();
  const s = spent.toFixed(2);
  return (
    <span>
      {budget > 0
        ? fmt(t.ai.spend, { spent: s, budget: budget.toFixed(2) })
        : fmt(t.ai.spendNoLimit, { spent: s })}
    </span>
  );
}
