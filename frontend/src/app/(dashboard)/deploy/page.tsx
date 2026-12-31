import { Suspense } from "react"
import { Page } from "@/components/page"
import { ArchivedSkeleton } from "@/components/deploy/archived-projects"
import { FleetHead, FleetSkeleton, ProjectsPage } from "@/components/deploy/projects-page"

export default async function DeployPage({
  searchParams,
}: {
  searchParams: Promise<{ view?: string | string[] }>
}) {
  const { view } = await searchParams
  return (
    <Suspense
      fallback={
        // The placeholder of the page the address names, so it arrives in
        // the shape it was drawn in: the fleet's cards, or the archive's rows
        // — never the one and then the other.
        view === "archived" ? (
          <ArchivedSkeleton />
        ) : (
          <Page>
            <FleetHead />
            <FleetSkeleton />
          </Page>
        )
      }
    >
      <ProjectsPage />
    </Suspense>
  )
}
