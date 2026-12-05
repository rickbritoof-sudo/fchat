import { NextResponse, type NextRequest } from "next/server"
import { getDb } from "@/server/db"
import { verify } from "@/server/crypto"
import { env } from "@/server/env"
import { secrets, threadsApp } from "@/server/config"
import { httpThreads } from "@/server/threads"
import { connectThreads } from "@/server/connect-threads"
import { SESSION_COOKIE, sessionUser } from "@/server/session"

// Threads comes back here with a code; the connection itself is in connect-threads.ts.
export async function GET(req: NextRequest) {
  const back = (q: string) => NextResponse.redirect(new URL(`/conectar?${q}`, req.url))
  const q = req.nextUrl.searchParams
  if (q.get("error")) return back("error=thdenied")
  const user = await sessionUser(req.cookies.get(SESSION_COOKIE)?.value)
  if (!user) return NextResponse.redirect(new URL("/login", req.url))
  const state = q.get("state")
  if (!state || state !== req.cookies.get("th_oauth_state")?.value || !verify(state, await secrets.session())) return back("error=state")
  const app = await threadsApp()
  if (!app) return back("error=thconfig")
  const r = await connectThreads({
    db: await getDb(),
    userId: user.id,
    client: httpThreads(),
    appId: app.appId,
    appSecret: app.appSecret,
    // Threads appends #_ to the code; it never reaches the server, but strip it if it did
    code: (q.get("code") ?? "").replace(/#_$/, ""),
    redirectUri: `${env.publicUrl()}/api/threads/callback`,
    encKey: await secrets.tokenEncKey(),
    log: (m, d) => console.log(m, d ?? ""),
  })
  const failed = r.ok ? "" : r.error === "taken" ? "error=thtaken" : `error=thexchange&step=${r.step ?? "code"}&detail=${encodeURIComponent(r.detail ?? "")}`
  const res = back(r.ok ? "connected=threads" : failed)
  res.cookies.delete("th_oauth_state")
  return res
}
