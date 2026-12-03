// Picks the Meta client for each kind of connected account.

import { env } from "./env"
import { FB_WEBHOOK_FIELDS, httpFacebook, type Platform } from "./facebook"
import { httpInstagram, type InstagramClient } from "./instagram"

export const IG_WEBHOOK_FIELDS = ["comments", "messages", "messaging_postbacks"]

export function clientFor(platform: Platform | string | null | undefined): InstagramClient {
  return platform === "facebook" ? httpFacebook(env.apiVersion()) : httpInstagram(env.apiVersion())
}

export function webhookFieldsFor(platform: Platform | string | null | undefined): string[] {
  return platform === "facebook" ? FB_WEBHOOK_FIELDS : IG_WEBHOOK_FIELDS
}
