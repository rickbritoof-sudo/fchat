import { NextResponse, type NextRequest } from "next/server"
import { getDb } from "@/server/db"
import { encrypt, verify } from "@/server/crypto"
import { env } from "@/server/env"
import { fbApp, secrets } from "@/server/config"
import { FB_SCOPES, FB_TOKEN_SECONDS, FB_WEBHOOK_FIELDS, httpFacebook } from "@/server/facebook"
import { SESSION_COOKIE, sessionUser } from "@/server/session"
import { seedDefaultAutomation } from "@/server/bootstrap"

// Facebook comes back here with a code: code → user token → 60-day user token →
// the Pages it manages, each with its own Page token that does not expire → stored
// encrypted → each Page is subscribed to comments and Messenger.
export async function GET(req: NextRequest) {
  const back = (q: string) => NextResponse.redirect(new URL(`/conectar?${q}`, req.url))
  const q = req.nextUrl.searchParams
  if (q.get("error")) return back("error=fbdenied")

  const user = await sessionUser(req.cookies.get(SESSION_COOKIE)?.value)
  if (!user) return NextResponse.redirect(new URL("/login", req.url))
  const state = q.get("state")
  if (!state || state !== req.cookies.get("fb_oauth_state")?.value || !verify(state, await secrets.session())) return back("error=state")

  const app = await fbApp()
  if (!app) return back("error=fbconfig")
  try {
    const tokenUrl = new URL(`https://graph.facebook.com/${env.apiVersion()}/oauth/access_token`)
    tokenUrl.searchParams.set("client_id", app.appId)
    tokenUrl.searchParams.set("client_secret", app.appSecret)
    tokenUrl.searchParams.set("redirect_uri", `${env.publicUrl()}/api/facebook/callback`)
    tokenUrl.searchParams.set("code", q.get("code") ?? "")
    const short = (await (await fetch(tokenUrl, { signal: AbortSignal.timeout(20_000) })).json()) as { access_token?: string }
    if (!short.access_token) return back("error=fbexchange")

    const fb = httpFacebook(env.apiVersion())
    const longUser = await fb.longLivedUserToken(app.appId, app.appSecret, short.access_token)
    const pages = await fb.listPages(longUser)
    if (!pages.length) return back("error=fbnopages")

    // what the person really granted (the permissions can be unticked): the panel only publishes with it
    const granted = await fb.grantedPermissions(longUser).catch(() => FB_SCOPES.filter((x) => x !== "pages_manage_posts"))

    const db = await getDb()
    const key = await secrets.tokenEncKey()
    let subscribed = 0
    for (const p of pages) {
      await db.query(
        `insert into ig_accounts (user_id, ig_user_id, username, profile_pic_url, access_token_enc, token_expires_at, scopes, status, platform)
         values ($1, $2, $3, $4, $5, now() + make_interval(secs => $6), $7, 'ok', 'facebook')
         on conflict (ig_user_id) do update set
           username = excluded.username, profile_pic_url = excluded.profile_pic_url,
           access_token_enc = excluded.access_token_enc, token_expires_at = excluded.token_expires_at,
           scopes = excluded.scopes, status = 'ok'
         where ig_accounts.user_id = excluded.user_id and ig_accounts.platform = 'facebook'`,
        [user.id, p.id, p.name, p.picture?.data?.url ?? null, encrypt(p.access_token, key), FB_TOKEN_SECONDS, granted],
      )
      try {
        await fb.subscribe(p.access_token, p.id, FB_WEBHOOK_FIELDS)
        await db.query(`update ig_accounts set webhooks_subscribed = true where ig_user_id = $1`, [p.id])
        subscribed++
      } catch (e) {
        console.log("[facebook] could not subscribe the Page to webhooks", p.id, String(e))
      }
    }
    await seedDefaultAutomation(db)
    const res = back(subscribed ? "connected=facebook" : "error=fbsubscribe")
    res.cookies.delete("fb_oauth_state")
    return res
  } catch (e) {
    console.log("[facebook] connection failed", String(e))
    return back("error=fbexchange")
  }
}
