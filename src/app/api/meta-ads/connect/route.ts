import { connection, NextResponse, type NextRequest } from "next/server"
import { sign } from "@/server/crypto"
import { env } from "@/server/env"
import { fbApp, secrets } from "@/server/config"
import { ADS_SCOPES } from "@/server/meta-ads"

// Starts the Facebook login that lets Plugchat READ the owner's ad accounts (ads_read only).
// It uses the same Meta app as the Facebook connection. Apps that use Facebook Login for
// Business take the permission from a configuration: set META_ADS_CONFIG_ID to one with ads_read.
export async function GET(req: NextRequest) {
  await connection()
  const app = await fbApp().catch(() => null)
  if (!app) return NextResponse.redirect(new URL("/anuncios?error=config", req.url))
  const state = sign({ exp: Date.now() + 10 * 60_000, n: crypto.randomUUID() }, await secrets.session())
  const url = new URL(`https://www.facebook.com/${env.apiVersion()}/dialog/oauth`)
  url.searchParams.set("client_id", app.appId)
  url.searchParams.set("redirect_uri", `${env.publicUrl()}/api/meta-ads/callback`)
  url.searchParams.set("response_type", "code")
  url.searchParams.set("state", state)
  const configId = process.env.META_ADS_CONFIG_ID?.trim()
  if (configId) url.searchParams.set("config_id", configId)
  else url.searchParams.set("scope", ADS_SCOPES.join(","))
  const res = NextResponse.redirect(url)
  res.cookies.set("ads_oauth_state", state, { httpOnly: true, sameSite: "lax", secure: env.isProd, maxAge: 600, path: "/" })
  return res
}
