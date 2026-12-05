import type { Locale } from "./locale"
import { common } from "./messages/common"
import { settings } from "./messages/settings"
import { home } from "./messages/home"
import { automations, wizard } from "./messages/automations"
import { conectar } from "./messages/conectar"
import { facebook } from "./messages/facebook"
import { contacts } from "./messages/contacts"
import { inbox } from "./messages/inbox"
import { auth } from "./messages/auth"
import { legal } from "./messages/legal"
import { ui } from "./messages/ui"
import { ai } from "./messages/ai"
import { crm } from "./messages/crm"
import { panel } from "./messages/panel"
import { ads } from "./messages/ads"
import { whatsapp } from "./messages/whatsapp"
import { threads } from "./messages/threads"
import { posts } from "./messages/posts"
import { flow } from "./messages/flow"
import { email } from "./messages/email"

/**
 * Every dashboard text, by namespace. Each namespace has the same keys in "es" and "en",
 * which defineMessages checks. New texts always go in both languages.
 */
const namespaces = { common, settings, home, automations, wizard, conectar, facebook, contacts, inbox, auth, legal, ui, ai, crm, panel, ads, whatsapp, threads, posts, flow, email }

export type Messages = { [K in keyof typeof namespaces]: (typeof namespaces)[K]["es"] }

const cache = new Map<Locale, Messages>()

/** All texts in one language. Plain strings, so they can be passed to the client provider. */
export function getMessages(locale: Locale): Messages {
  let m = cache.get(locale)
  if (!m) {
    m = Object.fromEntries(Object.entries(namespaces).map(([k, v]) => [k, v[locale]])) as Messages
    cache.set(locale, m)
  }
  return m
}
