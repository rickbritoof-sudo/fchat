import Link from "next/link"
import { notFound } from "next/navigation"
import { Suspense } from "react"
import { ArrowLeftIcon } from "lucide-react"
import { Skeleton } from "@/components/ui/skeleton"
import { FlowEditor } from "@/components/flow/flow-editor"
import { getDb } from "@/server/db"
import { loadFlow } from "@/server/flow-draft"
import { requireUser } from "@/server/session"
import { getT, pageTitle } from "@/server/i18n"

export const generateMetadata = pageTitle((t) => t.flow.editorTitle)

async function Editor({ params }: { params: PageProps<"/[lang]/automations/[id]/flow">["params"] }) {
  const { id } = await params
  const [user, { locale }] = await Promise.all([requireUser(), getT()])
  const flow = await loadFlow(await getDb(), user.id, id, locale)
  if (!flow) notFound()
  const t = (await getT()).t.automations
  return (
    <>
      <Link href={`/automations/${id}`} className="inline-flex w-fit items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeftIcon className="size-4" aria-hidden /> {t.title}
      </Link>
      <FlowEditor flow={flow} />
    </>
  )
}

export default function FlowPage({ params }: PageProps<"/[lang]/automations/[id]/flow">) {
  return (
    <main className="mx-auto grid w-full max-w-[1500px] content-start gap-4 px-4 py-6 sm:px-6">
      <Suspense fallback={<Skeleton className="h-[640px] bg-muted" />}>
        <Editor params={params} />
      </Suspense>
    </main>
  )
}
