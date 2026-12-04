import { NextResponse, type NextRequest } from "next/server"
import { getDb } from "@/server/db"
import { safeEqual, verifyMetaSignature } from "@/server/crypto"
import { fbApp, igApp, secrets, setSetting } from "@/server/config"
import { logWebhook } from "@/server/webhook-log"
import { isWhatsAppBody, storeWaEvents, toWaItems } from "@/server/whatsapp/webhook"

// WhatsApp Cloud API webhook. Callback URL: https://<your-domain>/api/webhooks/whatsapp
// It uses the same Verify token as the Instagram/Facebook webhook.

// Meta's check when the callback URL is saved in WhatsApp > Configuration.
export async function GET(req: NextRequest) {
  const q = req.nextUrl.searchParams
  const ok = q.get("hub.mode") === "subscribe" && safeEqual(q.get("hub.verify_token")?.trim(), await secrets.webhookVerify())
  const challenge = q.get("hub.challenge")
  if (q.get("hub.mode")) await logWebhook(await getDb(), { signature: ok && challenge ? "verify:ok" : "verify:fail", note: "whatsapp verification request" })
  if (!ok || !challenge) return new NextResponse("forbidden", { status: 403 })
  await setSetting("whatsapp_webhook_verified_at", new Date().toISOString()).catch(() => {})
  return new NextResponse(challenge, { status: 200, headers: { "content-type": "text/plain" } })
}

// The signature is the Meta app secret of the app that owns the WhatsApp product:
// WHATSAPP_APP_SECRET, or the app already saved for Facebook or Instagram.
async function appSecrets(): Promise<string[]> {
  const [fb, ig] = await Promise.all([fbApp().catch(() => null), igApp().catch(() => null)])
  return [process.env.WHATSAPP_APP_SECRET?.trim(), fb?.appSecret, ig?.appSecret].filter((s): s is string => !!s)
}

export async function POST(req: NextRequest) {
  const raw = await req.text() // the signature covers the raw body
  const sig = req.headers.get("x-hub-signature-256")
  const db = await getDb()
  if (!(await appSecrets()).some((s) => verifyMetaSignature(raw, sig, s))) {
    await logWebhook(db, { signature: sig ? "bad" : "missing", note: `whatsapp body ${raw.length} bytes` })
    return new NextResponse("bad signature", { status: 403 })
  }
  let body: unknown
  try {
    body = JSON.parse(raw)
  } catch {
    await logWebhook(db, { signature: "ok:whatsapp", note: "bad json" })
    return new NextResponse("bad json", { status: 400 })
  }
  const items = toWaItems(body)
  const inserted = isWhatsAppBody(body) ? await storeWaEvents(db, items) : 0
  await logWebhook(db, {
    signature: "ok:whatsapp",
    object: typeof (body as { object?: unknown })?.object === "string" ? (body as { object: string }).object : undefined,
    inserted,
    note: items.length ? `whatsapp: ${items.length} event(s)` : "no usable events in the payload",
  })
  return new NextResponse("EVENT_RECEIVED", { status: 200 })
}
