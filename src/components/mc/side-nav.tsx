"use client"

import Link from "next/link"
import { useState } from "react"
import {
  BotIcon,
  ChartColumnIcon,
  ChevronDownIcon,
  ImageIcon,
  FileTextIcon,
  HomeIcon,
  ImageIcon,
  InboxIcon,
  KanbanIcon,
  LinkIcon,
  LogOutIcon,
  MegaphoneIcon,
  MenuIcon,
  RefreshCwIcon,
  SettingsIcon,
  UsersIcon,
  WorkflowIcon,
} from "lucide-react"
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { useLocalPath, useT } from "@/components/i18n"
import { Logo } from "@/components/mc/logo"
import { cn } from "@/lib/utils"

type Item = { href: string; label: "navHome" | "navAutomations" | "navInbox" | "navAssistant" | "navContacts" | "navFunnel" | "navPanel" | "navAds" | "navPosts" | "navSettings" | "menuConnect"; icon: typeof HomeIcon }

/** Menu groups. New sections go in the group that matches the job: Posts will sit in "Grow", next to Ads. */
export const NAV_GROUPS: { label: "navGroupToday" | "navGroupSupport" | "navGroupSell" | "navGroupGrow" | "navGroupConnections"; items: Item[] }[] = [
  {
    label: "navGroupToday",
    items: [
      { href: "/", label: "navHome", icon: HomeIcon },
      { href: "/inbox", label: "navInbox", icon: InboxIcon },
    ],
  },
  {
    label: "navGroupSupport",
    items: [
      { href: "/atendente", label: "navAssistant", icon: BotIcon },
      { href: "/automations", label: "navAutomations", icon: WorkflowIcon },
    ],
  },
  {
    label: "navGroupSell",
    items: [
      { href: "/contacts", label: "navContacts", icon: UsersIcon },
      { href: "/funil", label: "navFunnel", icon: KanbanIcon },
    ],
  },
  {
    label: "navGroupGrow",
    items: [
      { href: "/posts", label: "navPosts", icon: ImageIcon },
      { href: "/anuncios", label: "navAds", icon: MegaphoneIcon },
      { href: "/painel", label: "navPanel", icon: ChartColumnIcon },
    ],
  },
  { label: "navGroupConnections", items: [{ href: "/conectar", label: "menuConnect", icon: LinkIcon }] },
]

const isActive = (href: string, path: string) => (href === "/" ? path === "/" : path === href || path.startsWith(`${href}/`))

function Badge({ n }: { n: number }) {
  const { t } = useT()
  if (!n) return null
  return (
    <span className="grid h-5 min-w-5 place-items-center rounded-pill bg-primary px-1.5 text-[0.6875rem] leading-none font-semibold text-primary-foreground">
      {n > 99 ? "99+" : n}
      <span className="sr-only">{t.common.unreadSr}</span>
    </span>
  )
}

export type TopNavProps = {
  /** The Instagram @username, or the person's name if they have not connected an account yet. */
  username: string
  picture?: string | null
  email: string
  unread: number
  logout: () => Promise<void>
  /** Only for the /design page: in the app it comes from the URL. */
  current?: string
}

export function SideNav({ username, picture, email, unread, logout, current }: TopNavProps) {
  const { t } = useT()
  const path = useLocalPath()
  const here = current ?? path
  const [open, setOpen] = useState(false)
  const close = () => setOpen(false)

  const links = (onNavigate?: () => void) => (
    <div className="grid gap-5">
      {NAV_GROUPS.map((g) => (
        <div key={g.label}>
          <p className="px-3 pb-1.5 text-[0.6875rem] font-semibold tracking-wide text-muted-foreground uppercase">{t.common[g.label]}</p>
          <ul className="grid gap-0.5">
            {g.items.map((item) => {
              const active = isActive(item.href, here)
              return (
                <li key={item.href}>
                  <Link
                    href={item.href}
                    onClick={onNavigate}
                    aria-current={active ? "page" : undefined}
                    className={cn(
                      "flex h-10 items-center gap-3 rounded-md px-3 text-sm font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground",
                      active && "bg-brand-subtle text-on-brand-subtle hover:bg-brand-subtle",
                    )}
                  >
                    <item.icon className={cn("size-4", active && "text-primary")} aria-hidden />
                    <span className="flex-1">{t.common[item.label]}</span>
                    {item.href === "/inbox" && <Badge n={unread} />}
                  </Link>
                </li>
              )
            })}
          </ul>
        </div>
      ))}
    </div>
  )

  const settings = (onNavigate?: () => void) => (
    <Link
      href="/settings"
      onClick={onNavigate}
      aria-current={isActive("/settings", here) ? "page" : undefined}
      className={cn(
        "flex h-10 items-center gap-3 rounded-md px-3 text-sm font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground",
        isActive("/settings", here) && "bg-brand-subtle text-on-brand-subtle hover:bg-brand-subtle",
      )}
    >
      <SettingsIcon className="size-4" aria-hidden />
      {t.common.navSettings}
    </Link>
  )

  const account = (
    <DropdownMenu>
      <DropdownMenuTrigger className="flex h-11 w-full items-center gap-2 rounded-md px-2 text-left hover:bg-muted aria-expanded:bg-muted">
        <Avatar size="sm" className="size-8">
          {picture && <AvatarImage src={picture} alt="" />}
          <AvatarFallback>{username.replace(/^@/, "").slice(0, 1).toUpperCase()}</AvatarFallback>
        </Avatar>
        <span className="min-w-0 flex-1 truncate text-sm font-semibold">{username}</span>
        <ChevronDownIcon className="size-4 text-muted-foreground" aria-hidden />
        <span className="sr-only">{t.common.accountMenu}</span>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" side="top" className="w-60">
        <DropdownMenuGroup>
          <DropdownMenuLabel>
            <span className="block truncate text-sm font-semibold text-foreground">{username}</span>
            <span className="block truncate text-xs font-normal">{email}</span>
          </DropdownMenuLabel>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuItem render={<Link href="/settings/actualizaciones" />}>
          <RefreshCwIcon aria-hidden /> {t.common.menuUpdates}
        </DropdownMenuItem>
        <DropdownMenuItem render={<Link href="/terminos" target="_blank" />}>
          <FileTextIcon aria-hidden /> {t.common.menuTerms}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={() => void logout()}>
          <LogOutIcon aria-hidden /> {t.common.logout}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )

  return (
    <>
      {/* Desktop: fixed side bar */}
      <aside className="sticky top-0 hidden h-svh w-[var(--tk-layout-sidebar)] shrink-0 flex-col border-r border-border/80 bg-card/80 backdrop-blur-md md:flex">
        <div className="flex h-[var(--tk-layout-header)] items-center px-5">
          <Link href="/" aria-label={t.common.goHome} className="rounded-sm">
            <Logo size="sm" />
          </Link>
        </div>
        <nav aria-label={t.common.navMain} className="flex-1 overflow-y-auto px-3 py-3">
          {links()}
        </nav>
        <div className="grid gap-1 border-t border-border/80 p-3">
          {settings()}
          {account}
        </div>
      </aside>

      {/* Mobile: top bar with a drawer */}
      <header className="sticky top-0 z-40 border-b border-border/80 bg-card/80 backdrop-blur-md md:hidden">
        <div className="flex h-[var(--tk-layout-header)] items-center gap-4 px-4">
          <Link href="/" aria-label={t.common.goHome} className="shrink-0 rounded-sm">
            <Logo size="sm" />
          </Link>
          <details open={open} onToggle={(e) => setOpen(e.currentTarget.open)} className="ml-auto">
            <summary className="relative grid size-10 cursor-pointer list-none place-items-center rounded-sm hover:bg-muted [&::-webkit-details-marker]:hidden">
              <MenuIcon className="size-5" aria-hidden />
              {unread > 0 && <span className="absolute top-1.5 right-1.5 size-2.5 rounded-pill bg-primary" aria-hidden />}
              <span className="sr-only">{t.common.menu}</span>
            </summary>
            <nav aria-label={t.common.navMain} className="absolute inset-x-0 top-full max-h-[calc(100svh-var(--tk-layout-header))] overflow-y-auto border-b border-border bg-card p-3 shadow-pop">
              {links(close)}
              <div className="mt-4 grid gap-1 border-t border-border pt-3">
                {settings(close)}
                {account}
              </div>
            </nav>
          </details>
        </div>
      </header>
    </>
  )
}
