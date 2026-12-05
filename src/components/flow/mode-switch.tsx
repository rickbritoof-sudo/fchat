import Link from "next/link"
import type { Messages } from "@/lib/i18n"

/** Choose how to edit an automation: the form (wizard) or the visual editor. */
export function ModeSwitch({
  id,
  current,
  t,
  hrefs,
}: {
  id?: string
  current: "form" | "visual"
  t: Messages["flow"]
  hrefs?: { form: string; visual: string }
}) {
  const item = (mode: "form" | "visual", label: string, href: string) =>
    current === mode ? (
      <span aria-current="page" className="rounded-full bg-card px-3 py-1 shadow-card">
        {label}
      </span>
    ) : (
      <Link href={href} className="rounded-full px-3 py-1 text-muted-foreground hover:text-foreground">
        {label}
      </Link>
    )
  return (
    <div role="group" aria-label={t.modeLabel} className="flex w-fit rounded-full bg-muted p-1 text-sm font-medium">
      {item("form", t.modeForm, hrefs?.form ?? `/automations/${id}/edit`)}
      {item("visual", t.modeVisual, hrefs?.visual ?? `/automations/${id}/flow`)}
    </div>
  )
}
