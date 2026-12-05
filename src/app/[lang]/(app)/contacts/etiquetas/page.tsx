import { Suspense } from "react"
import { Skeleton } from "@/components/ui/skeleton"
import { Page, PageHeader } from "@/components/mc/page-header"
import { getDb } from "@/server/db"
import { getT, pageTitle } from "@/server/i18n"
import { requireUser } from "@/server/session"
import { listUserFields, listUserTags } from "@/server/contact-fields"
import { FieldsManager, TagsManager } from "../contact-client"
import { ContactTabs } from "../tabs"

export const generateMetadata = pageTitle((t) => t.contacts.tabTags)

async function Content() {
  const [user, { t }] = await Promise.all([requireUser(), getT()])
  const db = await getDb()
  const [tags, fields] = await Promise.all([listUserTags(db, user.id), listUserFields(db, user.id)])
  return (
    <>
      <section aria-labelledby="tags" className="grid gap-3 md:max-w-3xl">
        <h2 id="tags" className="text-lg">
          {t.contacts.tagsTitle}
        </h2>
        <TagsManager tags={tags} />
      </section>
      <section aria-labelledby="fields" className="grid gap-3 md:max-w-3xl">
        <h2 id="fields" className="text-lg">
          {t.contacts.fieldsTitle}
        </h2>
        <FieldsManager fields={fields.map((f) => ({ key: f.key, label: f.label, filled: f.filled, type: f.type, options: f.options ?? null }))} />
      </section>
    </>
  )
}

export default async function TagsPage() {
  const { t } = await getT()
  return (
    <Page>
      <PageHeader title={t.contacts.title} description={t.contacts.description} />
      <ContactTabs current="/contacts/etiquetas" />
      <Suspense fallback={<Skeleton className="h-64 bg-muted md:max-w-3xl" />}>
        <Content />
      </Suspense>
    </Page>
  )
}
