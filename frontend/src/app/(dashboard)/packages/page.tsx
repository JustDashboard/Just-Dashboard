"use client"

import { Suspense, useEffect, useRef, useState } from "react"
import { useRouter, useSearchParams } from "next/navigation"
import {
  ArrowCircleUp,
  CloudDownload,
  Puzzle,
  RefreshClockwise,
  ShieldCheck,
} from "@/components/icons"
import { ApiError, get, post } from "@/lib/api"
import { notify } from "@/lib/toast"
import { bytes, plural, relativeTime } from "@/lib/format"
import { cn } from "@/lib/utils"
import type { Job, PackageInventory, UpdateReport } from "@/lib/types"
import { useViewState } from "@/lib/view-state"
import { usePoll } from "@/hooks/use-poll"
import { useHost } from "@/hooks/use-metrics"
import { useAuth } from "@/hooks/use-auth"
import { ConfirmDialog, type ConfirmRequest } from "@/components/confirm-dialog"
import { Fact } from "@/components/fact-line"
import { IdentityHeader, platformName } from "@/components/identity-header"
import { InstallPanel } from "@/components/packages/install-panel"
import { InstalledView } from "@/components/packages/installed-view"
import {
  PackageConsole,
  packageOperations,
  usePackageConsole,
} from "@/components/packages/package-operations"
import { RebootStatus, UpdatesView } from "@/components/packages/updates-view"
import { upgradeDescription } from "@/components/packages/upgrade-description"
import { managerProduct } from "@/components/packages/marks"
import { packageHref } from "@/components/packages/inventory"
import { usePackageFilter } from "@/components/packages/use-package-filter"
import { Workspace, WorkspaceHelp } from "@/components/workspace/workspace"
import { Page, PageContext } from "@/components/page"
import { Panel, PanelBody, PanelHeader } from "@/components/panel"
import { platformProduct } from "@/components/product-logo"
import {
  PANEL_INSET,
  VIEW_SCROLL,
  ViewBody,
  ViewHead,
  ViewInstead,
} from "@/components/security/view-frame"
import { MissingThing } from "@/components/missing-thing"
import { Stale } from "@/components/stale"
import { ErrorState } from "@/components/state"
import { PackageLogView } from "@/components/packages/lazy-log-view"
import { LoadingRows } from "@/components/loading"
import { Status } from "@/components/status-dot"
import { ViewTabs } from "@/components/tabs"
import { Button } from "@/components/ui/button"
import { TabsContent } from "@/components/ui/tabs"
import { TextShimmer } from "@/components/ui/text-shimmer"
import { VerbMenu, type VerbSpec } from "@/components/verbs"

/**
 * Reading page (§15). The distribution, size and freshness belong to the
 * identity line, the counts to their views and filters. One column and one
 * scroll area serve all four views. Only the log needs its own pane.
 */
type View = "installed" | "updates" | "install" | "log"

const VIEWS: { key: View; label: string }[] = [
  { key: "installed", label: "Installed" },
  { key: "updates", label: "Updates" },
  { key: "install", label: "Add software" },
  { key: "log", label: "Log" },
]

// The address may name a package or a search, which the App Router only
// hands out inside a Suspense boundary.
export default function PackagesRoute() {
  return (
    <Suspense>
      <PackagesArrival />
    </Suspense>
  )
}

/**
 * What the address asks for before the page is drawn. `?package=` opened the
 * sheet a package's detail used to be; a package has a page now, and the old
 * address lands on it. `?q=` is a search handed over from another page ("Find
 * FRR in Packages"), which opens Add software on it.
 */
function PackagesArrival() {
  const search = useSearchParams()
  const router = useRouter()
  const legacy = search.get("package")
  useEffect(() => {
    if (legacy) router.replace(packageHref(legacy))
  }, [legacy, router])
  if (legacy) return null
  return <PackagesPage asked={search.get("q")} />
}

function PackagesPage({ asked }: { asked: string | null }) {
  const { can } = useAuth()
  const [pendingUpgrade, setPendingUpgrade] = useState<"security" | "all" | null>(null)
  const [remembered, setView] = useViewState<View>("packages.tab", "installed")
  const [applying, setApplying] = useState(false)
  // A search handed over in the address is a complete question: it opens Add
  // software on it, and the address is cleaned so a reload is not the same
  // question again.
  useEffect(() => {
    if (!asked) return
    setView("install")
    const url = new URL(window.location.href)
    url.searchParams.delete("q")
    window.history.replaceState(null, "", `${url.pathname}${url.search}`)
  }, [asked, setView])
  // Until the reader picks a view themselves, the search is what the page is
  // on. Kept here rather than read from the address each time: the address is
  // cleaned before the inventory lands and the search box is drawn.
  const [handed, setHanded] = useState(asked)
  const [seen, setSeen] = useState(asked)
  if (asked !== seen) {
    setSeen(asked)
    if (asked) setHanded(asked)
  }
  const view: View = handed ? "install" : remembered
  const choose = (next: View) => {
    setHanded(null)
    setView(next)
  }

  const inventory = usePoll(async (signal) => {
    const answer = await get<PackageInventory>("/packages/", undefined, signal)
    // A manager can return a reason instead of rows even on a successful HTTP read.
    if (answer.available && answer.error) throw new Error(answer.error)
    return answer
  }, 120000)
  const updates = usePoll(async (signal) => {
    const answer = await get<UpdateReport>("/packages/updates", undefined, signal)
    if (answer.error) throw new Error(answer.error)
    return answer
  }, 300000)

  const reread = () => {
    inventory.refresh()
    updates.refresh()
  }
  const console_ = usePackageConsole(reread)
  // The header stays in reach even hundreds of rows down. Reveal the
  // selected console once, without moving the list on every output line.
  const scroller = useRef<HTMLDivElement>(null)
  const jobId = console_.job?.id
  useEffect(() => {
    if (jobId) scroller.current?.scrollTo({ top: 0 })
  }, [jobId])
  const data = inventory.data
  const report = updates.data
  const list = usePackageFilter(data)

  const host = useHost()

  const upgrade = (securityOnly: boolean) => setPendingUpgrade(securityOnly ? "security" : "all")
  const upgradeRequest = (securityOnly: boolean): ConfirmRequest => ({
    title: securityOnly ? "Install security updates" : "Upgrade all packages",
    confirmLabel: securityOnly ? "Install" : "Upgrade",
    tone: "command",
    description: (
      <>
        <p>
          {upgradeDescription(data?.manager ?? report?.manager, securityOnly)} Affected services may
          restart.
        </p>
        <p className="text-muted-foreground">The upgrade keeps running if you leave this page.</p>
      </>
    ),
    action: async (phrase) => {
      setApplying(true)
      try {
        const job = await post<Job>("/packages/upgrade", undefined, {
          confirm: phrase,
          query: { security: securityOnly },
        })
        console_.attach(job)
        // The server accepted the job. Its console reports the outcome.
        return "reported"
      } finally {
        setApplying(false)
      }
    },
  })

  // Fetching a new index is not an upgrade and asks for no confirmation: it
  // writes a cache of signed metadata and changes nothing that is installed.
  const refreshIndex = async () => {
    setApplying(true)
    try {
      console_.attach(await post<Job>("/packages/refresh", {}))
    } catch (err) {
      notify.error("Could not refresh the package index", err)
    } finally {
      setApplying(false)
    }
  }

  const canRefresh = Boolean(data?.canRefresh) && can("service.control")
  const upgradeCount = report?.packages.length ?? data?.upgradeCount ?? 0
  const securityCount = report?.securityFiltering ? report.securityCount : 0
  const canUpgrade =
    can("destructive") &&
    data?.available &&
    !inventory.error &&
    report?.available &&
    !updates.error &&
    upgradeCount > 0
  // A poll can withdraw an upgrade while the confirmation is open. Forget
  // the choice so a later successful check cannot reopen the old dialog.
  if (
    pendingUpgrade &&
    !applying &&
    (!canUpgrade || (pendingUpgrade === "security" && !securityCount))
  ) {
    setPendingUpgrade(null)
  }
  const product = platformProduct(host?.platform) ?? managerProduct(data?.manager)
  const busy = applying || console_.running
  // A week is where an index stops being current enough to trust for "what is
  // available": the archive moves daily, and the timer that keeps it fresh is
  // the first thing to stop on a server nobody logs into.
  //
  // Measured against the server's own reading of the inventory rather than
  // against this browser's clock — both timestamps then come from the same
  // machine, so a laptop with the wrong date does not put a warning on a host
  // that refreshed an hour ago.
  const indexStale = Boolean(
    data?.indexAge &&
    new Date(data.readAt).getTime() - new Date(data.indexAge).getTime() > 7 * 24 * 60 * 60 * 1000,
  )

  // What the inventory takes on disk, as the line's fact: the manager's own
  // total where it reports one, or the packages' sizes summed.
  const installedSize = Math.max(
    (data?.packages ?? []).reduce((n, p) => n + Math.max(p.size ?? 0, 0), 0),
    data?.totalSize ?? 0,
  )
  const operations = packageOperations(console_)
  const menu: VerbSpec[] = [
    { key: "reread", label: "Re-read", icon: RefreshClockwise, run: reread },
    ...operations,
  ]
  if (canUpgrade) {
    if (securityCount > 0) {
      menu.push({
        key: "security",
        label: "Install security updates",
        icon: ShieldCheck,
        disabled: busy,
        run: () => void upgrade(true),
      })
    }
    menu.push({
      key: "upgrade",
      label: `Upgrade all ${upgradeCount}`,
      icon: ArrowCircleUp,
      disabled: busy,
      run: () => void upgrade(false),
    })
  }
  const missingManager =
    data?.available === false ||
    (inventory.error instanceof ApiError && inventory.error.code === "not_installed")
  const showViews = !missingManager && (Boolean(data) || !inventory.error)
  const log = view === "log" && showViews
  const failed = Boolean(updates.error || (report && !report.available))
  const content = (
    <div
      className={cn(
        "flex min-w-0 flex-col gap-6",
        showViews && "pb-8",
        // The views' scroll box clips, so the first field's focus ring needs
        // the 4px it stands out by inside it. The box itself has no padding.
        showViews && !log && "pt-1",
        log &&
          "min-h-[22rem] flex-1 max-sm:min-h-80 max-sm:pb-0 max-sm:[&_[data-slot=pane]]:rounded-none",
      )}
    >
      <PackageConsole
        job={console_.job}
        lines={console_.lines}
        onDismiss={console_.dismiss}
        onCancel={console_.cancel}
      />
      {missingManager ? (
        <MissingThing
          icon={Puzzle}
          title="No supported package manager"
          step={<Button onClick={reread}>Check again</Button>}
        >
          This server needs apt, dnf, yum, zypper, pacman or apk to manage packages.
        </MissingThing>
      ) : inventory.error && !data ? (
        <>
          <ErrorState
            what="installed packages"
            error={inventory.error}
            onRetry={inventory.refresh}
          />
          {/* An interrupted transaction can make the database unreadable.
                    The host's log is still useful for finding out why. */}
          <Panel>
            <PanelHeader title="Package log" />
            <PanelBody flush>
              <PackageLogView product={product} />
            </PanelBody>
          </Panel>
        </>
      ) : !data ? (
        <LoadingRows rows={8} label="Reading packages" />
      ) : (
        <>
          <Stale
            form="strip"
            subject="installed packages"
            error={inventory.error}
            onRetry={inventory.refresh}
          />
          {view === "installed" && <InstalledView data={data} list={list} />}
          {view === "updates" && (
            <UpdatesView
              updates={updates}
              installed={data.packages}
              applying={busy}
              onUpgrade={canUpgrade ? upgrade : undefined}
            />
          )}
          {view === "install" && (
            <InstallPanel
              available={data.canInstall}
              asked={handed}
              onJob={console_.attach}
              observedJob={console_.job}
              onSettled={reread}
            />
          )}
          {log && <PackageLogView product={product} fill />}
        </>
      )}
    </div>
  )
  return (
    <Workspace
      name="Packages"
      refresh={reread}
      escape={() => {
        if (view !== "installed") return false
        if (list.software) {
          list.setSoftware("")
          return true
        }
        if (!list.query) return false
        list.setQuery("")
        return true
      }}
    >
      <Page fill="workspace" rise>
        <ConfirmDialog
          request={pendingUpgrade && upgradeRequest(pendingUpgrade === "security")}
          onOpenChange={(open) => !open && setPendingUpgrade(null)}
        />
        <PageContext title="Packages" />
        {showViews ? (
          <>
            <ViewHead>
              <IdentityHeader
                label="About packages"
                oneLine
                loading={!data}
                mark={product}
                fallback={Puzzle}
                // The name the line lands on, from the start: a sentence in
                // the title's size took two lines on a phone and moved the
                // views when the packages arrived.
                title={host?.platform ? platformName(host) : "Packages"}
                state={
                  !data ? (
                    true
                  ) : report?.rebootRequired ? (
                    <RebootStatus packages={report.rebootPackages} />
                  ) : (
                    <UpdatesVerdict
                      failed={failed}
                      checking={!report}
                      security={securityCount}
                      waiting={upgradeCount}
                    />
                  )
                }
                command={
                  canRefresh ? (
                    <Button size="sm" disabled={busy} onClick={() => void refreshIndex()}>
                      <CloudDownload className="size-3.5" />
                      Refresh index
                    </Button>
                  ) : undefined
                }
                menu={
                  <>
                    <VerbMenu
                      verbs={menu}
                      label="Package actions"
                      phoneTitle={operations.length ? "Package actions" : undefined}
                    />
                    <span className="max-sm:hidden">
                      <WorkspaceHelp compact />
                    </span>
                  </>
                }
                facts={
                  !data ? (
                    <TextShimmer>Reading the package database…</TextShimmer>
                  ) : (
                    <>
                      {indexStale && <Fact className="text-warning">Index out of date</Fact>}
                      {report?.rebootRequired && failed && (
                        <Fact className="text-warning">Could not read updates</Fact>
                      )}
                      {report?.rebootRequired && !failed && securityCount > 0 && (
                        <Fact className="numeric text-warning">
                          {plural(securityCount, "security update")}
                        </Fact>
                      )}
                      <Fact className="numeric font-medium text-foreground">
                        {data.packages.length.toLocaleString()} packages
                      </Fact>
                      {installedSize > 0 && (
                        <Fact className="numeric">{bytes(installedSize)} installed</Fact>
                      )}
                      {data.indexAge && <Fact>index refreshed {relativeTime(data.indexAge)}</Fact>}
                      <Fact>read {relativeTime(data.readAt)}</Fact>
                    </>
                  )
                }
              />
            </ViewHead>
            <ViewBody>
              <ViewTabs
                pageViews
                rootClassName="min-h-0 flex-1"
                label="Package views"
                value={view}
                onValueChange={choose}
                views={VIEWS.map((entry) => ({
                  ...entry,
                  count:
                    entry.key === "installed"
                      ? data?.packages.length
                      : entry.key === "updates" && !failed
                        ? upgradeCount
                        : undefined,
                  countRoom:
                    entry.key === "installed" ? 3 : entry.key === "updates" ? 2 : undefined,
                }))}
              >
                {/* A long inventory and a search in the catalogue never share a scroll offset. */}
                <TabsContent
                  key={view}
                  value={view}
                  ref={scroller}
                  className={cn(
                    VIEW_SCROLL,
                    PANEL_INSET,
                    "flex flex-col",
                    log ? "max-sm:-ml-(--page-inset) max-sm:px-0" : "-mt-1",
                  )}
                >
                  {content}
                </TabsContent>
              </ViewTabs>
            </ViewBody>
          </>
        ) : (
          <ViewInstead>{content}</ViewInstead>
        )}
      </Page>
    </Workspace>
  )
}

function UpdatesVerdict({
  failed,
  checking,
  security,
  waiting,
}: {
  failed: boolean
  checking: boolean
  security: number
  waiting: number
}) {
  if (failed)
    return <Status verdict="warning" label="Could not read updates" className="text-body" />
  if (checking) return <TextShimmer className="text-body">Checking updates…</TextShimmer>
  if (security)
    return (
      <Status verdict="warning" label={plural(security, "security update")} className="text-body" />
    )
  if (waiting)
    return (
      <Status
        verdict="notice"
        label={`${plural(waiting, "update")} waiting`}
        className="text-body"
      />
    )
  return <Status verdict="ok" label="Up to date" className="text-body" />
}
