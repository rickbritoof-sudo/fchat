import { connection, NextResponse, type NextRequest } from "next/server"
import { secrets } from "@/server/config"
import { getDb } from "@/server/db"
import { unsubscribeByToken } from "@/server/email"

// Public, protected by the signed token in the link of each e-mail. GET only shows a button
// (mail scanners open links, so a GET must change nothing); POST does it, which is also what
// the one-click List-Unsubscribe header of the mail apps sends.
const page = (title: string, body: string) =>
  new NextResponse(
    `<!doctype html><html lang="pt"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${title}</title></head><body style="font-family:system-ui,sans-serif;max-width:420px;margin:15vh auto;padding:0 20px;text-align:center"><h1 style="font-size:20px">${title}</h1>${body}</body></html>`,
    { headers: { "content-type": "text/html; charset=utf-8" } },
  )

export async function GET(req: NextRequest) {
  await connection()
  const t = req.nextUrl.searchParams.get("t") ?? ""
  return page(
    "Deixar de receber e-mails",
    `<form method="post" action="/api/email/unsubscribe?t=${encodeURIComponent(t)}"><button style="margin-top:16px;padding:10px 22px;border-radius:999px;border:0;background:#111;color:#fff;font-size:15px;cursor:pointer">Confirmar</button></form>`,
  )
}

export async function POST(req: NextRequest) {
  await connection()
  const ok = await unsubscribeByToken(await getDb(), req.nextUrl.searchParams.get("t"), await secrets.session())
  if (!ok) return page("Link inválido ou expirado", `<p>Peça um novo e-mail à clínica ou responda pedindo para sair.</p>`)
  return page("Pronto", `<p>Você não receberá mais e-mails.</p>`)
}
