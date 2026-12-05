"use server"

import { refresh } from "next/cache"
import { fbApp, igApp, saveFbApp, saveIgApp, saveThreadsApp, secrets, threadsApp } from "@/server/config"
import { getActionT } from "@/server/i18n"
import { requireUser } from "@/server/session"
import { getDb } from "@/server/db"
import { connectWhatsAppNumber, disconnectWhatsAppNumber } from "@/server/whatsapp/numbers"

export type IgAppState = { ok?: boolean; error?: string; field?: "appId" | "appSecret" | "configId" }

/** Saves the Instagram app ID and app secret that each person creates in Meta. */
export async function saveIgAppAction(_prev: IgAppState, form: FormData): Promise<IgAppState> {
  await requireUser()
  const t = (await getActionT()).t.conectar
  const appId = String(form.get("appId") ?? "").replace(/\s/g, "").slice(0, 40)
  const typedSecret = String(form.get("appSecret") ?? "").replace(/\s/g, "").slice(0, 80)
  const configId = String(form.get("configId") ?? "").replace(/\s/g, "").slice(0, 40)
  const current = await igApp().catch(() => null)
  if (current?.source === "env") {
    return { error: t.errEnv }
  }
  if (!/^\d{8,25}$/.test(appId)) {
    return { error: t.errAppId, field: "appId" }
  }
  // an empty secret keeps the saved one, so the configuration ID can be added alone
  const appSecret = typedSecret || current?.appSecret || ""
  if (!/^[A-Za-z0-9]{20,64}$/.test(appSecret)) {
    return { error: t.errAppSecret, field: "appSecret" }
  }
  if (configId && !/^\d{5,25}$/.test(configId)) {
    return { error: (await getActionT()).t.facebook.errConfigId, field: "configId" }
  }
  await saveIgApp(appId, appSecret, configId)
  refresh()
  return { ok: true }
}

export type FbAppState = { ok?: boolean; error?: string; field?: "appId" | "appSecret" | "configId" }

/** Saves the Meta app ID, app secret and, optionally, the Facebook Login for Business configuration. */
export async function saveFbAppAction(_prev: FbAppState, form: FormData): Promise<FbAppState> {
  await requireUser()
  const t = (await getActionT()).t.facebook
  const appId = String(form.get("appId") ?? "").replace(/\s/g, "").slice(0, 40)
  const typedSecret = String(form.get("appSecret") ?? "").replace(/\s/g, "").slice(0, 80)
  const configId = String(form.get("configId") ?? "").replace(/\s/g, "").slice(0, 40)
  const current = await fbApp().catch(() => null)
  if (current?.source === "env") return { error: t.errEnv }
  if (!/^\d{8,25}$/.test(appId)) return { error: t.errAppId, field: "appId" }
  // an empty secret keeps the saved one, so the configuration can be changed alone
  const appSecret = typedSecret || current?.appSecret || ""
  if (!/^[A-Za-z0-9]{20,64}$/.test(appSecret)) return { error: t.errAppSecret, field: "appSecret" }
  if (configId && !/^\d{5,25}$/.test(configId)) return { error: t.errConfigId, field: "configId" }
  await saveFbApp(appId, appSecret, configId)
  refresh()
  return { ok: true }
}

/** Connects a WhatsApp number as an account of its own (or disconnects it). */
export async function connectWhatsAppNumberAction(form: FormData): Promise<void> {
  const user = await requireUser()
  const db = await getDb()
  const phone = String(form.get("phone") ?? "").trim()
  if (form.get("disconnect")) await disconnectWhatsAppNumber(db, user.id, phone)
  else await connectWhatsAppNumber(db, user.id, phone, await secrets.tokenEncKey())
  refresh()
}

export type ThreadsAppState = { ok?: boolean; error?: string; field?: "appId" | "appSecret" }

/** Saves the Threads app ID and secret (encrypted; an empty secret keeps the saved one). */
export async function saveThreadsAppAction(_prev: ThreadsAppState, form: FormData): Promise<ThreadsAppState> {
  await requireUser()
  const t = (await getActionT()).t.threads
  const appId = String(form.get("appId") ?? "").replace(/\s/g, "").slice(0, 40)
  const typedSecret = String(form.get("appSecret") ?? "").replace(/\s/g, "").slice(0, 80)
  const current = await threadsApp().catch(() => null)
  if (current?.source === "env") return { error: t.errEnv }
  if (!/^\d{8,25}$/.test(appId)) return { error: t.errAppId, field: "appId" }
  const appSecret = typedSecret || current?.appSecret || ""
  if (!/^[A-Za-z0-9]{20,64}$/.test(appSecret)) return { error: t.errAppSecret, field: "appSecret" }
  await saveThreadsApp(appId, appSecret)
  refresh()
  return { ok: true }
}
