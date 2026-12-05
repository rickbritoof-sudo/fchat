// AI agents. Each connected account (Instagram or Facebook Page) points to one agent,
// which has its own knowledge, tone, lessons, triggers and WhatsApp. One agent can
// serve several accounts; an account with no agent gets no AI answers. The OpenRouter
// key, model, spending limit and privacy switch are shared (ai_settings).

import type { Db } from "../db"

export const MAX_AGENTS = 10
export const AGENT_NAME_MAX = 60
export const FIRST_AGENT_NAME = "Agente principal"

export type AgentAccount = { id: string; username: string; platform: "instagram" | "facebook" | "whatsapp"; agentId: string | null }
export type Agent = { id: string; name: string; enabled: boolean; accounts: AgentAccount[] }

/** The user's first agent, created when there is none (a new installation). */
export async function firstAgentId(db: Db, userId: string): Promise<string> {
  const [a] = await db.query<{ id: string }>(`select id from ai_agents where user_id = $1 order by created_at, id limit 1`, [userId])
  if (a) return a.id
  const [created] = await db.query<{ id: string }>(`insert into ai_agents (user_id, name) values ($1, $2) returning id`, [userId, FIRST_AGENT_NAME])
  // the accounts connected before it existed go to it
  await db.query(`update ig_accounts set ai_agent_id = $2 where user_id = $1 and ai_agent_id is null`, [userId, created.id])
  return created.id
}

/** The agent's id if it belongs to this user; otherwise null. Undefined = the first agent. */
export async function ownAgent(db: Db, userId: string, agentId: string | null | undefined): Promise<string | null> {
  if (agentId === undefined || agentId === "") return firstAgentId(db, userId)
  if (!agentId || !/^[0-9a-f-]{36}$/i.test(agentId)) return null
  const [a] = await db.query<{ id: string }>(`select id from ai_agents where id = $1 and user_id = $2`, [agentId, userId])
  return a?.id ?? null
}

export async function listAccounts(db: Db, userId: string): Promise<AgentAccount[]> {
  const rows = await db.query<{ id: string; username: string; platform: AgentAccount["platform"]; ai_agent_id: string | null }>(
    `select id, username, case when platform = 'instagram_fb' then 'instagram' else platform end platform, ai_agent_id from ig_accounts where user_id = $1 and status <> 'disconnected' order by created_at, id`,
    [userId],
  )
  return rows.map((r) => ({ id: r.id, username: r.username, platform: r.platform, agentId: r.ai_agent_id }))
}

export async function listAgents(db: Db, userId: string): Promise<Agent[]> {
  await firstAgentId(db, userId)
  const [agents, accounts] = await Promise.all([
    db.query<{ id: string; name: string; enabled: boolean }>(`select id, name, enabled from ai_agents where user_id = $1 order by created_at, id`, [userId]),
    listAccounts(db, userId),
  ])
  return agents.map((a) => ({ ...a, accounts: accounts.filter((acc) => acc.agentId === a.id) }))
}

export const cleanAgentName = (name: string) => name.replace(/\s+/g, " ").trim().slice(0, AGENT_NAME_MAX)

/**
 * A new agent. With `copyFrom`, it starts with that agent's settings (not its
 * lessons or triggers); otherwise it starts empty. It starts turned off.
 */
export async function createAgent(db: Db, userId: string, name: string, copyFrom?: string | null): Promise<string> {
  const source = copyFrom ? await ownAgent(db, userId, copyFrom) : null
  const [a] = source
    ? await db.query<{ id: string }>(
        `insert into ai_agents (user_id, name, assistant_name, business_name, knowledge, tone, handoff_message, max_replies,
                                fill_contacts, whatsapp_number, whatsapp_button, whatsapp_message, answer_all)
         select user_id, $3, assistant_name, business_name, knowledge, tone, handoff_message, max_replies,
                fill_contacts, whatsapp_number, whatsapp_button, whatsapp_message, answer_all
         from ai_agents where id = $2 and user_id = $1 returning id`,
        [userId, source, cleanAgentName(name)],
      )
    : await db.query<{ id: string }>(`insert into ai_agents (user_id, name) values ($1, $2) returning id`, [userId, cleanAgentName(name)])
  return a.id
}

export async function renameAgent(db: Db, userId: string, agentId: string, name: string): Promise<boolean> {
  const rows = await db.query(`update ai_agents set name = $3 where id = $1 and user_id = $2 returning id`, [agentId, userId, cleanAgentName(name)])
  return rows.length > 0
}

/** Deletes an agent with its lessons and triggers; its accounts stay with no AI. The last agent cannot go. */
export async function deleteAgent(db: Db, userId: string, agentId: string): Promise<"ok" | "last" | "not_found"> {
  const [{ n }] = await db.query<{ n: number }>(`select count(*)::int n from ai_agents where user_id = $1`, [userId])
  const [a] = await db.query<{ id: string }>(`select id from ai_agents where id = $1 and user_id = $2`, [agentId, userId])
  if (!a) return "not_found"
  if (n <= 1) return "last"
  await db.query(`delete from ai_agents where id = $1 and user_id = $2`, [agentId, userId])
  return "ok"
}

/** Points an account to an agent (null = no AI in that account). */
export async function setAccountAgent(db: Db, userId: string, accountId: string, agentId: string | null): Promise<boolean> {
  if (agentId && !(await ownAgent(db, userId, agentId))) return false
  const rows = await db.query(`update ig_accounts set ai_agent_id = $3 where id = $1 and user_id = $2 returning id`, [accountId, userId, agentId])
  return rows.length > 0
}

/** The agent that answers this account, or null. */
export async function accountAgent(db: Db, accountId: string): Promise<string | null> {
  const [r] = await db.query<{ ai_agent_id: string | null }>(`select ai_agent_id from ig_accounts where id = $1`, [accountId])
  return r?.ai_agent_id ?? null
}

/** The agent of the account this contact wrote to (null = no AI there). */
export async function contactAgent(db: Db, userId: string, contactId: string): Promise<string | null> {
  const [r] = await db.query<{ ai_agent_id: string | null }>(
    `select acc.ai_agent_id from contacts c join ig_accounts acc on acc.id = c.ig_account_id where c.id = $1 and acc.user_id = $2`,
    [contactId, userId],
  )
  return r?.ai_agent_id ?? null
}
