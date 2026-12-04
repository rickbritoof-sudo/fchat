import { after, NextResponse, type NextRequest } from "next/server"
import { getDb } from "@/server/db"
import { safeEqual, verifyMetaSignature } from "@/server/crypto"
import { fbApp, igApp, secrets, setSetting } from "@/server/config"
import { ingest, toIngestItems } from "@/server/engine/ingest"
import { bootstrap, isServerless, kick, runCycle } from "@/server/worker"
import { logWebhook } from "@/server/webhook-log"

// One address for Instagram and Facebook Pages.
// Meta's verification when the webhook is saved in its dashboard.
export async function GET(req: NextRequest) {
  const q = req.nextUrl.searchParams
  const ok = q.get("hub.mode") === "subscribe" && safeEqual(q.get("hub.verify_token")?.trim(), await secrets.webhookVerify())
  const challenge = q.get("hub.challenge")
  // the handshake Meta runs when the callback URL is saved in an app: shows in the log which app did it
  if (q.get("hub.mode")) await logWebhook(await getDb(), { signature: ok && challenge ? "verify:ok" : "verify:fail", note: "verification request" })
  if (!ok || !challenge) return new NextResponse("forbidden", { status: 403 })
  // so Connect your accounts marks the webhook step as done
  await setSetting("webhook_verified_at", new Date().toISOString()).catch(() => {})
  return new NextResponse(challenge, { status: 200, headers: { "content-type": "text/plain" } })
}

// Events. They are stored and 200 is returned right away; the worker processes them apart.
// On Vercel they are processed in the same function, after responding.
export async function POST(req: NextRequest) {
  const raw = await req.text() // the signature is computed over the raw body, before parsing
  // Instagram events are signed with the Instagram app secret and Facebook Page
  // events with the Meta app secret: either one is accepted.
  const [ig, fb] = await Promise.all([igApp().catch(() => null), fbApp().catch(() => null)])
  const sig = req.headers.get("x-hub-signature-256")
  const db = await getDb()
  const okIg = !!ig?.appSecret && verifyMetaSignature(raw, sig, ig.appSecret)
  const okFb = !okIg && !!fb?.appSecret && verifyMetaSignature(raw, sig, fb.appSecret)
  if (!okIg && !okFb) {
    await logWebhook(db, { signature: sig ? "bad" : "missing", note: `body ${raw.length} bytes` })
    return new NextResponse("bad signature", { status: 403 })
  }
  let body: unknown
  try {
    body = JSON.parse(raw)
  } catch {
    await logWebhook(db, { signature: okIg ? "ok:instagram" : "ok:facebook", note: "bad json" })
    return new NextResponse("bad json", { status: 400 })
  }
  const items = toIngestItems(body)
  const inserted = await ingest(db, items)
  await logWebhook(db, {
    signature: okIg ? "ok:instagram" : "ok:facebook",
    object: typeof (body as { object?: unknown })?.object === "string" ? (body as { object: string }).object : undefined,
    items,
    inserted,
    note: items.length ? undefined : "no usable events in the payload",
  })
  if (inserted) {
    if (isServerless()) {
      after(async () => {
        await bootstrap()
        await runCycle().catch((e) => console.log("[webhook] cycle failed", String(e)))
      })
    } else kick()
  }
  return new NextResponse("EVENT_RECEIVED", { status: 200 })
}
