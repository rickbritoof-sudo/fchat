// WhatsApp Cloud API client, shaped like InstagramClient so the AI, inbox, follow-ups and
// the Coordinator send through the same code. The token is the system user's token kept
// in WHATSAPP_ACCESS_TOKEN (Vercel); the one stored with the account is the fallback.

import { IgError, type IgMessage, type IgRecipient, type InstagramClient } from "../instagram"

const unsupported = (what: string) => async (): Promise<never> => {
  throw new IgError(`${what} is not available on WhatsApp`, 400)
}

/** What the Graph API wants in the body of POST /{phone_number_id}/messages. */
export function toWhatsAppPayload(to: string, m: IgMessage): Record<string, unknown> {
  const base = { messaging_product: "whatsapp", recipient_type: "individual", to }
  if ("text" in m) return { ...base, type: "text", text: { body: m.text.slice(0, 4096), preview_url: true } }
  const p = m.attachment.payload
  const links = p.buttons.filter((b): b is { type: "web_url"; title: string; url: string } => b.type === "web_url")
  const first = links[0]
  // one link button is shown as a real button; extra links go in the text
  if (first) {
    const extra = links.slice(1).map((b) => `${b.title}: ${b.url}`)
    const body = [p.text, ...extra].join("\n\n").slice(0, 1024)
    return {
      ...base,
      type: "interactive",
      interactive: { type: "cta_url", body: { text: body }, action: { name: "cta_url", parameters: { display_text: first.title.slice(0, 20), url: first.url } } },
    }
  }
  // postback buttons become reply buttons (up to 3)
  const replies = p.buttons.filter((b) => b.type === "postback").slice(0, 3)
  return {
    ...base,
    type: "interactive",
    interactive: {
      type: "button",
      body: { text: p.text.slice(0, 1024) },
      action: { buttons: replies.map((b) => ({ type: "reply", reply: { id: (b as { payload: string }).payload.slice(0, 256), title: b.title.slice(0, 20) } })) },
    },
  }
}

export function httpWhatsApp(apiVersion: string, fetchImpl: typeof fetch = fetch): InstagramClient {
  const base = `https://graph.facebook.com/${apiVersion}`
  return {
    async sendMessage(token: string, phoneNumberId: string, recipient: IgRecipient, message: IgMessage) {
      if (!("id" in recipient)) throw new IgError("WhatsApp has no private replies to comments", 400)
      const t = process.env.WHATSAPP_ACCESS_TOKEN?.trim() || token
      const res = await fetchImpl(`${base}/${phoneNumberId}/messages`, {
        method: "POST",
        headers: { authorization: `Bearer ${t}`, "content-type": "application/json" },
        body: JSON.stringify(toWhatsAppPayload(recipient.id, message)),
        signal: AbortSignal.timeout(20_000),
      })
      const j = (await res.json().catch(() => ({}))) as { messages?: { id?: string }[]; error?: { message?: string; code?: number } }
      if (!res.ok || j.error) throw new IgError(j.error?.message ?? `HTTP ${res.status}`, res.status, j.error?.code, j)
      return { message_id: j.messages?.[0]?.id ?? "" }
    },
    replyToComment: unsupported("Replying to comments"),
    getProfile: async () => ({}),
    getMedia: unsupported("Media"),
    listMedia: async () => ({ data: [] }),
    getMe: unsupported("getMe"),
    subscribe: async () => {},
    refreshToken: unsupported("Token renewal"),
  }
}
