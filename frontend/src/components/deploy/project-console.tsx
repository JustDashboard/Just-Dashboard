"use client"

import { Explain } from "@/components/explain"
import { get } from "@/lib/api"
import { relativeTime } from "@/lib/format"
import type { ContainerDetail } from "@/lib/types"
import Link from "@/components/link"
import { useSearchParams } from "next/navigation"
import { cn } from "@/lib/utils"
import { useAuth } from "@/hooks/use-auth"
import { usePoll } from "@/hooks/use-poll"

import { Pane, PaneFooter } from "@/components/panel"
import { ProductGlyph } from "@/components/product-logo"
import { Status } from "@/components/status-dot"
import { Tag } from "@/components/tag"
import { TerminalViewport } from "@/components/terminal/terminal-frame"
import { XtermPane } from "@/components/xterm-pane"
import { Button } from "@/components/ui/button"
import {
  DEFAULT_CHOICE,
  execQuery,
  healthReading,
  restartsLabel,
  runsAsRoot,
} from "@/components/deploy/console-session"
import { useProject } from "@/components/deploy/project-context"
import { EmptyStep, ProjectEmpty } from "@/components/deploy/project-empty"
import { serviceProduct } from "@/components/deploy/service-product"
import { GameConsole } from "@/components/deploy/game/console"

/**
 * The shell's height. From `xl` the project shell holds this page to the
 * window (`Page fill="xl"`, as Logs fills its page), so the pane takes what is
 * left under the header, down to the foot, and a fixed offset no longer
 * leaves ground under it. Below `xl` the page scrolls, and the pane is the
 * window less the header's 17.5rem: never shorter than a usable terminal,
 * never taller than a readable one. The page's skeleton takes the same.
 * On touch, TerminalViewport fits the live shell inside that space when
 * the keyboard covers part of it.
 */
export const CONSOLE_HEIGHT =
  "h-[clamp(26rem,calc(100dvh-17.5rem),48rem)] xl:h-auto xl:min-h-[26rem] xl:flex-1"

/**
 * A shell inside the running release — or, for a game server, the game's own
 * console — never a second way into a container the Docker owner does not
 * already audit.
 */
export function ProjectConsole() {
  const project = useProject()
  if (project.detail.deployment.profile === "game") {
    return <GameConsole projectId={project.projectId} />
  }
  return <DockerConsole />
}

/**
 * The shell, as one working region sized to the window: a single 40px strip
 * says what it is inside — the container drawn as its product, its name and
 * which release it belongs to — and the
 * terminal takes the rest. Two strips stacked before the first line of output
 * were 76px of chrome on a phone.
 *
 * Where a shell cannot open, the page says so as Runtime does for a release
 * with no containers — the project's mark, one sentence, where to look next —
 * in the height the shell would take, so the page is one shape either way.
 */
function DockerConsole() {
  const { can } = useAuth()
  const project = useProject()
  const search = useSearchParams()
  const { runtime, deployment } = project.detail
  const services = runtime?.status === "available" ? runtime.services : []
  const running = services.filter((service) => service.state === "running")
  const preferred = running.find((service) => service.liveRelease) ?? running[0]
  const selected = search.get("service")
  const service = running.find((item) => item.containerId === selected) ?? preferred
  // The restart count and the image's user are not on the runtime list; they
  // are the container's own, and the strip says what it shows without them.
  const containerId = service?.containerId
  const detail = usePoll<ContainerDetail>(
    (signal) =>
      get(`/docker/containers/${encodeURIComponent(containerId ?? "")}`, undefined, signal),
    30_000,
    [containerId],
    { enabled: containerId !== undefined && can("terminal") },
  ).data
  // Undefined for a release the list has not brought yet: its id is not its number.
  const releaseNumber = (releaseId: number) =>
    project.releases.find((release) => release.id === releaseId)?.number
  const product = (image: string | undefined) =>
    serviceProduct(image, deployment.sourceKind, project.product)

  const base = `/deploy/${project.projectId}`
  if (!can("terminal")) {
    return (
      <ProjectEmpty className={CONSOLE_HEIGHT} title="A shell here needs the terminal capability">
        <EmptyStep href={`${base}/logs`}>Logs</EmptyStep>
      </ProjectEmpty>
    )
  }
  if (runtime?.status !== "available") {
    return (
      <ProjectEmpty
        className={CONSOLE_HEIGHT}
        title="Docker did not answer, so there is no container to open"
        reason={runtime?.reason}
      >
        <EmptyStep href={`${base}/runtime`}>Runtime</EmptyStep>
        <EmptyStep href="/docker">Docker</EmptyStep>
      </ProjectEmpty>
    )
  }
  if (!service) {
    return (
      <ProjectEmpty
        className={CONSOLE_HEIGHT}
        title="No running container"
        reason="A shell opens inside the live release once one is running."
      >
        <EmptyStep href={`${base}/runtime`}>Runtime</EmptyStep>
      </ProjectEmpty>
    )
  }

  const health = healthReading(service.health)
  const started = relativeTime(service.startedAt)
  const number = releaseNumber(service.releaseId)
  const root = runsAsRoot(DEFAULT_CHOICE.runAs, detail?.user)
  const destination = (
    <>
      Inside <span className="font-id">{service.name}</span>
      {number !== undefined && <span className="numeric"> · release #{number}</span>}
    </>
  )

  return (
    <TerminalViewport className={CONSOLE_HEIGHT}>
      <Pane className="@container/console flex-1">
        <XtermPane
          key={service.containerId}
          flush
          minimalToolbar
          path={`/docker/containers/${service.containerId}/exec`}
          query={execQuery(DEFAULT_CHOICE)}
          className="min-h-0 flex-1"
          headerContent={
            <>
              <ProductGlyph id={product(service.image)} className="mx-1 @max-xs/console:hidden" />
              <span className="min-w-0 truncate font-id text-xs text-muted-foreground">
                {service.name}
                <span className="@max-xl/console:sr-only"> · deployment shell</span>
              </span>
              <Status
                tone={service.liveRelease ? "running" : "stopped"}
                label={
                  service.liveRelease
                    ? "Live"
                    : number !== undefined
                      ? `Release #${number}`
                      : "Other release"
                }
                className="mx-1.5 shrink-0 @max-xs/console:mx-0"
              />
              {root && <Tag tone="warning">root</Tag>}
              <span className="mx-1.5 flex items-center gap-3 text-xs whitespace-nowrap text-muted-foreground @max-3xl/console:hidden">
                {health && <Status tone={health.tone} label={health.label} />}
                {started !== "—" && <span className="numeric">Started {started}</span>}
                {detail && (
                  <span className={cn("numeric", detail.restartCount > 0 && "text-warning")}>
                    {restartsLabel(detail.restartCount)}
                  </span>
                )}
              </span>
            </>
          }
        />
        <PaneFooter className="@max-3xs/console:compact-toolbar pointer-coarse:py-0">
          {/* Keep one line for the shell. Its help always shows the full
              destination. A narrow footer leaves the words to the head, which
              names the container already. */}
          <p className="flex min-w-0 flex-1 items-center gap-1.5 text-hint text-muted-foreground">
            <span className="min-w-0 truncate @max-md/console:sr-only">{destination}</span>
            <Explain label="What this shell reaches" layout="control">
              <span className="block wrap-anywhere">{destination}</span>
              Commands run inside the container, not on the host. The next release replaces this
              container, and this shell and anything written in it go with it.
            </Explain>
          </p>
          <div className="flex max-w-full shrink-0 flex-wrap items-center gap-1">
            <Button size="xs" variant="ghost" asChild>
              <Link href={`${base}/logs?service=${service.containerId}`}>Logs</Link>
            </Button>
            <Button size="xs" variant="ghost" asChild>
              <Link href={`/docker/containers/${service.containerId}`}>Open in Docker</Link>
            </Button>
          </div>
        </PaneFooter>
      </Pane>
    </TerminalViewport>
  )
}
