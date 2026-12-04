"use server"

import { refresh } from "next/cache"
import { getDb } from "@/server/db"
import { requireUser } from "@/server/session"
import { disconnectAds, linkAdAccount, saveAdsConfigId } from "@/server/meta-ads"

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
