import { NextResponse, type NextRequest } from "next/server"
import { getDb } from "@/server/db"
import { safeEqual, verifyMetaSignature } from "@/server/crypto"
import { secrets, threadsApp } from "@/server/config"
import { logWebhook } from "@/server/webhook-log"
import { ingestThreadsWebhook } from "@/server/threads-replies"

// Threads webhook ("replies" field, topic "Moderate"). Callback URL: https://<your-domain>/api/webhooks/threads
// It uses the same Verify token as the other webhooks. The signature is the Threads app secret.

export async function GET(req: NextRequest) {
  const q = req.nextUrl.searchParams
  const ok = q.get("hub.mode") === "subscribe" && safeEqual(q.get("hub.verify_token")?.trim(), await secrets.webhookVerify())
  const challenge = q.get("hub.challenge")
  if (!ok || !challenge) return new NextResponse("forbidden", { status: 403 })
  return new NextResponse(challenge, { status: 200, headers: { "content-type": "text/plain" } })
}

export async function POST(req: NextRequest) {
  const raw = await req.text() // the signature covers the raw body
  const sig = req.headers.get("x-hub-signature-256")
  const db = await getDb()
  const app = await threadsApp().catch(() => null)
  if (!app || !verifyMetaSignature(raw, sig, app.appSecret)) {
    await logWebhook(db, { signature: sig ? "bad" : "missing", note: `threads body ${raw.length} bytes` })
    return new NextResponse("bad signature", { status: 403 })
  }
  let body: unknown
  try {
    body = JSON.parse(raw)
  } catch {
    return new NextResponse("bad json", { status: 400 })
  }
  const r = await ingestThreadsWebhook(db, body)
  await logWebhook(db, { signature: "ok:threads", inserted: r.stored, note: `threads: ${r.items} reply event(s)` })
  return new NextResponse("EVENT_RECEIVED", { status: 200 })
}
