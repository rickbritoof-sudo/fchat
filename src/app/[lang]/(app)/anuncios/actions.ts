"use server"

import { refresh } from "next/cache"
import { getDb } from "@/server/db"
import { requireUser } from "@/server/session"
import { disconnectAds, linkAdAccount, saveAdsConfigId } from "@/server/meta-ads"
import { setPolicy } from "@/server/meta-ads-policy"

// Only Plugchat's own records change here (which connected account an ad account belongs to,
// or forgetting the login). Nothing is sent to Meta Ads.

export async function linkAction(form: FormData) {
  const user = await requireUser()
  const ad = String(form.get("adAccountId") ?? "").slice(0, 40)
  const ig = String(form.get("igAccountId") ?? "").slice(0, 40)
  await linkAdAccount(await getDb(), user.id, ad, ig || null)
  refresh()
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
