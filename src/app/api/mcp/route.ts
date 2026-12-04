import { connection, NextResponse, type NextRequest } from "next/server"
import { secrets } from "@/server/config"
import { env } from "@/server/env"
import { getDb } from "@/server/db"
import { httpOpenRouter } from "@/server/ai/openrouter"
import { handleMcp } from "@/server/mcp"
import pkg from "../../../../package.json"

// MCP connector (Streamable HTTP): the Coordinator API as tools, with the same key in
// Authorization: Bearer ... (see API_COORDENADOR.md and src/server/mcp.ts). JSON responses only,
// no session and no server-sent stream.
export async function POST(req: NextRequest) {
  await connection()
  const msg = await req.json().catch(() => null)
  const r = await handleMcp(
    {
      db: await getDb(),
      secret: env.coordinatorSecret(),
      ai: httpOpenRouter({ appUrl: env.publicUrl() }),
      encKey: await secrets.tokenEncKey(),
      version: pkg.version,
    },
    req.headers.get("authorization"),
    msg,
    pkg.version,
  )
  const headers = { "Cache-Control": "no-store" }
  if (r.body === null) return new NextResponse(null, { status: r.status, headers })
  return NextResponse.json(r.body, { status: r.status, headers: r.status === 401 ? { ...headers, "WWW-Authenticate": "Bearer" } : headers })
}

// no server-initiated stream: GET is not offered (MCP spec allows 405)
export async function GET() {
  return new NextResponse(null, { status: 405, headers: { Allow: "POST" } })
}
