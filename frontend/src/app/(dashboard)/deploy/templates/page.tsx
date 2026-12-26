import { Suspense } from "react"
import { LoadingPanel } from "@/components/loading"
import { Page, PageContext } from "@/components/page"
import { TemplatesPage } from "@/components/deploy/templates-page"

export default function DeploymentTemplatesPage() {
  return (
    <Suspense
      fallback={
        <Page>
          <PageContext back={{ href: "/deploy", label: "Deployments" }} title="Templates" />
          <LoadingPanel rows={3} />
        </Page>
      }
    >
      <TemplatesPage />
    </Suspense>
  )
}
