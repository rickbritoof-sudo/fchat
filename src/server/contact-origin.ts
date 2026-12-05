// Where a contact came from (CRM step 1, migration 0019). First touch wins: these fields are
// only filled while empty, so a person who comes back through another channel keeps the
// origin of their first contact. Contacts belong to one connected account, so the origin
// is per account too.

import type { Db } from "./db"
import { matchesKeyword } from "@/lib/keywords"
import { ensureDeal } from "./crm"

export const SOURCE_CHANNELS = [
  "instagram_comment",
  "instagram_dm",
  "instagram_story",
  "facebook_comment",
  "facebook_dm",
  "whatsapp",
  "threads",
  "manual",
] as const
export type SourceChannel = (typeof SOURCE_CHANNELS)[number]

export function isSourceChannel(v: unknown): v is SourceChannel {
  return typeof v === "string" && (SOURCE_CHANNELS as readonly string[]).includes(v)
}

/** The channel of a touch on an account. Facebook Pages have no stories in the Plugchat. */
export function channelFor(platform: string, touch: "comment" | "dm" | "story"): SourceChannel {
  if (platform === "whatsapp") return "whatsapp"
  if (platform === "facebook") return touch === "comment" ? "facebook_comment" : "facebook_dm"
  return touch === "comment" ? "instagram_comment" : touch === "story" ? "instagram_story" : "instagram_dm"
}

/** The first of the keywords that the text contains, as the team wrote it. */
export function matchedKeyword(keywords: readonly string[], text: string): string | null {
  return keywords.find((k) => k.trim() && matchesKeyword(text, k))?.trim().slice(0, 100) ?? null
}

/** Records the first touch. Does nothing to a contact that already has an origin. */
export async function recordOrigin(
  db: Db,
  contactId: string,
  o: { channel: SourceChannel; postId?: string | null; keyword?: string | null },
) {
  await db.query(
    `update contacts set
       source_post_id = case when source_channel is null then $3 else source_post_id end,
       source_keyword = case when source_channel is null then $4 else source_keyword end,
       source_channel = coalesce(source_channel, $2),
       first_message_at = coalesce(first_message_at, now())
     where id = $1 and (source_channel is null or first_message_at is null)`,
    [contactId, o.channel, o.postId ?? null, o.keyword ?? null],
  )
  // the first touch also opens the contact's card in the account's funnel (CRM step 2);
  // the funnel never gets in the way of the automations
  await ensureDeal(db, contactId).catch(() => null)
}

/**
 * A keyword the AI answered in a DM: it becomes the origin keyword only when it came in the
 * person's first message (that is what brought them), never later in the conversation.
 */
export async function recordDmKeyword(db: Db, contactId: string, keyword: string | null) {
  if (!keyword) return
  await db.query(
    `update contacts set source_keyword = $2
     where id = $1 and source_keyword is null
       and source_channel in ('instagram_dm','instagram_story','facebook_dm')
       and (select count(*) from messages where contact_id = $1 and direction = 'in') <= 1`,
    [contactId, keyword.slice(0, 100)],
  )
}
