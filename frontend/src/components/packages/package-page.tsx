"use client"

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import Link from "next/link"
import { useParams } from "next/navigation"
import { Fact, FactLine } from "@/components/fact-line"
import { ArrowCircleUp, ArrowRight, Download, Puzzle, Trash } from "@/components/icons"
import { ApiError, errorMessage, get, post } from "@/lib/api"
import { bytes } from "@/lib/format"
import { notify } from "@/lib/toast"
import type { Job, PackageDetail, PackageInventory, PackageUsage } from "@/lib/types"
import { useHost } from "@/hooks/use-metrics"
import { useAuth } from "@/hooks/use-auth"
import { usePoll, type PollState } from "@/hooks/use-poll"
import { useConfirm } from "@/components/confirm-dialog"
import { PackageConsole, usePackageConsole } from "@/components/packages/package-operations"
import { DetailPage, useDetailTab } from "@/components/detail-page"
import { IdentityHeader } from "@/components/identity-header"
import { ProductLogo, platformProduct } from "@/components/product-logo"
import { StaleNotice } from "@/components/stale"
import { EmptyState, ErrorState } from "@/components/state"
import { LoadingRows } from "@/components/loading"
import { Status, StatusDot } from "@/components/status-dot"
import { ViewTabList, type TabView } from "@/components/tabs"
import { Button } from "@/components/ui/button"
import { Tabs, TabsContent } from "@/components/ui/tabs"
import { TextShimmer } from "@/components/ui/text-shimmer"
import { VerbMenu, type Verb } from "@/components/verbs"
import { PACKAGE_TABS, packageHref, type PackageTab } from "@/components/packages/inventory"
import { PackageLogView } from "@/components/packages/lazy-log-view"
import {
  VersionTo,
  managerProduct,
  packageProduct,
  sectionGlyph,
} from "@/components/packages/marks"
import {
  PackageDepends,
  PackageFiles,
  PackageManual,
  PackageOverview,
  PackageNeighbours,
  filesCount,
  installedLookup,
  needsOf,
} from "@/components/packages/package-views"
import { decodeSegment } from "@/lib/route-params"

const BACK = { href: "/packages", label: "Packages" }

const VIEWS: TabView<PackageTab>[] = [
  { key: "overview", label: "Overview" },
  { key: "files", label: "Files", countRoom: 3 },
  { key: "manual", label: "Manual" },
  { key: "depends", label: "Depends", countRoom: 2 },
  { key: "log", label: "Log" },
]

/**
 * One package, as a place of its own.
 *
 * It was a `SidePanel` over the list until 0.8.7: everything a package says
 * about itself in a drawer's width, closed the moment a verb was pressed, so
 * an install's outcome was read off the list behind it. A package is a
 * destination with a way back now, the way a service and a process are: its
 * identity line with its state and its one command, then its views as the
 * view strip, named for what the two reads hold. Overview is the
 * two lists of what it needs and what it gives; Files is what its file list put
 * on the server; Manual its man page; Depends everything it needs, one line
 * each; Log the package manager's own record, narrowed to it. There is no
 * changelog view because no manager is asked for one.
 *
 * A verb's output is read here: the console opens under the identity line and
 * the package is read again when the run ends, so the line that said "Not
 * installed" says "Installed" without leaving.
 */
export function PackagePage() {
  const params = useParams<{ name: string }>()
  const name = decodeSegment(params.name)
  const [tab, setTab] = useDetailTab(PACKAGE_TABS, { remember: "packages.page.tab" })
  const hrefFor = useCallback((next: string) => packageHref(next, tab), [tab])

  const inventory = usePoll(async (signal) => {
    const answer = await get<PackageInventory>("/packages/", undefined, signal)
    // A failed package-manager read returns an empty list with a reason.
    // It cannot tell us that every dependency is missing.
    if (answer.error) throw new Error(answer.error)
    return answer
  }, 120_000)

  // The manual can take much longer than the package description. Each
  // answer belongs to this name and can be retried independently.
  const path = `/packages/${encodeURIComponent(name)}`
  const reading = usePoll((signal) => get<PackageDetail>(path, undefined, signal), 0, [name], {
    enabled: name !== "",
  })
  const [revision, setRevision] = useState(0)
  const usage = usePoll(
    (signal) => get<PackageUsage>(`${path}/usage`, undefined, signal),
    0,
    [name, revision],
    { enabled: name !== "" },
  )

  const refreshReading = reading.refresh
  const refreshUsage = usage.refresh
  const refreshInventory = inventory.refresh
  const refresh = useCallback(() => {
    refreshReading()
    refreshUsage()
    refreshInventory()
  }, [refreshReading, refreshUsage, refreshInventory])
  // A finished job may have replaced the manual and installed files. Never
  // pair the previous version's usage (or error) with the new description.
  const afterJob = useCallback(() => {
    setRevision((current) => current + 1)
    refreshReading()
    refreshInventory()
  }, [refreshReading, refreshInventory])
  const console_ = usePackageConsole(afterJob)

  // Keyed, so another package opens on its own state, never on this one's
  // pending install.
  return (
    <PackageMain
      key={name}
      refresh={refresh}
      name={name}
      reading={reading}
      usage={usage}
      inventory={inventory}
      console_={console_}
      tab={tab}
      setTab={setTab}
      hrefFor={hrefFor}
    />
  )
}

function PackageFrame({
  refresh,
  title,
  identity,
  children,
}: {
  refresh: () => void
  title: string
  identity?: React.ReactNode
  children: React.ReactNode
}) {
  return (
    <DetailPage
      name="Package"
      stateKey="package.page"
      refresh={refresh}
      back={BACK}
      title={title}
      identity={identity}
    >
      {children}
    </DetailPage>
  )
}

function PackageMain({
  refresh,
  name,
  reading,
  usage: usagePoll,
  inventory: inventoryPoll,
  console_,
  tab,
  setTab,
  hrefFor,
}: {
  refresh: () => void
  name: string
  reading: PollState<PackageDetail>
  usage: PollState<PackageUsage>
  inventory: PollState<PackageInventory>
  console_: ReturnType<typeof usePackageConsole>
  tab: PackageTab
  setTab: (tab: string) => void
  hrefFor: (name: string) => string
}) {
  const { can } = useAuth()
  const { confirm, dialog } = useConfirm()
  const [busy, setBusy] = useState(false)
  const detail = reading.data
  const error = detail ? undefined : reading.error
  const usage = usagePoll.error ? null : (usagePoll.data ?? null)
  const usageError = usagePoll.error ? errorMessage(usagePoll.error) : undefined
  const waitingForUsage = detail?.installed && usagePoll.loading
  const host = useHost()
  const inventory = inventoryPoll.data
  const installedOf = useMemo(() => installedLookup(inventory?.packages), [inventory])
  const row = installedOf(name)

  // A run started somewhere else (the Install on a search result) is still
  // this package's run: the page attaches to it rather than offering a second
  // Install over the first.
  const running = console_.recent?.find(
    (job) =>
      job.status === "running" &&
      job.kind.startsWith("packages.") &&
      (job.target ?? "").split(", ").includes(name),
  )
  const attach = console_.attach
  // Once each: a run the reader dismissed must not come back because the
  // list of jobs is five seconds behind the console.
  const attachedOnce = useRef(new Set<string>())
  useEffect(() => {
    if (!running || attachedOnce.current.has(running.id)) return
    attachedOnce.current.add(running.id)
    attach(running)
  }, [running, attach])

  const job = console_.job
  const mine = job && (job.target ?? "").split(", ").includes(name) ? job : null
  const acting = mine?.status === "running" ? mine : null

  const start = useCallback(
    async (path: string, body: object) => {
      setBusy(true)
      try {
        const started = await post<Job>(path, body)
        attachedOnce.current.add(started.id)
        attach(started)
      } finally {
        setBusy(false)
      }
    },
    [attach],
  )
  const install = () =>
    void start("/packages/install", { packages: [name] }).catch((err) =>
      notify.error("Could not start the install", err),
    )
  const remove = (purge: boolean) =>
    confirm({
      title: purge ? `Remove ${name} and its configuration` : `Remove ${name}`,
      confirmLabel: "Remove",
      description: purge ? (
        <>
          <p>
            Removes the package <b>and deletes the files it put in /etc</b>. Anything you edited
            there — a config file you spent an afternoon on — goes with it.
          </p>
          <p className="text-muted-foreground">
            Dependencies that were only installed for this are removed too.
          </p>
        </>
      ) : (
        <>
          <p>
            Removes the package and the dependencies that were only there for it. Configuration in
            /etc is left where it is.
          </p>
          <p className="text-muted-foreground">
            Installing it again from the same repository puts it back.
          </p>
        </>
      ),
      action: async () => {
        await start("/packages/remove", { packages: [name], purge })
        return "reported"
      },
    })

  if (error) {
    const notFound = error instanceof ApiError && [400, 404].includes(error.status)
    return (
      <PackageFrame refresh={refresh} title={name || "Package"}>
        {notFound ? (
          <EmptyState
            icon={Puzzle}
            title={`No package named ${name || "that"}`}
            description="Neither this host nor its repositories know the name. It may be misspelt, or the index may be older than the package."
            action={
              <div className="flex flex-wrap items-center justify-center gap-2">
                <Button size="sm" variant="outline" asChild>
                  <Link href={`/packages?q=${encodeURIComponent(name)}`}>Search for it</Link>
                </Button>
                <Link href="/packages" className="text-body font-medium text-brand hover:underline">
                  Back to the packages
                </Link>
              </div>
            }
          />
        ) : (
          <ErrorState error={error} onRetry={reading.refresh} retryable />
        )}
      </PackageFrame>
    )
  }

  const canInstall = can("system.admin")
  // Removing is a loss as well as a run: the route asks for both.
  const canRemove = canInstall && can("destructive")
  const upgradable = detail?.upgradable
  const security = Boolean(upgradable && row?.security)
  const unknownUpdate = !inventory && inventoryPoll.error
  const verbs: Verb[] =
    detail?.installed && !detail.protected && canRemove
      ? [
          {
            key: "remove",
            label: "Remove",
            icon: Trash,
            danger: true,
            disabled: busy || Boolean(acting),
            run: () => remove(false),
          },
          ...(inventory?.canPurge
            ? [
                {
                  key: "purge",
                  label: "Remove and purge",
                  icon: Trash,
                  danger: true,
                  disabled: busy || Boolean(acting),
                  run: () => remove(true),
                },
              ]
            : []),
        ]
      : []
  const needs = detail ? needsOf(detail).length : 0
  const counts: Partial<Record<PackageTab, number>> = {
    files: detail?.installed && usage ? filesCount(usage) : undefined,
    depends: needs,
  }
  const product = platformProduct(host?.platform) ?? managerProduct(inventory?.manager)
  const sits = (
    <PackageNeighbours
      detail={detail}
      usage={usage}
      usageError={usageError}
      installedOf={installedOf}
      inventoryRead={Boolean(inventory)}
      hrefFor={hrefFor}
      onTab={setTab}
    />
  )

  return (
    <PackageFrame
      refresh={refresh}
      title={name}
      identity={
        <>
          <IdentityHeader
            label={`About ${name}`}
            slot="package-identity"
            className="border-b-0 pb-0"
            logo={
              <ProductLogo
                id={packageProduct(name)}
                fallback={sectionGlyph(detail?.section ?? row?.section)}
                className="size-10 rounded-lg [&_img]:size-6"
              />
            }
            title={<span className="min-w-0 truncate font-mono">{name}</span>}
            state={
              !detail ? (
                <TextShimmer className="text-body">Reading the package…</TextShimmer>
              ) : acting ? (
                <span className="inline-flex items-center gap-1.5 text-body font-medium">
                  <StatusDot tone="notice" />
                  <TextShimmer>{`${runWord(acting, detail.installed)}…`}</TextShimmer>
                </span>
              ) : (
                <>
                  <Status
                    verdict={detail.installed ? "ok" : "notice"}
                    label={detail.installed ? "Installed" : "Not installed"}
                    className="text-body"
                  />
                  {upgradable && (
                    <Status
                      verdict={security ? "warning" : "notice"}
                      label={
                        unknownUpdate
                          ? "Update type unknown"
                          : security
                            ? "Security update"
                            : "Update available"
                      }
                      className="text-body"
                    />
                  )}
                </>
              )
            }
            command={
              detail && canInstall && (!detail.installed || upgradable) ? (
                <Button
                  size="sm"
                  pending={busy}
                  disabled={Boolean(acting)}
                  onClick={install}
                  title={upgradable ? `Update to ${upgradable}` : undefined}
                >
                  {upgradable ? (
                    <ArrowCircleUp className="size-3.5" />
                  ) : (
                    <Download className="size-3.5" />
                  )}
                  {upgradable ? "Update" : "Install"}
                </Button>
              ) : undefined
            }
            menu={verbs.length > 0 && <VerbMenu verbs={verbs} label={`Actions on ${name}`} />}
            facts={
              // The same rows whatever a package says about itself, so the views
              // under the line do not move when it lands. One line from `sm`: the
              // version it is at and the one an update lands on, its size, then
              // what it is, which gives way. On a phone the description goes
              // under the figures.
              <span className="flex w-full min-w-0 flex-col gap-y-1 sm:flex-row sm:items-center sm:gap-x-3">
                <FactLine nowrap className="sm:shrink-0">
                  {/* A flex row, as the line it was: the version in mono and the
                      update's arrow stand on one centre line. */}
                  <Fact className="flex items-center">
                    <span className="flex max-w-full min-w-0 items-center gap-x-3">
                      {detail ? (
                        <span
                          className="min-w-0 truncate font-mono text-foreground"
                          title={detail.installedVersion ?? detail.version}
                        >
                          {detail.installedVersion ?? detail.version ?? "—"}
                        </span>
                      ) : (
                        <span>&nbsp;</span>
                      )}
                      {upgradable && (
                        <span
                          className="inline-flex shrink-0 items-center gap-1.5"
                          title={`${security ? "A security update" : "An update"} to ${upgradable} is waiting`}
                        >
                          <ArrowRight aria-hidden className="size-3" />
                          <span className="sr-only">update to</span>
                          <VersionTo
                            from={detail?.installedVersion}
                            to={upgradable}
                            security={security}
                          />
                        </span>
                      )}
                    </span>
                  </Fact>
                  {detail?.size ? (
                    <Fact className="numeric shrink-0">
                      {bytes(detail.size)} {detail.installed ? "on disk" : "once installed"}
                    </Fact>
                  ) : null}
                </FactLine>
                {detail?.summary && (
                  <span aria-hidden className="text-faint max-sm:hidden">
                    ·
                  </span>
                )}
                <span className="min-w-0 truncate" title={detail?.summary}>
                  {detail?.summary || "\u00a0"}
                </span>
              </span>
            }
          />
          <PackageConsole
            job={console_.job}
            lines={console_.lines}
            onDismiss={console_.dismiss}
            onCancel={console_.cancel}
          />
        </>
      }
    >
      {inventoryPoll.error &&
        (inventory ? (
          <StaleNotice
            reading="package inventory"
            error={inventoryPoll.error}
            lastSuccess={inventoryPoll.lastSuccess}
            refresh={inventoryPoll.refresh}
          />
        ) : (
          <ErrorState
            what="the package inventory"
            error={inventoryPoll.error}
            onRetry={inventoryPoll.refresh}
          />
        ))}
      <Tabs value={tab} onValueChange={setTab} className="gap-0">
        <ViewTabList
          label={`Views of ${name}`}
          views={VIEWS.map((view) => ({ ...view, count: counts[view.key] }))}
          value={tab}
          sticky
        />

        <TabsContent value="overview" className="pt-2">
          {detail ? (
            <PackageOverview
              detail={detail}
              sits={sits}
              came={
                row && inventory && inventory.explicitCount > 0
                  ? row.explicit
                    ? "by hand"
                    : "as a dependency"
                  : undefined
              }
              essential={Boolean(detail.essential || row?.essential)}
            />
          ) : (
            sits
          )}
        </TabsContent>
        <TabsContent value="files" className="pt-6">
          {tab === "files" &&
            (detail && !waitingForUsage ? (
              <PackageFiles
                usage={usage}
                installed={detail.installed}
                error={usageError}
                onRetry={usagePoll.refresh}
                onInstall={canInstall && !acting ? install : undefined}
              />
            ) : (
              <LoadingRows rows={6} />
            ))}
        </TabsContent>
        <TabsContent value="manual" className="pt-6">
          {tab === "manual" &&
            (detail && !waitingForUsage ? (
              <PackageManual
                usage={usage}
                installed={detail.installed}
                error={usageError}
                onRetry={usagePoll.refresh}
                onInstall={canInstall && !acting ? install : undefined}
              />
            ) : (
              <LoadingRows rows={6} />
            ))}
        </TabsContent>
        <TabsContent value="depends" className="pt-6">
          {tab === "depends" &&
            (detail ? (
              <PackageDepends
                detail={detail}
                installedOf={installedOf}
                inventoryRead={Boolean(inventory)}
                hrefFor={hrefFor}
              />
            ) : (
              <LoadingRows rows={6} />
            ))}
        </TabsContent>
        <TabsContent value="log" className="flex flex-col pt-4">
          {/* Keyed on the package so another package starts a clean pane. */}
          {tab === "log" && <PackageLogView key={name} product={product} about={name} />}
        </TabsContent>
      </Tabs>
      {dialog}
    </PackageFrame>
  )
}

/** What the manager is doing to the package, as the identity line says it. */
function runWord(job: Job, installed: boolean) {
  if (job.kind === "packages.remove") return "Removing"
  return installed ? "Updating" : "Installing"
}
