import { connection, NextResponse, type NextRequest } from "next/server"
import { sign } from "@/server/crypto"
import { env } from "@/server/env"
import { fbApp, secrets } from "@/server/config"
import { FB_SCOPES } from "@/server/facebook"

// Starts the Facebook Login that gives access to the Pages you manage. The signed
// state keeps another site from completing the connection on your behalf.
export async function GET(req: NextRequest) {
  await connection()
  const app = await fbApp().catch(() => null)
  if (!app) return NextResponse.redirect(new URL("/conectar?error=fbconfig", req.url))
  const state = sign({ exp: Date.now() + 10 * 60_000, n: crypto.randomUUID() }, await secrets.session())
  const url = new URL(`https://www.facebook.com/${env.apiVersion()}/dialog/oauth`)
  url.searchParams.set("client_id", app.appId)
  url.searchParams.set("redirect_uri", `${env.publicUrl()}/api/facebook/callback`)
  url.searchParams.set("response_type", "code")
  url.searchParams.set("state", state)
  // Facebook Login for Business takes the permissions from a configuration; the classic login, from scope
  if (app.configId) url.searchParams.set("config_id", app.configId)
  else url.searchParams.set("scope", FB_SCOPES.join(","))
  const res = NextResponse.redirect(url)
  res.cookies.set("fb_oauth_state", state, { httpOnly: true, sameSite: "lax", secure: env.isProd, maxAge: 600, path: "/" })
  return res
}
