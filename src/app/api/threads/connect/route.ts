import { connection, NextResponse, type NextRequest } from "next/server"
import { sign } from "@/server/crypto"
import { env } from "@/server/env"
import { secrets, threadsApp } from "@/server/config"
import { threadsAuthorizeUrl } from "@/server/threads"
import { SESSION_COOKIE, sessionUser } from "@/server/session"

// Starts the Threads login. The signed state keeps another site from completing the
// connection on your behalf.
export async function GET(req: NextRequest) {
  await connection()
  const user = await sessionUser(req.cookies.get(SESSION_COOKIE)?.value)
  if (!user) return NextResponse.redirect(new URL("/login", req.url))
  const app = await threadsApp().catch(() => null)
  if (!app) return NextResponse.redirect(new URL("/conectar?error=thconfig", req.url))
  const state = sign({ exp: Date.now() + 10 * 60_000, n: crypto.randomUUID() }, await secrets.session())
  const res = NextResponse.redirect(threadsAuthorizeUrl(app.appId, `${env.publicUrl()}/api/threads/callback`, state))
  res.cookies.set("th_oauth_state", state, { httpOnly: true, sameSite: "lax", secure: env.isProd, maxAge: 600, path: "/" })
  return res
}
