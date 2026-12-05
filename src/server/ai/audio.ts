// Voice messages: the audio is downloaded from Meta's CDN and turned into text by a
// speech-to-text model on OpenRouter. Transcription is paid (cents per hour of audio),
// so with a key that has no credits it fails and the AI asks the person to write.

import type { Db } from "../db"
import { AUDIO_MODEL, type AiClient } from "./openrouter"
import { getApiKey, getAiSettings, monthSpend, recordUsage } from "./settings"

export const MAX_AUDIO_BYTES = 15 * 1024 * 1024

/** What the AI sends when it cannot listen to a voice message. */
export const AUDIO_ASK_TEXT = "Recebi seu áudio! 😊 Consegue me escrever em texto? Assim te respondo certinho."

/** Only Meta's own CDNs: the address comes in the webhook and must not reach anything else. */
export function metaMediaUrl(raw: string): URL | null {
  try {
    const u = new URL(raw)
    if (u.protocol !== "https:" || u.username || u.password || u.port) return null
    const ok = ["fbsbx.com", "fbcdn.net", "cdninstagram.com", "facebook.com", "instagram.com"].some(
      (d) => u.hostname === d || u.hostname.endsWith(`.${d}`),
    )
    return ok ? u : null
  } catch {
    return null
  }
}

export function audioFormat(contentType: string | null, url: string): string {
  const t = (contentType ?? "").toLowerCase()
  if (t.includes("mpeg") || /\.mp3(\?|$)/.test(url)) return "mp3"
  if (t.includes("ogg") || t.includes("opus")) return "ogg"
  if (t.includes("wav")) return "wav"
  if (t.includes("webm")) return "webm"
  if (t.includes("aac")) return "aac"
  return "m4a" // Instagram and Messenger send mp4/aac
}

/** The text said in the voice message, or null when it cannot be had (no credits, too big, error). */
export async function transcribeVoice(
  deps: { db: Db; ai: AiClient; encKey: string; now?: () => Date; fetchImpl?: typeof fetch; log?: (m: string, d?: unknown) => void },
  opts: { userId: string; agentId: string; contactId: string; url: string },
): Promise<string | null> {
  const { db, ai } = deps
  if (!ai.transcribe) return null
  const url = metaMediaUrl(opts.url)
  if (!url) return null
  try {
    // speech to text is OpenRouter only (Whisper), whatever provider answers the chats
    const apiKey = await getApiKey(db, opts.userId, deps.encKey, "openrouter")
    if (!apiKey) return null
    const s = await getAiSettings(db, opts.userId, opts.agentId)
    if (s.monthlyBudgetUsd > 0 && (await monthSpend(db, opts.userId, deps.now?.())) >= s.monthlyBudgetUsd) return null
    const res = await (deps.fetchImpl ?? fetch)(url, { redirect: "error", signal: AbortSignal.timeout(20_000) })
    if (!res.ok) return null
    const len = Number(res.headers.get("content-length") ?? 0)
    if (len > MAX_AUDIO_BYTES) return null
    const buf = Buffer.from(await res.arrayBuffer())
    if (!buf.length || buf.length > MAX_AUDIO_BYTES) return null
    const r = await ai.transcribe({ apiKey, model: AUDIO_MODEL, data: buf.toString("base64"), format: audioFormat(res.headers.get("content-type"), url.pathname) })
    await recordUsage(db, {
      userId: opts.userId,
      agentId: opts.agentId,
      contactId: opts.contactId,
      source: "audio",
      model: AUDIO_MODEL,
      promptTokens: 0,
      completionTokens: 0,
      costUsd: r.costUsd,
    })
    return r.text.trim().slice(0, 2000) || null
  } catch (e) {
    deps.log?.("audio transcription failed", { contact: opts.contactId, error: String(e) })
    return null
  }
}

/** Keeps the transcript in the stored voice message, for the inbox and the history. */
export async function saveTranscript(db: Db, contactId: string, transcript: string) {
  await db.query(
    `update messages set body = jsonb_set(coalesce(body, '{}'::jsonb), '{transcript}', to_jsonb($2::text))
     where id = (select id from messages where contact_id = $1 and direction = 'in' and kind = 'media' order by created_at desc limit 1)`,
    [contactId, transcript],
  )
}
