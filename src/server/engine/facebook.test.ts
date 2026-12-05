import { randomBytes } from "node:crypto"
import { beforeEach, describe, expect, it } from "vitest"
import { openDb, type Db } from "../db"
import { encrypt } from "../crypto"
import type { IgMessage, IgRecipient, InstagramClient } from "../instagram"
import { commentToDmGraph } from "./graph"
import { ingest, toIngestItems } from "./ingest"
import { LIKES_PER_HOUR, processPending, type EngineDeps } from "./engine"

// Facebook Pages run on the same engine as Instagram. These tests cover what changes:
// the feed webhook shape, the Page client, and the commenter id that is not the Messenger id.

const KEY = randomBytes(32).toString("base64")
const PAGE_ID = "102030405060708"

type Sent = { recipient: IgRecipient; message: IgMessage }

function fakeClient(name: string) {
  const sent: Sent[] = []
  const replies: { commentId: string; text: string }[] = []
  const likes: string[] = []
  let failLikes = false
  let n = 0
  const client: InstagramClient = {
    async sendMessage(_t, _p, recipient, message) {
      sent.push({ recipient, message })
      return { message_id: `${name}${++n}` }
    },
    async replyToComment(_t, commentId, text) {
      replies.push({ commentId, text })
      return { id: `r${replies.length}` }
    },
    async likeComment(_t, commentId) {
      if (failLikes) throw new Error("(#200) permission")
      likes.push(commentId)
    },
    async getProfile() {
      return { name: "Alguien", is_user_follow_business: true }
    },
    async getMedia(_t, id) {
      return { id, timestamp: new Date().toISOString() }
    },
    async listMedia() {
      return { data: [] }
    },
    async getMe() {
      return { user_id: PAGE_ID, username: "Clínica" }
    },
    async subscribe() {},
    async refreshToken(t) {
      return { access_token: t, expires_in: 1 }
    },
  }
  return { client, sent, replies, likes, failLikes: (v: boolean) => (failLikes = v) }
}

async function setup(db: Db) {
  const [u] = await db.query<{ id: string }>(`insert into users (email, password_hash) values ('yo@x.com', 'x') returning id`)
  const [acc] = await db.query<{ id: string }>(
    `insert into ig_accounts (user_id, ig_user_id, username, access_token_enc, token_expires_at, platform)
     values ($1, $2, 'Clínica', $3, now() + interval '3650 days', 'facebook') returning id`,
    [u.id, PAGE_ID, encrypt("page-token", KEY)],
  )
  const graph = commentToDmGraph({
    opening: "Quer o link?",
    openingButton: "Sim",
    followPrompt: "Siga a página",
    followedButton: "Já sigo",
    linkText: "Aqui está",
    links: [{ title: "Abrir", url: "https://example.com/guia" }],
    maxFollowAsks: 3,
  })
  const [a] = await db.query<{ id: string }>(`insert into automations (ig_account_id, name, status) values ($1, 'T', 'live') returning id`, [acc.id])
  const [v] = await db.query<{ id: string }>(`insert into automation_versions (automation_id, version, graph) values ($1, 1, $2) returning id`, [
    a.id,
    JSON.stringify(graph),
  ])
  await db.query(`update automations set live_version_id = $2 where id = $1`, [a.id, v.id])
  await db.query(
    `insert into triggers (automation_id, ig_account_id, type, post_scope, keywords_include, match, is_active, public_replies)
     values ($1, $2, 'comment', 'any', '{link}', 'contains', true, '{"Te chamei no Messenger"}')`,
    [a.id, acc.id],
  )
}

const feedComment = (commentId: string, message: string, from = "5550001", fromName = "Maria") => ({
  object: "page",
  entry: [
    {
      id: PAGE_ID,
      time: 1,
      changes: [
        {
          field: "feed",
          value: {
            item: "comment",
            verb: "add",
            comment_id: commentId,
            post_id: `${PAGE_ID}_999`,
            parent_id: `${PAGE_ID}_999`,
            message,
            from: { id: from, name: fromName },
            created_time: 1,
          },
        },
      ],
    },
  ],
})

const messengerTap = (psid: string, payload: string, mid: string) => ({
  object: "page",
  entry: [{ id: PAGE_ID, time: 1, messaging: [{ sender: { id: psid }, recipient: { id: PAGE_ID }, timestamp: 1, postback: { mid, payload, title: "Sim" } }] }],
})

function postbackPayload(m: IgMessage): string {
  if (!("attachment" in m)) throw new Error("not a template")
  const b = m.attachment.payload.buttons.find((x) => x.type === "postback")
  if (!b || b.type !== "postback") throw new Error("no postback")
  return b.payload
}

describe("facebook pages", () => {
  let db: Db
  let ig: ReturnType<typeof fakeClient>
  let fb: ReturnType<typeof fakeClient>
  let deps: EngineDeps

  beforeEach(async () => {
    db = await openDb({ pgliteDir: "memory://", url: "" })
    ig = fakeClient("ig")
    fb = fakeClient("fb")
    deps = { db, ig: ig.client, fb: fb.client, encKey: KEY }
  })

  async function hook(body: unknown) {
    await ingest(db, toIngestItems(body))
    await processPending(deps)
  }

  it("feed webhook: only new comments are stored, posts and reactions are not", () => {
    const items = toIngestItems({
      object: "page",
      entry: [
        {
          id: PAGE_ID,
          changes: [
            { field: "feed", value: { item: "post", verb: "add", post_id: "p" } },
            { field: "feed", value: { item: "reaction", verb: "add", post_id: "p" } },
            { field: "feed", value: { item: "comment", verb: "edited", comment_id: "c0", post_id: "p" } },
            { field: "feed", value: { item: "comment", verb: "add", comment_id: "c1", post_id: "p", message: "oi", from: { id: "u", name: "Ana" } } },
          ],
        },
      ],
    })
    expect(items).toEqual([
      {
        dedupe_key: "comment:c1",
        ig_user_id: PAGE_ID,
        field: "comments",
        payload: { id: "c1", text: "oi", from: { id: "u", username: "Ana" }, media: { id: "p" }, parent_id: undefined },
      },
    ])
  })

  it("comment with the keyword → private reply on Messenger and public reply, through the Page client", async () => {
    await setup(db)
    await hook(feedComment("c1", "quero o LINK"))
    expect(ig.sent).toHaveLength(0)
    expect(fb.sent).toHaveLength(1)
    expect(fb.sent[0].recipient).toEqual({ comment_id: "c1" })
    expect(fb.replies).toEqual([{ commentId: "c1", text: "Te chamei no Messenger" }])
  })

  it("the Page's own comments are ignored", async () => {
    await setup(db)
    await hook(feedComment("c2", "link", PAGE_ID, "Clínica"))
    expect(fb.sent).toHaveLength(0)
  })

  it("the tap arrives with the Messenger id: the contact is linked and the flow continues on Messenger", async () => {
    await setup(db)
    await hook(feedComment("c1", "link", "5550001"))
    await hook(messengerTap("PSID-777", postbackPayload(fb.sent[0].message), "t1"))
    // follow is not checkable on Facebook: it goes straight to the link
    expect(fb.sent).toHaveLength(2)
    expect(fb.sent[1].recipient).toEqual({ id: "PSID-777" })
    const m = fb.sent[1].message
    expect("attachment" in m && m.attachment.payload.buttons[0]).toMatchObject({ type: "web_url", url: "https://example.com/guia" })
    const contacts = await db.query<{ igsid: string; opted_in: boolean }>(`select igsid, opted_in from contacts`)
    expect(contacts).toEqual([{ igsid: "PSID-777", opted_in: true }])
    const [run] = await db.query(`select status from flow_runs`)
    expect(run.status).toBe("done")
  })

  it("a tap with another run id of the same Page does not take over a contact that already wrote", async () => {
    await setup(db)
    await hook(feedComment("c1", "link", "5550001"))
    const payload = postbackPayload(fb.sent[0].message)
    await hook(messengerTap("PSID-777", payload, "t1"))
    await hook(messengerTap("PSID-888", payload, "t2"))
    const contacts = await db.query<{ igsid: string }>(`select igsid from contacts order by igsid`)
    expect(contacts.map((c) => c.igsid)).toEqual(["PSID-777", "PSID-888"])
    expect(fb.sent).toHaveLength(2)
  })

  describe("like comments", () => {
    const setSwitch = (module: string, enabled: boolean) =>
      db.query(`insert into account_switches (ig_account_id, module, enabled) select id, $1, $2 from ig_accounts on conflict (ig_account_id, module) do update set enabled = excluded.enabled`, [module, enabled])

    it("is off by default: nothing is liked", async () => {
      await setup(db)
      await hook(feedComment("c1", "quero o link"))
      expect(fb.likes).toEqual([])
    })

    it("liked once when on, also for a comment no automation takes", async () => {
      await setup(db)
      await setSwitch("like_comments", true)
      await hook(feedComment("c1", "quero o link"))
      await hook(feedComment("c2", "bom dia"))
      await hook(feedComment("c1", "quero o link")) // repeated webhook
      expect(fb.likes).toEqual(["c1", "c2"])
      const [r] = await db.query<{ n: number }>(`select count(liked_at)::int n from comment_events`)
      expect(r.n).toBe(2)
    })

    it("does not like when automation is off", async () => {
      await setup(db)
      await setSwitch("like_comments", true)
      await setSwitch("automation", false)
      await hook(feedComment("c1", "oi"))
      expect(fb.likes).toEqual([])
    })

    it("a failed like is recorded and the public reply and DM still go out", async () => {
      await setup(db)
      await setSwitch("like_comments", true)
      fb.failLikes(true)
      await hook(feedComment("c1", "quero o link"))
      const [r] = await db.query<{ like_error: string; liked_at: string | null }>(`select like_error, liked_at from comment_events`)
      expect(r.like_error).toContain("permission")
      expect(r.liked_at).toBeNull()
      expect(fb.replies.length).toBe(1)
      expect(fb.sent.length).toBe(1)
    })

    it("stops at the hourly cap", async () => {
      await setup(db)
      await setSwitch("like_comments", true)
      await db.query(
        `insert into comment_events (ig_account_id, comment_id, media_id, igsid, text, commented_at, liked_at)
         select a.id, 'old' || g, 'm', 'u' || g, 'x', now(), now() from ig_accounts a, generate_series(1, ${LIKES_PER_HOUR}) g`,
      )
      await hook(feedComment("c1", "oi"))
      expect(fb.likes).toEqual([])
    })
  })
})
