"use client"

import { useState } from "react"
import { useSessionState } from "@/lib/view-state"
import { useRouter } from "next/navigation"
import { Archive, MagnifyingGlass, Trash } from "@/components/icons"
import { get, post } from "@/lib/api"
import { calendarDate, plural, relativeTime } from "@/lib/format"
import { notify } from "@/lib/toast"
import { useAuth } from "@/hooks/use-auth"
import { usePoll } from "@/hooks/use-poll"
import type { ArchivedDeployment } from "@/lib/types"
import { useConfirm } from "@/components/confirm-dialog"
import { ChoiceList, ChoiceListSkeleton, ChoiceRow } from "@/components/choice-row"
import { Fact } from "@/components/fact-line"
import { FormFact } from "@/components/form"
import { DimActions } from "@/components/icon-action"
import { IdentityHeader } from "@/components/identity-header"
import { Page, PageContext } from "@/components/page"
import { SearchInput, SearchInputSkeleton } from "@/components/search-input"
import { Panel, PanelBody, PanelToolbar } from "@/components/panel"
import { ProductGlyph } from "@/components/product-logo"
import { EmptyState, ErrorState } from "@/components/state"
import { Stale } from "@/components/stale"
import { Tag } from "@/components/tag"
import { Button } from "@/components/ui/button"
import { VerbMenu } from "@/components/verbs"
import { WorkloadMark, projectProduct, sourceProduct } from "@/components/deploy/vocabulary"
import { purgeRequest } from "@/components/deploy/project-verbs"
import { useBreakpoint } from "@/lib/breakpoints"

/**
 * Deployments that have been taken out of the active fleet but keep their
 * history — a resting place before `Delete permanently` forgets them for good.
 *
 * Each is still a destination — the archived workspace opens, read-only — so
 * each row is a choice with the lit edge, drawn as the product it deployed at
 * a step of opacity: a project at rest, the way Backups dims a paused job.
 * What it was built from and what deleting it takes with it are on the row,
 * because that is what the one decision made here turns on.
 *
 * One line, so Restore stands on the row's middle: the source leads the line
 * under the name, before when it was archived and created, and the count of
 * variables sits at the end in a fixed measure, so down the list the counts
 * are one column and end on one edge. Below `xl` the source and the count were
 * a band under the name, and the verbs a third line under that. A phone has no
 * room for the source and the count beside the name and keeps them on a second
 * line; the verbs stay in the row's own slot at every width.
 */
export function ArchivedProjects() {
  const router = useRouter()
  const { can } = useAuth()
  // Chosen once, because each reading is found by its text and a hidden twin
  // is a second answer.
  const wide = useBreakpoint("sm")
  const [query, setQuery] = useSessionState("deploy.archived.query", "")
  const [restoringId, setRestoringId] = useState<number>()
  const result = usePoll(
    (signal) => get<ArchivedDeployment[]>("/deploy/", { view: "archived", log: false }, signal),
    10000,
  )
  const { confirm, dialog } = useConfirm(result)
  const term = query.trim().toLowerCase()
  const projects = (result.data ?? []).filter((project) =>
    project.name.toLowerCase().includes(term),
  )

  // Unarchiving hands the name back to the pool it was reserved from, so the
  // one refusal worth a distinct read is another active project having taken
  // it in the meantime — the message is the server's own either way.
  const restore = async (project: ArchivedDeployment) => {
    setRestoringId(project.id)
    try {
      await post(`/deploy/${project.id}/unarchive`, {})
      // What restoring does not bring back is the one thing to know next.
      notify.success(`Restored ${project.name}`, {
        description: "Automatic deployments and schedules stay off until you turn them back on.",
      })
      router.push(`/deploy/${project.id}`)
    } catch (error) {
      notify.error("Could not restore the project", error)
    } finally {
      setRestoringId(undefined)
    }
  }

  const remove = (project: ArchivedDeployment) =>
    confirm(
      purgeRequest(
        {
          id: project.id,
          name: project.name,
          mark: <ArchivedMark project={project} />,
          facts: (
            <>
              <FormFact label="Archived">{relativeTime(project.archivedAt)}</FormFact>
              {project.sourceRepository && (
                <FormFact label="Source" mono>
                  {project.sourceRepository}
                </FormFact>
              )}
            </>
          ),
        },
        { variables: project.envVarCount, onDone: () => result.refresh() },
      ),
    )

  // Restore is the row's one named act; deleting for good is in the menu
  // beside it, in the danger colour, as it is in the project's own header.
  const verbsFor = (project: ArchivedDeployment) => (
    <>
      {can("system.admin") && (
        <Button
          variant="outline"
          size="xs"
          disabled={restoringId === project.id}
          pending={restoringId === project.id}
          onClick={() => void restore(project)}
        >
          Restore
        </Button>
      )}
      {can("destructive") && (
        <VerbMenu
          label={`Actions for ${project.name}`}
          verbs={[
            {
              key: "purge",
              label: "Delete permanently",
              icon: Trash,
              danger: true,
              run: () => remove(project),
            },
          ]}
        />
      )}
    </>
  )

  return (
    <Page rise>
      <ArchivedHead count={result.data?.length} failed={Boolean(result.error)} />
      <Panel>
        {result.data && (
          <Stale
            form="strip"
            subject="archived projects"
            error={result.error}
            onRetry={result.refresh}
          />
        )}
        {result.data?.length !== 0 && (
          <PanelToolbar>
            <SearchInput
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search archive"
              aria-label="Search archive"
              clearable
            />
            {result.data && term && (
              <span role="status" className="numeric ml-auto text-hint text-muted-foreground">
                {projects.length} of {result.data.length}
              </span>
            )}
          </PanelToolbar>
        )}
        <PanelBody flush>
          {result.error && !result.data ? (
            <ErrorState what="archived projects" error={result.error} onRetry={result.refresh} />
          ) : !result.data ? (
            <ArchivedRows />
          ) : result.data.length === 0 ? (
            <EmptyState
              icon={Archive}
              title="No archived deployments"
              description="Archived deployments keep their history here."
            />
          ) : projects.length === 0 ? (
            <EmptyState
              icon={MagnifyingGlass}
              title="No matching deployments"
              className="py-6"
              action={
                <Button size="sm" variant="outline" onClick={() => setQuery("")}>
                  Clear search
                </Button>
              }
            />
          ) : (
            <ChoiceList aria-label="Archived deployments" className="animate-rise">
              {projects.map((project) => {
                const variables = (
                  <span className="numeric shrink-0">
                    {plural(project.envVarCount, "variable")}
                  </span>
                )
                return (
                  <ChoiceRow
                    key={project.id}
                    href={`/deploy/${project.id}`}
                    verb={`Open ${project.name}`}
                    leading={<ArchivedMark project={project} />}
                    title={project.name}
                    description={
                      wide ? (
                        <span className="flex min-w-0 items-center gap-1.5">
                          <ArchivedSource project={project} />
                          {/* Lower-case after the source, as a fact further
                              along a line is everywhere else. */}
                          <span className="min-w-0 truncate">
                            {recorded(project)?.sourceRepository ? "· archived" : "Archived"}{" "}
                            {relativeTime(project.archivedAt)} · created{" "}
                            {calendarDate(project.createdAt)}
                          </span>
                        </span>
                      ) : (
                        <span
                          title={`Created ${calendarDate(project.createdAt)}`}
                          className="whitespace-normal"
                        >
                          Archived {relativeTime(project.archivedAt)}
                        </span>
                      )
                    }
                    trailing={
                      wide && (
                        <span className="flex w-20 justify-end text-hint text-muted-foreground">
                          {variables}
                        </span>
                      )
                    }
                    actions={<DimActions className="gap-1.5">{verbsFor(project)}</DimActions>}
                  >
                    {!wide && (
                      <div className="flex min-w-0 items-center gap-3 text-hint text-muted-foreground">
                        <ArchivedSource project={project} />
                        {variables}
                      </div>
                    )}
                  </ChoiceRow>
                )
              })}
            </ChoiceList>
          )}
        </PanelBody>
      </Panel>
      {dialog}
    </Page>
  )
}

/** The archive's name and how many projects rest in it, under the way back to the fleet. */
function ArchivedHead({ count, failed = false }: { count?: number; failed?: boolean }) {
  const loading = count === undefined && !failed
  return (
    <>
      <PageContext back={{ href: "/deploy", label: "Projects" }} title="Archived" />
      <IdentityHeader
        label="About archived projects"
        title="Archived"
        fallback={Archive}
        oneLine
        loading={loading}
        facts={
          count !== undefined ? (
            <Fact>{plural(count, "project")}</Fact>
          ) : failed ? (
            <Fact className="text-warning">Archive unavailable</Fact>
          ) : undefined
        }
      />
    </>
  )
}

/** Three rows in the archive's shape, before its first answer. */
function ArchivedRows() {
  return <ChoiceListSkeleton rows={3} lines={2} band={1} />
}

/**
 * The archive before the route has rendered — the Suspense fallback of a hard
 * load of `?view=archived` — in the shape it arrives in: its header and its
 * search over the same rows the page draws while its list is read.
 */
export function ArchivedSkeleton() {
  return (
    <Page>
      <ArchivedHead />
      <Panel>
        <PanelToolbar>
          <SearchInputSkeleton />
        </PanelToolbar>
        <PanelBody flush>
          <ArchivedRows />
        </PanelBody>
      </Panel>
    </Page>
  )
}

/**
 * What the project's plan recorded, in the shape a summary reads, or nothing
 * for a project archived before those facts were kept.
 */
function recorded(project: ArchivedDeployment) {
  const { sourceKind, buildMethod } = project
  return sourceKind && buildMethod ? { ...project, sourceKind, buildMethod } : undefined
}

/**
 * The product the project deployed, at a step of opacity. A project with no
 * recorded facts draws its workload's glyph on the same tile.
 */
function ArchivedMark({ project }: { project: ArchivedDeployment }) {
  const facts = recorded(project)
  return (
    <WorkloadMark
      profile={project.profile}
      product={facts && projectProduct(facts)}
      size="sm"
      className="opacity-70"
    />
  )
}

/**
 * Where it was built from: the forge and repository, or the image, or the
 * template drawn as the fleet draws one — the word, and the reference as the
 * literal it is.
 */
function ArchivedSource({ project }: { project: ArchivedDeployment }) {
  const facts = recorded(project)
  if (facts?.sourceKind === "compose" && facts.sourceTemplate)
    return (
      <span className="flex min-w-0 items-center gap-1.5 text-hint text-muted-foreground">
        <span className="shrink-0">Template</span>
        <Tag mono className="min-w-0 shrink">
          <span className="truncate">{facts.sourceTemplate}</span>
        </Tag>
      </span>
    )
  if (!facts?.sourceRepository) return null
  if (facts.sourceKind === "blueprint")
    return (
      <span className="flex min-w-0 items-center gap-1.5 text-hint text-muted-foreground">
        <span className="shrink-0">Template</span>
        <Tag mono className="min-w-0 shrink">
          <span className="truncate">{facts.sourceRepository}</span>
        </Tag>
      </span>
    )
  const product = sourceProduct(facts)
  return (
    <span className="flex min-w-0 items-center gap-1.5 text-hint text-muted-foreground">
      {product && <ProductGlyph id={product} />}
      <span className="min-w-0 truncate font-id">{facts.sourceRepository}</span>
    </span>
  )
}
