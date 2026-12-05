import { notFound } from "next/navigation"
import { Suspense } from "react"
import { Skeleton } from "@/components/ui/skeleton"
import { Page } from "@/components/mc/page-header"
import { getDb } from "@/server/db"
import { loadWizard } from "@/server/automations"
import { listAccounts } from "@/server/queries"
import { requireUser } from "@/server/session"
import { pageTitle } from "@/server/i18n"
import { WizardForm } from "../../wizard-form"
import { ModeSwitch } from "@/components/flow/mode-switch"
import { getT } from "@/server/i18n"
import { loadFlow } from "@/server/flow-draft"
import { graphPreview } from "@/lib/flow/preview"

export const generateMetadata = pageTitle((t) => t.automations.editTitle)

async function Form({ params }: { params: PageProps<"/[lang]/automations/[id]/edit">["params"] }) {
  const { id } = await params
  const user = await requireUser()
  const { locale } = await getT()
  const loaded = await loadWizard(await getDb(), user.id, id)
  if (!loaded) notFound()
  const f = (await getT()).t.flow
  const accounts0 = await listAccounts(user.id)
  if (loaded.kind === "flow") {
    // drawn in the visual editor: only the trigger is edited here, the messages are drawn there
    const flow = await loadFlow(await getDb(), user.id, id, locale)
    return (
      <WizardForm
        id={id}
        initial={loaded.wizard}
        status={loaded.status as "draft" | "live" | "stopped"}
        accounts={accounts0.map((a) => ({ id: a.id, username: a.username }))}
        triggerOnly
        previewMessages={flow ? graphPreview(flow.graph) : []}
      />
    )
  }
  const accounts = await listAccounts(user.id)
  return (
    <div className="grid gap-4">
      <ModeSwitch id={id} current="form" t={f} />
      <WizardForm
        id={id}
        initial={loaded.wizard}
        status={loaded.status as "draft" | "live" | "stopped"}
        accounts={accounts.map((a) => ({ id: a.id, username: a.username }))}
      />
    </div>
  )
}

export default function EditAutomationPage({ params }: PageProps<"/[lang]/automations/[id]/edit">) {
  return (
    <Page>
      <Suspense fallback={<Skeleton className="h-[600px] bg-muted" />}>
        <Form params={params} />
      </Suspense>
    </Page>
  )
}
