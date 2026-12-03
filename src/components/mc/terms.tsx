import type { Locale } from "@/lib/i18n/locale"
import { TERMS } from "@/lib/terms"
import { cn } from "@/lib/utils"

// The license asks to keep the notice: this says where the code comes from.
const ORIGIN: Record<Locale, string> = {
  en: "Plugchat is based on FChat by paidbyfacu, distributed under the MIT license with the Commons Clause condition.",
  es: "Plugchat se basa en FChat, de paidbyfacu, distribuido con la licencia MIT junto con la condición Commons Clause.",
  pt: "O Plugchat é baseado no FChat, de paidbyfacu, distribuído com a licença MIT junto com a condição Commons Clause.",
}

/** Full text of the terms, numbered, in the page language. */
export function TermsBody({ locale, className }: { locale: Locale; className?: string }) {
  const terms = TERMS[locale]
  return (
    <div className={cn("grid gap-5", className)}>
      <p className="text-xs text-muted-foreground">
        {terms.updated} {terms.date}
      </p>
      {terms.sections.map((s, i) => (
        <section key={s.title} className="grid gap-1.5">
          <h2 className="text-sm font-semibold">
            {i + 1}. {s.title}
          </h2>
          {s.body.map((p) => (
            <p key={p.slice(0, 40)} className="text-sm leading-relaxed text-muted-foreground">
              {p}
            </p>
          ))}
        </section>
      ))}
      <p className="border-t pt-3 text-xs text-muted-foreground">{ORIGIN[locale]}</p>
    </div>
  )
}
