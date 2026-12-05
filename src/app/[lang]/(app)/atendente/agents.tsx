"use client"

import Link from "next/link"
import { useRouter } from "next/navigation"
import { useEffect, useState, useTransition, type ReactNode } from "react"
import { BotIcon, PencilIcon, PlusIcon, Trash2Icon } from "lucide-react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Input } from "@/components/ui/input"
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog"
import { ChannelBadge } from "@/components/mc/channel-icons"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { useT } from "@/components/i18n"
import { fmt } from "@/lib/i18n/locale"
import { cn } from "@/lib/utils"
import { assignAccount, changeAgentName, newAgent, removeAgent } from "./actions"

export type AccountView = { id: string; username: string; platform: "instagram" | "facebook" | "whatsapp"; agentId: string | null }
export type AgentView = { id: string; name: string; enabled: boolean; accounts: AccountView[] }

const handle = (a: Pick<AccountView, "username" | "platform">) => (a.platform === "facebook" || a.platform === "whatsapp" ? a.username : `@${a.username}`)
const selectCls =
  "h-8 rounded-md border border-input bg-background px-2 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"

/** The agents, as a list: which accounts each one answers and whether it is on. */
export function AgentCards({ agents, current }: { agents: AgentView[]; current: string }) {
  const { t } = useT()
  const a = t.ai
  return (
    <nav aria-label={a.agentsTitle}>
      <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-1">
        {agents.map((ag) => {
          const active = ag.id === current
          return (
            <li key={ag.id}>
              <Link
                href={`/atendente?agente=${ag.id}`}
                scroll={false}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "grid gap-2 rounded-md border p-3 transition-colors outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
                  active ? "border-primary bg-card shadow-card" : "border-border bg-card/60 hover:border-primary/50 hover:bg-card",
                )}
              >
                <span className="flex items-center gap-2">
                  <span
                    aria-hidden
                    className={cn("size-2 shrink-0 rounded-full", ag.enabled ? "bg-success" : "bg-muted-foreground/40")}
                  />
                  <span className="min-w-0 flex-1 truncate font-medium">{ag.name}</span>
                  <span className={cn("text-xs", ag.enabled ? "text-success" : "text-muted-foreground")}>{ag.enabled ? a.statusOn : a.statusOff}</span>
                </span>
                <span className="flex flex-wrap gap-1">
                  {ag.accounts.length ? (
                    ag.accounts.map((acc) => (
                      <span key={acc.id} className="inline-flex max-w-full items-center gap-1 rounded-full bg-muted px-1.5 py-0.5 text-xs">
                        <ChannelBadge channel={acc.platform} className="size-3.5 shrink-0" />
                        <span className="truncate">{handle(acc)}</span>
                      </span>
                    ))
                  ) : (
                    <span className="text-xs text-warning">{a.agentNoAccounts}</span>
                  )}
                </span>
              </Link>
            </li>
          )
        })}
      </ul>
    </nav>
  )
}

export type AgentTab = "overview" | "knowledge" | "behavior" | "simulator" | "triggers" | "skills" | "lessons"

/** The agent's sections as tabs; every panel stays mounted so unsaved edits survive a switch. */
export function AgentTabs({ panels }: { panels: Record<AgentTab, ReactNode> }) {
  const { t } = useT()
  const a = t.ai
  const [tab, setTab] = useState<AgentTab>("overview")
  // links like /atendente#gatilhos open that tab
  useEffect(() => {
    const fromHash = () => {
      const h = window.location.hash.slice(1)
      const map: Record<string, AgentTab> = { gatilhos: "triggers", base: "knowledge", comportamento: "behavior", simulador: "simulator", aprendizados: "lessons", skills: "skills" }
      if (map[h]) setTab(map[h])
    }
    fromHash()
    window.addEventListener("hashchange", fromHash)
    return () => window.removeEventListener("hashchange", fromHash)
  }, [])
  const labels: [AgentTab, string][] = [
    ["overview", a.tabOverview],
    ["knowledge", a.tabKnowledge],
    ["behavior", a.tabBehavior],
    ["simulator", a.simTitle],
    ["triggers", a.tabTriggers],
    ["skills", a.tabSkills],
    ["lessons", a.lessonsTitle],
  ]
  return (
    <Tabs value={tab} onValueChange={(v) => setTab(v as AgentTab)} className="min-w-0 gap-5">
      <div className="-mx-4 overflow-x-auto px-4 sm:mx-0 sm:px-0">
        <TabsList variant="line" className="h-9 w-max border-b border-border">
          {labels.map(([v, label]) => (
            <TabsTrigger key={v} value={v} className="flex-none px-3">
              {label}
            </TabsTrigger>
          ))}
        </TabsList>
      </div>
      {labels.map(([v]) => (
        <TabsContent key={v} value={v} keepMounted className="grid gap-6 data-[hidden]:hidden">
          {panels[v]}
        </TabsContent>
      ))}
    </Tabs>
  )
}

export function NewAgentButton({ agents, max }: { agents: { id: string; name: string }[]; max: number }) {
  const { t } = useT()
  const a = t.ai
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [name, setName] = useState("")
  const [copy, setCopy] = useState("")
  const [error, setError] = useState("")
  const [pending, start] = useTransition()
  const create = () =>
    start(async () => {
      setError("")
      const r = await newAgent(name, copy || null).catch(() => ({ ok: false as const, error: a.errToggle }))
      if (!r.ok) return setError(r.error)
      toast.success(a.agentCreated)
      setOpen(false)
      setName("")
      setCopy("")
      if (r.id) router.push(`/atendente?agente=${r.id}`, { scroll: false })
    })
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger render={<Button variant="outline" size="sm" disabled={agents.length >= max} />}>
        <PlusIcon aria-hidden /> {a.agentNew}
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{a.agentNew}</DialogTitle>
          <DialogDescription>{a.agentCopyHint}</DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault()
            create()
          }}
        >
          <label className="grid gap-1.5 text-sm font-medium">
            {a.agentNewName}
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder={a.agentNewPlaceholder} maxLength={60} autoFocus />
          </label>
          <label className="grid gap-1.5 text-sm font-medium">
            {a.agentCopyFrom}
            <select value={copy} onChange={(e) => setCopy(e.target.value)} className={cn(selectCls, "h-9 font-normal")}>
              <option value="">{a.agentBlank}</option>
              {agents.map((ag) => (
                <option key={ag.id} value={ag.id}>
                  {fmt(a.agentCopyOf, { name: ag.name })}
                </option>
              ))}
            </select>
          </label>
          {error && (
            <p role="alert" className="text-xs text-destructive">
              {error}
            </p>
          )}
          <DialogFooter>
            <DialogClose render={<Button type="button" variant="outline" />}>{t.common.cancel}</DialogClose>
            <Button type="submit" loading={pending}>
              {a.agentCreate}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

/** The agent's name, with rename and delete. */
export function AgentHeader({ id, name, canDelete }: { id: string; name: string; canDelete: boolean }) {
  const { t } = useT()
  const a = t.ai
  const router = useRouter()
  const [editing, setEditing] = useState(false)
  const [value, setValue] = useState(name)
  const [pending, start] = useTransition()
  const save = () =>
    start(async () => {
      const r = await changeAgentName(id, value)
      if (!r.ok) return void toast.error(r.error)
      toast.success(a.agentRenamed)
      setEditing(false)
    })
  return (
    <div className="flex flex-wrap items-center gap-2">
      {editing ? (
        <form
          className="flex flex-1 flex-wrap gap-2"
          onSubmit={(e) => {
            e.preventDefault()
            save()
          }}
        >
          <Input value={value} onChange={(e) => setValue(e.target.value)} maxLength={60} aria-label={a.agentNewName} className="min-w-0 flex-1 sm:max-w-xs" autoFocus />
          <Button type="submit" size="sm" loading={pending}>
            {a.save}
          </Button>
          <Button type="button" size="sm" variant="ghost" onClick={() => (setValue(name), setEditing(false))}>
            {t.common.cancel}
          </Button>
        </form>
      ) : (
        <>
          <h2 className="min-w-0 basis-full text-2xl break-words sm:flex-1 sm:basis-auto">{name}</h2>
          <Button type="button" size="sm" variant="ghost" className="text-muted-foreground" onClick={() => setEditing(true)}>
            <PencilIcon aria-hidden /> {a.agentRename}
          </Button>
          {canDelete && (
            <Dialog>
              <DialogTrigger render={<Button type="button" size="sm" variant="ghost" className="text-muted-foreground" />}>
                <Trash2Icon aria-hidden /> {a.agentDelete}
              </DialogTrigger>
              <DialogContent>
                <DialogHeader>
                  <DialogTitle>{a.agentDelete}</DialogTitle>
                  <DialogDescription>{fmt(a.agentDeleteConfirm, { name })}</DialogDescription>
                </DialogHeader>
                <DialogFooter>
                  <DialogClose render={<Button variant="outline" />}>{t.common.cancel}</DialogClose>
                  <Button
                    variant="destructive"
                    loading={pending}
                    onClick={() =>
                      start(async () => {
                        const r = await removeAgent(id)
                        if (!r.ok) return void toast.error(r.error)
                        toast.success(a.agentDeleted)
                        router.push("/atendente", { scroll: false })
                      })
                    }
                  >
                    {t.common.delete}
                  </Button>
                </DialogFooter>
              </DialogContent>
            </Dialog>
          )}
        </>
      )}
    </div>
  )
}

/** Ticks the accounts this agent answers; an account ticked here leaves its other agent. */
export function AgentAccounts({ agentId, accounts, agents }: { agentId: string; accounts: AccountView[]; agents: { id: string; name: string }[] }) {
  const { t } = useT()
  const a = t.ai
  const [pending, start] = useTransition()
  const nameOf = (id: string | null) => agents.find((x) => x.id === id)?.name
  return (
    <ul className="grid gap-2">
      {accounts.map((acc) => {
        const mine = acc.agentId === agentId
        const other = !mine && acc.agentId ? nameOf(acc.agentId) : null
        return (
          <li key={acc.id}>
            <label className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md border border-border p-3 text-sm">
              <Checkbox
                checked={mine}
                disabled={pending}
                onCheckedChange={(v) =>
                  start(async () => {
                    const r = await assignAccount(acc.id, v === true ? agentId : null)
                    if (r.ok) toast.success(a.agentAssigned)
                    else toast.error(r.error)
                  })
                }
              />
              <ChannelBadge channel={acc.platform} className="size-5" />
              <span className="min-w-0 flex-1 basis-24 truncate font-medium">{handle(acc)}</span>
              <span className="ml-auto text-xs text-muted-foreground">
                {mine ? "" : other ? fmt(a.agentAccountOther, { name: other }) : a.agentAccountNone}
              </span>
            </label>
          </li>
        )
      })}
    </ul>
  )
}

/** On the Connect page: which agent answers this account. */
export function AccountAgentSelect({ accountId, agentId, agents }: { accountId: string; agentId: string | null; agents: { id: string; name: string }[] }) {
  const { t } = useT()
  const a = t.ai
  const [pending, start] = useTransition()
  const [value, setValue] = useState(agentId ?? "")
  return (
    <label className="flex items-center gap-2 text-xs text-muted-foreground">
      <BotIcon className="size-3.5" aria-hidden />
      {a.agentSelect}
      <select
        value={value}
        disabled={pending}
        onChange={(e) => {
          const next = e.target.value
          setValue(next)
          start(async () => {
            const r = await assignAccount(accountId, next || null)
            if (r.ok) toast.success(a.agentAssigned)
            else {
              setValue(agentId ?? "")
              toast.error(r.error)
            }
          })
        }}
        className={cn(selectCls, "text-foreground", !value && "text-warning")}
      >
        <option value="">{a.agentNoneOption}</option>
        {agents.map((ag) => (
          <option key={ag.id} value={ag.id}>
            {ag.name}
          </option>
        ))}
      </select>
    </label>
  )
}
