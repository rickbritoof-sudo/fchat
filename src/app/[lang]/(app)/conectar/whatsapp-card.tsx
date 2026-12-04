import { MessageCircleIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { getSetting } from "@/server/config"
import { getDb } from "@/server/db"
import { listAccounts } from "@/server/queries"
import { requireUser } from "@/server/session"
import { getT } from "@/server/i18n"
import { listWhatsAppNumbers } from "@/server/whatsapp/numbers"
import { linkWhatsAppNumberAction } from "./actions"

const selectCls = "h-9 rounded-md border bg-background px-2 text-sm"

export async function WhatsAppCard({ origin }: { origin: string }) {
  const user = await requireUser()
  const db = await getDb()
  const [numbers, accounts, verified, { t: all }] = await Promise.all([
    listWhatsAppNumbers(db, user.id),
    listAccounts(user.id),
    getSetting("whatsapp_webhook_verified_at"),
    getT(),
  ])
  const t = all.whatsapp
  return (
    <section aria-labelledby="whatsapp" className="grid content-start gap-3 rounded-lg bg-card p-4 shadow-card sm:p-5">
      <div className="flex flex-wrap items-center gap-3">
        <span className="grid size-9 shrink-0 place-items-center rounded-md bg-[#25d366] text-white">
          <MessageCircleIcon className="size-5" aria-hidden />
        </span>
        <span className="grid flex-1 gap-0.5">
          <h2 id="whatsapp" className="text-base font-semibold">
            {t.title}
          </h2>
          <span className="text-xs text-muted-foreground">{t.text}</span>
        </span>
        <span className="text-xs font-medium text-muted-foreground">
          {verified ? t.webhookOk : `${t.webhookPending}${origin}/api/webhooks/whatsapp`}
        </span>
      </div>
      {numbers.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t.noNumbers}</p>
      ) : (
        <ul className="grid gap-2">
          {numbers.map((n) => (
            <li key={n.phone_number_id} className="grid gap-2 rounded-md border p-3">
              <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                <span className="font-medium">{n.display_phone ? `+${n.display_phone}` : n.phone_number_id}</span>
                <span className="text-xs text-muted-foreground">
                  {n.events} {t.events}
                  {n.last_at ? ` · ${t.lastEvent}${new Date(n.last_at).toLocaleString()}` : ""}
                </span>
              </div>
              {n.account_id ? (
                <form action={linkWhatsAppNumberAction} className="flex flex-wrap items-center gap-2 text-sm">
                  <input type="hidden" name="phone" value={n.phone_number_id} />
                  <input type="hidden" name="unlink" value="1" />
                  <span>
                    {t.linkedTo} <strong>{n.account_username}</strong>
                  </span>
                  <Button type="submit" variant="outline" size="sm">
                    {t.unlink}
                  </Button>
                </form>
              ) : accounts.length === 0 ? (
                <p className="text-xs text-muted-foreground">{t.noAccounts}</p>
              ) : (
                <form action={linkWhatsAppNumberAction} className="flex flex-wrap items-center gap-2">
                  <input type="hidden" name="phone" value={n.phone_number_id} />
                  <select name="account" required defaultValue="" className={selectCls} aria-label={t.pickAccount}>
                    <option value="" disabled>
                      {t.pickAccount}
                    </option>
                    {accounts.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.username}
                      </option>
                    ))}
                  </select>
                  <Button type="submit" size="sm">
                    {t.link}
                  </Button>
                </form>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
