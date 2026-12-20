"use client"

import dynamic from "next/dynamic"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useParams, useRouter } from "next/navigation"
import { Layers, Pencil } from "@/components/icons"
import { notify } from "@/lib/toast"
import { get, post, ApiError } from "@/lib/api"
import type { ContainerDetail, PortRoute } from "@/lib/types"
import { usePoll } from "@/hooks/use-poll"
import { useAuth } from "@/hooks/use-auth"
import { ErrorState } from "@/components/state"
import { LoadingRows } from "@/components/loading"
import { useContainerControl, useContainerVerbs } from "@/components/docker/container-actions"
import type { ConfirmFn } from "@/components/docker/shared"
import { containerVerdict, killedForMemory, type Verdict } from "@/components/docker/container"
import { oomKilledIds, recentEntries } from "@/components/docker/containers"
import { ContainerIdentity, ContainerIdentityWaiting } from "@/components/docker/container-identity"
import { ContainerOverview, OVERVIEW_WAITING } from "@/components/docker/container-overview"
import { containerMounts } from "@/components/docker/storage"
import { useContainerEvents } from "@/components/docker/use-container-events"
import { useConfirm } from "@/components/confirm-dialog"
import { Page, PageContext } from "@/components/page"
import { useDetailTab } from "@/components/detail-page"
import { Workspace, WorkspaceHelp } from "@/components/workspace/workspace"
import { ViewTabList } from "@/components/tabs"
import { VerbMenu, type Verb } from "@/components/verbs"
import { IdentityVerbs } from "@/components/identity-header"
import { usePrompt } from "@/components/prompt-dialog"
import { cn } from "@/lib/utils"
import { Tabs, TabsContent } from "@/components/ui/tabs"

const loading = () => <LoadingRows rows={4} />
const ContainerUsageTab = dynamic(
  () => import("@/components/docker/container-usage-tab").then((m) => m.ContainerUsageTab),
  { ssr: false, loading },
)
const ContainerStorageTab = dynamic(
  () => import("@/components/docker/container-storage-tab").then((m) => m.ContainerStorageTab),
  { ssr: false, loading },
)
const ContainerShellTab = dynamic(
  () => import("@/components/docker/container-shell-tab").then((m) => m.ContainerShellTab),
  { ssr: false, loading },
)
const ContainerLogsTab = dynamic(
  () => import("@/components/docker/container-logs-tab").then((m) => m.ContainerLogsTab),
  { ssr: false, loading },
)
const ContainerEnvironmentTab = dynamic(
  () => import("@/components/docker/container-env-tab").then((m) => m.ContainerEnvironmentTab),
  { ssr: false, loading },
)
const ContainerConfiguration = dynamic(
  () => import("@/components/docker/container-configuration").then((m) => m.ContainerConfiguration),
  { ssr: false, loading },
)

/**
 * Every view a container's page has, in the strip's order. `inspect` is not
 * drawn: it was a tab of its own until 0.9.22 and is now a view of
 * Configuration, so an old link to it lands there.
 */
const VIEWS = [
  "overview",
  "usage",
  "logs",
  "env",
  "mounts",
  "configure",
  "shell",
  "inspect",
] as const
type View = (typeof VIEWS)[number]

/** The page's gutter, said once for the head, the strip and the reading views. */
const GUTTER = "px-(--page-inset) [--page-inset:1.25rem] md:[--page-inset:2rem]"

/**
 * One container, as a place of its own.
 *
 * It was a `SidePanel` over the container table until 2026-09-21, and then a
 * page with the Containers list beside it from `xl` as a rail. The operator
 * took the rail away on 8 Dec 2026 ("no need for it"): the page is the
 * container, its head and its views, the whole width of the sheet. The list
 * is one press back. The Alt+↑/↓ walk went with the rail, since it walked an
 * order nothing on the page showed any more.
 *
 * The head is the way back, then the container's line: its mark, name, state
 * and the facts that are not the expected answer, the one command and `⋯`.
 * Under it the views, in the address as `?tab=`. Overview, Usage and
 * Environment are read in the page's gutter; Logs, Storage, Configuration and
 * Shell are workbenches that run to the sheet's edges, as a deployment's Logs
 * does, so a log or a file listing gets the window rather than a box in it.
 */
export function ContainerPage() {
  const { id } = useParams<{ id: string }>()
  const refresh = useRef<() => void>(() => {})
  const onRefresh = useCallback((run: () => void) => {
    refresh.current = run
  }, [])
  return (
    <Workspace
      name="Container"
      stateKey={`container.${id}`}
      refresh={() => refresh.current()}
      search={false}
      rows={false}
    >
      <Page fill="workspace">
        <ContainerBody key={id} containerId={id} onRefresh={onRefresh} />
      </Page>
    </Workspace>
  )
}

function ContainerBody({
  containerId,
  onRefresh,
}: {
  containerId: string
  /** Hands the page what its refresh key reads again. */
  onRefresh: (run: () => void) => void
}) {
  const { can } = useAuth()
  const router = useRouter()
  const { confirm, dialog } = useConfirm()
  const detailPoll = usePoll(
    (signal) =>
      get<ContainerDetail>(
        `/docker/containers/${encodeURIComponent(containerId)}`,
        undefined,
        signal,
      ),
    10_000,
    [containerId],
  )
  const { data: detail, error, refresh: refreshDetail } = detailPoll
  // Which view a container opens on: the one asked for by the address, else
  // the one last left (somebody watching a deploy wants Logs every time).
  const [asked, setAsked] = useDetailTab(VIEWS, { remember: "docker.container.tab" })
  const running = detail?.state === "running"
  const shell = can("terminal") && running
  const tab: View =
    asked === "inspect" ? "configure" : asked === "shell" && detail && !shell ? "overview" : asked
  // The logs' view a press asked for (Events, from the Overview's Recent),
  // handed to the pane once, as a window is.
  const [logView, setLogView] = useState<string>()
  const setTab = useCallback(
    (next: string, view?: string) => {
      setLogView(view)
      setAsked(next)
    },
    [setAsked],
  )
  // Where each published port is reached from, for the Overview's ports. Read
  // once when the page opens, whatever the view, and polled only while the
  // Overview is open: each answer reads the host's firewall, which the other
  // views never show. Not read at all until the Overview opened, its first
  // look said "from every interface" in amber and moved the warning lines in
  // a moment later.
  const routes = usePoll<PortRoute[]>(
    (signal) =>
      get<PortRoute[]>(
        `/docker/containers/${encodeURIComponent(containerId)}/routes`,
        undefined,
        signal,
      ),
    tab === "overview" ? 10_000 : 0,
    [containerId],
  )
  // Its own events, for one question the inspect cannot answer alone: whether
  // an exit was the kernel's kill for memory (`oomKilledIds`, where the event
  // log's word wins over Docker's flag). Undefined while reading, so the line
  // never says Stopped, grey, and turns red a moment later. Only an exited
  // container's line asks it (`killedForMemory`), so a running one's views
  // other than the Overview and Usage, which read the same feed, read none.
  const events = useContainerEvents(detail?.state === "exited" ? detail.id : undefined)

  // Whether this page has ever had its container, so a 404 can be told apart
  // from a bad address.
  const loaded = useRef(false)
  // Set while Configuration replaces it: the old container is removed just
  // before the server answers, and a read of it answered 404 then sent the
  // page to the list, racing the move to the replacement.
  const replacing = useRef(false)
  const onReplacing = useCallback((on: boolean) => {
    replacing.current = on
  }, [])
  useEffect(() => {
    if (detail) loaded.current = true
    if (error instanceof ApiError && error.status === 404 && loaded.current && !replacing.current) {
      router.replace("/docker/containers")
    }
  }, [detail, error, router])

  // A failed read leaves it undefined, and the line falls back to Docker's
  // own flag (`killedForMemory`).
  const oomKilled = useMemo(
    () =>
      events.data && detail ? oomKilledIds(recentEntries(events.data.events), [detail]) : undefined,
    [events.data, detail],
  )
  const killed = Boolean(detail && killedForMemory(detail, oomKilled))
  const verdict = useMemo(
    () => (detail ? containerVerdict(detail, killed) : undefined),
    [detail, killed],
  )

  const refreshRoutes = routes.refresh
  const changed = useCallback(() => {
    refreshDetail()
    refreshRoutes()
  }, [refreshDetail, refreshRoutes])
  useEffect(() => onRefresh(changed), [onRefresh, changed])

  const views = detail
    ? [
        { key: "overview", label: "Overview" },
        { key: "usage", label: "Usage" },
        { key: "logs", label: "Logs" },
        {
          key: "env",
          label: "Environment",
          // What the container was given, as the tab's own head counts it:
          // the image's defaults are folded away under them.
          count: detail.env.length - (detail.imageEnv?.length ?? 0),
        },
        { key: "mounts", label: "Storage", count: containerMounts(detail).length },
        { key: "configure", label: "Configuration" },
        ...(shell ? [{ key: "shell", label: "Shell" }] : []),
      ]
    : []
  const reading = (view: View) =>
    cn("min-h-0 flex-1 overflow-y-auto", tab === view && "animate-rise")

  return (
    <>
      <div className={cn("flex min-w-0 shrink-0 flex-col gap-4 pt-5 md:pt-6", GUTTER)}>
        {/* The way back and the shortcuts' `?`, as every detail page opens. */}
        <PageContext
          back={{ href: "/docker/containers", label: "Containers" }}
          title={detail?.name ?? "Container"}
          actions={
            <span className="flex items-center max-sm:hidden">
              <WorkspaceHelp />
            </span>
          }
        />
        {detail && verdict ? (
          <ContainerHead
            detail={detail}
            verdict={verdict}
            confirm={confirm}
            onOpenTab={setTab}
            onChanged={changed}
          />
        ) : error ? null : (
          <ContainerIdentityWaiting />
        )}
      </div>

      {error && !detail && (
        <div className={cn("py-6", GUTTER)}>
          <ErrorState error={error} />
        </div>
      )}
      {!detail && !error && (
        // The strip's own box (its margin, its 40px and its hairline across
        // the sheet) and the Overview's padding, so neither moves when the
        // container lands: the hairline sat 4px lower, and inside the gutter.
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden" data-slot="container-waiting">
          <div
            aria-hidden
            className={cn("mt-3 box-content h-10 shrink-0 border-b border-hairline", GUTTER)}
          />
          <div className={cn(OVERVIEW_WAITING, GUTTER)}>
            <LoadingRows rows={6} />
          </div>
        </div>
      )}

      {detail && verdict && (
        <Tabs
          value={tab}
          onValueChange={(next) => setTab(next)}
          className="flex min-h-0 flex-1 flex-col gap-0"
        >
          <ViewTabList
            label={`Views of ${detail.name}`}
            primary={["overview", "logs", "configure", "shell"]}
            views={views}
            value={tab}
            className={cn("mt-3", GUTTER)}
          />

          <TabsContent value="overview" className={reading("overview")}>
            <div className={cn("mx-auto w-full max-w-[1440px] py-6 md:py-8", GUTTER)}>
              <ContainerOverview
                detail={detail}
                running={running}
                active={tab === "overview"}
                routes={routes.data}
                onUsage={() => setTab("usage")}
                onEvents={() => setTab("logs", "events")}
              />
            </div>
          </TabsContent>

          <TabsContent value="usage" className={reading("usage")}>
            <div className={cn("mx-auto w-full max-w-[1440px] py-6 md:py-8", GUTTER)}>
              <ContainerUsageTab key={detail.id} detail={detail} onLimitsSaved={changed} />
            </div>
          </TabsContent>

          <TabsContent value="env" className={reading("env")}>
            <div className={cn("mx-auto w-full max-w-[1440px] py-6 md:py-8", GUTTER)}>
              <ContainerEnvironmentTab detail={detail} onConfigure={() => setTab("configure")} />
            </div>
          </TabsContent>

          {/* The workbenches: the window's height, the sheet's edges. */}
          <TabsContent value="logs" className={WORKBENCH_PANE}>
            {tab === "logs" && <ContainerLogsTab detail={detail} view={logView} />}
          </TabsContent>

          <TabsContent value="mounts" className={WORKBENCH_PANE}>
            {tab === "mounts" && <ContainerStorageTab detail={detail} />}
          </TabsContent>

          <TabsContent value="configure" className={WORKBENCH_PANE}>
            {tab === "configure" && (
              <ContainerConfiguration
                detail={detail}
                confirm={confirm}
                onChanged={changed}
                onReplacing={onReplacing}
                initialView={asked === "inspect" ? "inspect" : "settings"}
              />
            )}
          </TabsContent>

          {shell && (
            <TabsContent value="shell" className={WORKBENCH_PANE}>
              {tab === "shell" && <ContainerShellTab detail={detail} />}
            </TabsContent>
          )}
        </Tabs>
      )}
      {dialog}
    </>
  )
}

/**
 * A workbench view's box (Logs, Storage, Configuration, Shell): a surface to
 * work in rather than a page to read, so it runs to the sheet's edges with
 * the window's height under the strip's hairline, draws no frame of its own
 * and owns its scrolling (`recipes/workbench.md`).
 */
const WORKBENCH_PANE = "flex min-h-0 flex-1 flex-col bg-card"

/**
 * The line the container's page opens on, with its verbs: the first of its
 * lifecycle as the one command (Restart, Start, Resume) and every other verb
 * behind ⋯ — Stop, the way to the stack that owns it, Rename, Pause, Copy id,
 * Remove. The logs and the shell are views of this page, so they stay tabs.
 *
 * Rename asks for the name in a dialog. On a compose container the dialog
 * says first that the next deploy puts the old name back.
 */
function ContainerHead({
  detail,
  verdict,
  confirm,
  onOpenTab,
  onChanged,
}: {
  detail: ContainerDetail
  verdict: Verdict
  confirm: ConfirmFn
  onOpenTab: (tab: string) => void
  onChanged: () => void
}) {
  const { can } = useAuth()
  const router = useRouter()
  const { pending, act } = useContainerControl(onChanged)
  const { prompt, dialog } = usePrompt()
  const lifecycle = useContainerVerbs({
    container: detail,
    confirm,
    act,
    onOpenTab,
    onChanged,
  })
  const busy = Boolean(pending[detail.id])
  const stack = detail.composeStack
  const verbs: Verb[] = lifecycle
    .filter((verb) => verb.key !== "logs" && verb.key !== "shell")
    .map((verb) => ({ ...verb, disabled: verb.progressive ? busy : undefined }))
  if (stack) {
    // After the lifecycle, before the rest: the stack is where its settings live.
    const at = verbs.findIndex((verb) => !verb.inline)
    verbs.splice(at < 0 ? verbs.length : at, 0, {
      key: "stack",
      label: "Open stack",
      icon: Layers,
      href: `/docker/stacks/${encodeURIComponent(stack)}`,
      internal: true,
      run: () => router.push(`/docker/stacks/${encodeURIComponent(stack)}`),
    })
  }
  if (can("service.control")) {
    const at = verbs.findIndex((v) => v.key === "copy-id")
    verbs.splice(at < 0 ? verbs.length : at, 0, {
      key: "rename",
      label: "Rename…",
      icon: Pencil,
      run: () =>
        prompt({
          title: "Rename container",
          label: "Name",
          initial: detail.name,
          verb: "Rename",
          mono: true,
          hint: stack ? (
            <span className="text-warning">
              Compose manages this container as part of <b>{stack}</b>, and the next deploy puts the
              old name back. Edit the compose file to keep a new one.
            </span>
          ) : undefined,
          validate: (name) =>
            !name.trim()
              ? "A container needs a name."
              : name === detail.name
                ? "That is its name now."
                : undefined,
          onSubmit: async (name) => {
            await post(`/docker/containers/${detail.id}/rename`, { name })
            notify.success(`Renamed to ${name}`)
            onChanged()
          },
          refusal: "Could not rename it",
        }),
    })
  }

  // The command is a lifecycle verb or nothing. Below `service.control` the
  // only verbs left are the way to the stack and Copy id, and the line drew
  // "Copy container id" in the brand face as the page's next step.
  const lead = verbs.some((verb) => verb.inline)
  return (
    <>
      <ContainerIdentity
        detail={detail}
        verdict={verdict}
        {...(lead
          ? IdentityVerbs({ verbs, name: detail.name })
          : {
              menu: verbs.length > 0 && (
                <VerbMenu verbs={verbs} label={`More actions for ${detail.name}`} />
              ),
            })}
      />
      {dialog}
    </>
  )
}
