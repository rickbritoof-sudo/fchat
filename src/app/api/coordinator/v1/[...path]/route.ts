import { connection, NextResponse, type NextRequest } from "next/server"
import { secrets } from "@/server/config"
import { env } from "@/server/env"
import { getDb } from "@/server/db"
import { handleCoordinator } from "@/server/coordinator"
import { httpOpenRouter } from "@/server/ai/openrouter"
import pkg from "../../../../../../package.json"

// Coordinator API v1: the owner's outside assistant reads the installation and tests
// the agents. It protects itself with keys made in the dashboard, or PLUGCHAT_COORDINATOR_SECRET (see API_COORDENADOR.md).
async function run(req: NextRequest, ctx: { params: Promise<{ path: string[] }> }) {
  await connection() // always at request time
  const { path } = await ctx.params
  let body: unknown = undefined
  if (req.method === "POST" || req.method === "PATCH" || req.method === "DELETE") body = await req.json().catch(() => null)
  const r = await handleCoordinator(
    {
      db: await getDb(),
      secret: env.coordinatorSecret(),
      ai: httpOpenRouter({ appUrl: env.publicUrl() }),
      encKey: await secrets.tokenEncKey(),
      version: pkg.version,
    },
    { method: req.method, path, query: req.nextUrl.searchParams, body, authorization: req.headers.get("authorization") },
  )
  return NextResponse.json(r.body, { status: r.status, headers: { "Cache-Control": "no-store", ...r.headers } })
}

export const GET = run
export const POST = run
export const PUT = run
export const PATCH = run
export const DELETE = run
