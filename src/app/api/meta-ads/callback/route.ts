import { NextResponse, type NextRequest } from "next/server"
import { getDb } from "@/server/db"
import { verify } from "@/server/crypto"
import { env } from "@/server/env"
import { secrets } from "@/server/config"
import { httpFacebook } from "@/server/facebook"
import { AdsError, adsApp, discoverAdAccounts, httpAds, saveConnectDetail, saveConnection } from "@/server/meta-ads"
import { SESSION_COOKIE, sessionUser } from "@/server/session"

/** A long-lived user token lasts about 60 days; after that the owner connects again. */
const ADS_TOKEN_SECONDS = 60 * 86400

// Facebook comes back here: code → user token → 60-day token → the ad accounts it can
// read → stored (token encrypted). Read only: nothing is changed in Ads.
export async function GET(req: NextRequest) {
  const back = (q: string) => NextResponse.redirect(new URL(`/anuncios?${q}`, req.url))
  const q = req.nextUrl.searchParams
  if (q.get("error")) return back("error=denied")
  const user = await sessionUser(req.cookies.get(SESSION_COOKIE)?.value)
  if (!user) return NextResponse.redirect(new URL("/login", req.url))
  const state = q.get("state")
  if (!state || state !== req.cookies.get("ads_oauth_state")?.value || !verify(state, await secrets.session())) return back("error=state")
  const app = await adsApp()
  if (!app) return back("error=config")
  try {
    const tokenUrl = new URL(`https://graph.facebook.com/${env.apiVersion()}/oauth/access_token`)
    tokenUrl.searchParams.set("client_id", app.appId)
    tokenUrl.searchParams.set("client_secret", app.appSecret)
    tokenUrl.searchParams.set("redirect_uri", `${env.publicUrl()}/api/meta-ads/callback`)
    tokenUrl.searchParams.set("code", q.get("code") ?? "")
    const short = (await (await fetch(tokenUrl, { signal: AbortSignal.timeout(20_000) })).json()) as { access_token?: string }
    if (!short.access_token) return back("error=exchange")
    const token = await httpFacebook(env.apiVersion()).longLivedUserToken(app.appId, app.appSecret, short.access_token)
    const r = await discoverAdAccounts(httpAds(env.apiVersion()), app, token)
    if (!r.ok) {
      // what Meta answered stays on the page (no token in it), so the owner sees what to fix
      await saveConnectDetail(r.detail)
      console.log("[meta-ads] connection refused", r.detail.step, r.detail.code, r.detail.message, r.detail.granted.join(","))
      return back(`error=${r.error}`)
    }
    await saveConnectDetail(null)
    await saveConnection(await getDb(), await secrets.tokenEncKey(), user.id, token, ADS_TOKEN_SECONDS, r.name, r.accounts, r.scopes)
    const res = back("connected=1")
    res.cookies.delete("ads_oauth_state")
    return res
  } catch (e) {
    console.log("[meta-ads] connection failed", e instanceof AdsError ? `${e.code} ${e.message}` : String(e))
    return back(e instanceof AdsError && e.kind === "permission" ? "error=permission" : "error=exchange")
  }
}
