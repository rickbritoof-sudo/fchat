import { connection, NextResponse, type NextRequest } from "next/server"
import { sign } from "@/server/crypto"
import { env } from "@/server/env"
import { secrets } from "@/server/config"
import { ADS_SCOPES, adsApp } from "@/server/meta-ads"

// Starts the Facebook login for the owner's ad accounts (ads_read, and ads_management so the
// Coordinator can create things paused; spending follows the owner's rules in meta-ads-policy.ts).
// It uses the same Meta app as the Facebook (or unified Instagram) connection. Apps on Facebook
// Login for Business take the permission from a configuration with ads_read (see adsApp).
export async function GET(req: NextRequest) {
  await connection()
  const app = await adsApp()
  if (!app) return NextResponse.redirect(new URL("/anuncios?error=config", req.url))
  if (app.needsConfig) return NextResponse.redirect(new URL("/anuncios?error=adsconfig", req.url))
  const state = sign({ exp: Date.now() + 10 * 60_000, n: crypto.randomUUID() }, await secrets.session())
  const url = new URL(`https://www.facebook.com/${env.apiVersion()}/dialog/oauth`)
  url.searchParams.set("client_id", app.appId)
  url.searchParams.set("redirect_uri", `${env.publicUrl()}/api/meta-ads/callback`)
  url.searchParams.set("response_type", "code")
  url.searchParams.set("state", state)
  if (app.configId) url.searchParams.set("config_id", app.configId)
  else url.searchParams.set("scope", ADS_SCOPES.join(","))
  const res = NextResponse.redirect(url)
  res.cookies.set("ads_oauth_state", state, { httpOnly: true, sameSite: "lax", secure: env.isProd, maxAge: 600, path: "/" })
  return res
}
