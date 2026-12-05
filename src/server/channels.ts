// Picks the Meta client for each kind of connected account.

import { env } from "./env"
import { FB_WEBHOOK_FIELDS, httpFacebook, type Platform } from "./facebook"
import { httpInstagram, type InstagramClient } from "./instagram"
import { threadsFeedClient } from "./threads"
import { IGFB_WEBHOOK_FIELDS, httpInstagramFb } from "./instagram-fb"
import { httpWhatsApp } from "./whatsapp/client"

export const IG_WEBHOOK_FIELDS = ["comments", "messages", "messaging_postbacks"]

export function clientFor(platform: Platform | string | null | undefined): InstagramClient {
  if (platform === "facebook") return httpFacebook(env.apiVersion())
  if (platform === "instagram_fb") return httpInstagramFb(env.apiVersion())
  if (platform === "whatsapp") return httpWhatsApp(env.apiVersion())
  return httpInstagram(env.apiVersion())
}

export function webhookFieldsFor(platform: Platform | string | null | undefined): string[] {
  if (platform === "facebook") return FB_WEBHOOK_FIELDS
  if (platform === "instagram_fb") return IGFB_WEBHOOK_FIELDS
  if (platform === "whatsapp") return []
  return IG_WEBHOOK_FIELDS
}

/** The client that lists published posts and their numbers for the feed (Threads has its own API). */
export function feedClientFor(platform: Platform | string | null | undefined): Pick<InstagramClient, "listMedia" | "mediaInsights"> {
  return platform === "threads" ? threadsFeedClient() : clientFor(platform)
}
