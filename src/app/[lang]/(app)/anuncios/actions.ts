"use server"

import { refresh } from "next/cache"
import { getDb } from "@/server/db"
import { requireUser } from "@/server/session"
import { disconnectAds, saveAdsConfigId } from "@/server/meta-ads"
import { linkAdAccountLogged, setPolicy } from "@/server/meta-ads-policy"
import { redirect } from "next/navigation"
import { decideAction } from "@/server/meta-ads-manage"
import { httpAds } from "@/server/meta-ads"
import { secrets } from "@/server/config"
import { env } from "@/server/env"

// Plugchat's own records change here (which connected account an ad account belongs to, the
// owner's rules, forgetting the login). The only call to Meta Ads is the owner approving a change
// the Coordinator asked for, after the caps are checked again.

export async function linkAction(form: FormData) {
  const user = await requireUser()
  const ad = String(form.get("adAccountId") ?? "").slice(0, 40)
  const ig = String(form.get("igAccountId") ?? "").slice(0, 40)
  const r = await linkAdAccountLogged(await getDb(), user.id, ad, ig || null, { requestedBy: "owner" })
  // back on the same ad account, with a message: the choice must visibly stick
  redirect(`/anuncios?ad=${encodeURIComponent(ad)}&linked=${r.ok ? "1" : "0"}`)
}

export async function disconnectAction() {
  const user = await requireUser()
  await disconnectAds(await getDb(), user.id)
  refresh()
}

/** The Login for Business configuration ID (with ads_read). Not a secret. */
export async function saveConfigAction(form: FormData) {
  await requireUser()
  await saveAdsConfigId(String(form.get("configId") ?? "").slice(0, 40))
  refresh()
}

/** How far the Coordinator may go in this ad account, and the caps. Owner only. */
export async function savePolicyAction(form: FormData) {
  const user = await requireUser()
  const n = (k: string) => Number(String(form.get(k) ?? "").replace(",", "."))
  await setPolicy(await getDb(), user.id, String(form.get("adAccountId") ?? "").slice(0, 40), {
    autonomy: String(form.get("autonomy") ?? ""),
    dailyCap: n("dailyCap"),
    monthlyCap: n("monthlyCap"),
  })
  refresh()
}

/** The owner's answer to a change the Coordinator asked for. Approval re-checks the caps. */
export async function decideAdAction(form: FormData) {
  const user = await requireUser()
  const approve = form.get("decision") === "approve"
  await decideAction(
    { db: await getDb(), encKey: await secrets.tokenEncKey(), ads: httpAds(env.apiVersion()) },
    user.id,
    String(form.get("actionId") ?? "").slice(0, 40),
    approve,
  )
  refresh()
}
