import { randomBytes } from "node:crypto"
import { readFileSync } from "node:fs"
import path from "node:path"
import { beforeEach, describe, expect, it } from "vitest"
import { openDb, type Db } from "./db"
import { encrypt } from "./crypto"
import type { InstagramClient } from "./instagram"
import { commentToDmGraph } from "./engine/graph"
import { ingest, toIngestItems } from "./engine/ingest"
import { processPending, type EngineDeps } from "./engine/engine"
import { channelFor, matchedKeyword, recordDmKeyword, recordOrigin } from "./contact-origin"

const KEY = randomBytes(32).toString("base64")
const IG_ID = "17841400000000009"

const ig: InstagramClient = {
  async sendMessage() {
    return { message_id: `m${Math.random()}` }
  },
  async replyToComment() {
    return { id: "r" }
  },
  async getProfile() {
    return { username: "alguem", is_user_follow_business: true }
  },
  async getMedia(_t, id) {
    return { id, timestamp: new Date().toISOString() }
  },
  async listMedia() {
    return { data: [] }
  },
  async getMe() {
    return { user_id: IG_ID, username: "clinica" }
  },
  async subscribe() {},
  async refreshToken() {
    return { access_token: "x", expires_in: 5_000_000 }
  },
}

async function setup(db: Db) {
  const [u] = await db.query<{ id: string }>(`insert into users (email, password_hash) values ('a@x.com', 'x') returning id`)
  const [acc] = await db.query<{ id: string }>(
    `insert into ig_accounts (user_id, ig_user_id, username, access_token_enc, token_expires_at)
     values ($1, $2, 'clinica', $3, now() + interval '50 days') returning id`,
    [u.id, IG_ID, encrypt("t", KEY)],
  )
  const graph = commentToDmGraph({
    opening: "Te mando?",
    openingButton: "Sim",
    followPrompt: "Siga",
    followedButton: "Sigo",
    linkText: "Aqui",
    links: [{ title: "Abrir", url: "https://example.com" }],
    maxFollowAsks: 1,
  })
  const [a] = await db.query<{ id: string }>(`insert into automations (ig_account_id, name, status) values ($1, 'T', 'live') returning id`, [acc.id])
  const [v] = await db.query<{ id: string }>(`insert into automation_versions (automation_id, version, graph) values ($1, 1, $2) returning id`, [
    a.id,
    JSON.stringify(graph),
  ])
  await db.query(`update automations set live_version_id = $2 where id = $1`, [a.id, v.id])
  await db.query(
    `insert into triggers (automation_id, ig_account_id, type, post_scope, keywords_include, keywords_exclude, match, is_active)
     values ($1, $2, 'comment', 'any', '{AGENTE}', '{}', 'contains', true)`,
    [a.id, acc.id],
  )
  return acc.id
}

const comment = (id: string, text: string, from: string, media: string) => ({
  object: "instagram",
  entry: [{ id: IG_ID, time: 1, changes: [{ field: "comments", value: { id, text, from: { id: from, username: "alguem" }, media: { id: media } } }] }],
})
const dm = (from: string, mid: string, message: Record<string, unknown>) => ({
  object: "instagram",
  entry: [{ id: IG_ID, time: 1, messaging: [{ sender: { id: from }, recipient: { id: IG_ID }, timestamp: 1, message: { mid, ...message } }] }],
})

type Origin = { source_channel: string | null; source_post_id: string | null; source_keyword: string | null; first_message_at: Date | null }
const origin = async (db: Db, igsid: string) =>
  (await db.query<Origin>(`select source_channel, source_post_id, source_keyword, first_message_at from contacts where igsid = $1`, [igsid]))[0]

describe("contact origin", () => {
  let db: Db
  let deps: EngineDeps
  beforeEach(async () => {
    db = await openDb({ pgliteDir: "memory://", url: "" })
    deps = { db, ig, encKey: KEY }
  })
  const hook = async (b: unknown) => {
    await ingest(db, toIngestItems(b))
    await processPending(deps)
  }

  it("channel names per platform", () => {
    expect(channelFor("instagram", "comment")).toBe("instagram_comment")
    expect(channelFor("instagram_fb", "story")).toBe("instagram_story")
    expect(channelFor("facebook", "comment")).toBe("facebook_comment")
    expect(channelFor("facebook", "story")).toBe("facebook_dm")
    expect(matchedKeyword(["preço", "Agente"], "quero o agente!")).toBe("Agente")
    expect(matchedKeyword(["x"], "nada")).toBeNull()
  })

  it("a comment with the keyword records channel, post and keyword", async () => {
    await setup(db)
    await hook(comment("c1", "AGENTE por favor", "u1", "post-9"))
    const o = await origin(db, "u1")
    expect(o).toMatchObject({ source_channel: "instagram_comment", source_post_id: "post-9", source_keyword: "AGENTE" })
    expect(o.first_message_at).toBeInstanceOf(Date)
  })

  it("first touch wins: a later DM does not change the origin", async () => {
    await setup(db)
    await hook(comment("c1", "agente", "u1", "post-1"))
    await hook(dm("u1", "mid-1", { text: "oi" }))
    expect(await origin(db, "u1")).toMatchObject({ source_channel: "instagram_comment", source_post_id: "post-1" })
  })

  it("a DM first is instagram_dm; a story reply is instagram_story with the story id", async () => {
    await setup(db)
    await hook(dm("u2", "mid-2", { text: "oi" }))
    expect(await origin(db, "u2")).toMatchObject({ source_channel: "instagram_dm", source_post_id: null })
    await hook(dm("u3", "mid-3", { text: "lindo!", reply_to: { story: { id: "story-7", url: "https://x" } } }))
    expect(await origin(db, "u3")).toMatchObject({ source_channel: "instagram_story", source_post_id: "story-7" })
  })

  it("the DM keyword counts only on the first message", async () => {
    const acc = await setup(db)
    const [c] = await db.query<{ id: string }>(`insert into contacts (ig_account_id, igsid) values ($1, 'u4') returning id`, [acc])
    await recordOrigin(db, c.id, { channel: "instagram_dm" })
    await db.query(`insert into messages (contact_id, direction, kind, body) values ($1, 'in', 'text', '{}'), ($1, 'in', 'text', '{}')`, [c.id])
    await recordDmKeyword(db, c.id, "CURSO")
    expect((await origin(db, "u4")).source_keyword).toBeNull()
    await db.query(`delete from messages where contact_id = $1 and ctid in (select ctid from messages where contact_id = $1 limit 1)`, [c.id])
    await recordDmKeyword(db, c.id, "CURSO")
    expect((await origin(db, "u4")).source_keyword).toBe("CURSO")
  })

  it("intent follows the 'interesse' field the first time only", async () => {
    const acc = await setup(db)
    const [c] = await db.query<{ id: string }>(`insert into contacts (ig_account_id, igsid) values ($1, 'u5') returning id`, [acc])
    const [f] = await db.query<{ id: string }>(`insert into custom_fields (ig_account_id, key, label) values ($1, 'interesse', 'Interesse') returning id`, [acc])
    await db.query(`insert into contact_field_values (contact_id, field_id, value) values ($1, $2, 'curso de botox')`, [c.id, f.id])
    await db.query(`update contact_field_values set value = 'facetas' where contact_id = $1`, [c.id])
    const [r] = await db.query<{ source_intent: string }>(`select source_intent from contacts where id = $1`, [c.id])
    expect(r.source_intent).toBe("curso de botox")
  })

  it("the migration fills contacts that already existed, and running it again changes nothing", async () => {
    await setup(db)
    await hook(comment("c1", "quero AGENTE", "u1", "post-1"))
    await hook(dm("u2", "mid-2", { text: "oi" }))
    await db.query(`update contacts set source_channel = null, source_post_id = null, source_keyword = null, first_message_at = null`)
    const sql = readFileSync(path.join(process.cwd(), "db", "migrations", "0019_contact_origin.sql"), "utf8")
    await db.exec(sql)
    expect(await origin(db, "u1")).toMatchObject({ source_channel: "instagram_comment", source_post_id: "post-1", source_keyword: "AGENTE" })
    expect(await origin(db, "u2")).toMatchObject({ source_channel: "instagram_dm" })
    await db.query(`update contacts set source_keyword = 'manual' where igsid = 'u1'`)
    await db.exec(sql)
    expect((await origin(db, "u1")).source_keyword).toBe("manual")
  })
})
