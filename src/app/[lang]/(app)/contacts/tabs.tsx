import Link from "next/link"
import { cn } from "@/lib/utils"
import { getT } from "@/server/i18n"

/** Contacts tabs: the list, and the tags and fields the AI fills. */
export async function ContactTabs({ current }: { current: string }) {
  const t = (await getT()).t.contacts
  const TABS = [
    { href: "/contacts", label: t.tabList },
    { href: "/contacts/etiquetas", label: t.tabTags },
  ]
  return (
    <nav aria-label={t.tabsLabel} className="flex gap-1 overflow-x-auto border-b border-border">
      {TABS.map((tab) => {
        const active = tab.href === current
        return (
          <Link
            key={tab.href}
            href={tab.href}
            aria-current={active ? "page" : undefined}
            className={cn(
              "relative flex shrink-0 items-center gap-1.5 px-3 pt-1 pb-2.5 text-sm font-medium text-muted-foreground hover:text-foreground",
              active && "text-foreground after:absolute after:inset-x-2 after:-bottom-px after:h-0.5 after:rounded-pill after:bg-primary",
            )}
          >
            {tab.label}
          </Link>
        )
      })}
    </nav>
  )
}
