"use client"

import { Box, type Icon } from "@/components/icons"
import type { HostInfo } from "@/lib/types"
import { Fact } from "@/components/fact-line"
import { IdentityHeader } from "@/components/identity-header"
import { platformProduct } from "@/components/product-logo"
import { WorkspaceHelp } from "@/components/workspace/workspace"
import { useMetricsValue } from "@/hooks/use-metrics"
import type { MetricsState } from "@/lib/metrics/store"

/**
 * The engine's name, as every Docker page says it: "Docker" and its version
 * after it in the weight of a fact. Four pages had three names for one daemon
 * ("Docker 29.2.0", "Docker Engine 29.2.0" and the server's hostname).
 */
export function DockerTitle({ version }: { version?: string }) {
  return (
    <span className="inline-flex max-w-full min-w-0 items-baseline gap-2 @max-3xs/identity:flex-col @max-3xs/identity:items-start @max-3xs/identity:gap-0">
      Docker{" "}
      {version && (
        // On an 18px line rather than the body's 20: set on the name's
        // baseline, the mono face's 20px line reached a pixel past the name's
        // 24, and the bands under the header stepped down as the version landed.
        <span className="max-w-full truncate font-mono text-body leading-4.5 font-normal text-muted-foreground">
          {version}
        </span>
      )}
    </span>
  )
}

/**
 * The line every Docker section page opens on, laid out as a project's header
 * (`IdentityHeader` with `state`): Docker as the mark, the page's name, its
 * verdict beside the name, Docker and its version as the first fact, the
 * server it runs on after it and the page's own facts after that, and at the
 * far end the page's one command with the shortcuts before it.
 *
 * The page's name is the title (PGH-16). The list pages opened on "Docker
 * 29.2.0" one after another, the h1 was for screen readers only, and with the
 * phone's sidebar closed nothing above the fold said which page this was. The
 * Overview, which is Docker itself, passes no `page` and keeps Docker as its
 * name.
 *
 * It is one component so the rule is written once: the Overview, Containers,
 * Stacks, Images, Volumes, Networks and Events all open on it.
 *
 * Its facts are one line at every width (`oneLine`): Docker's version, the
 * storage driver and the image count land after the list, and at a tablet's
 * width the last of them wrapped the line and moved the page down under the
 * reader. What has no room is left off whole from the end, so a page writes
 * its facts in the order they matter. The server, which every Docker page
 * repeats, stands after Docker's version from `lg` (first on the overview,
 * which has no version fact), where the line has room for it; below
 * `lg`, with the sidebar a column, a cloud host's name took the room first and
 * how many containers run was what went, so there it comes after the page's
 * own facts and is the first to go.
 */
export function DockerIdentity({
  page,
  version,
  host,
  hostDetail,
  fallback = Box,
  state,
  facts,
  controls,
  command,
  menu,
  className,
}: {
  /** The page's name ("Containers"), as the title; Docker becomes the first fact. */
  page?: string
  version?: string
  /**
   * The server, drawn as a fact from `sm`: after Docker's version from `lg`
   * (first on the overview, which has none), after the page's own facts below
   * it; a phone keeps the line to the page's own.
   */
  host?: Pick<HostInfo, "hostname" | "platform"> | { hostname?: string; platform?: string }
  /** What the server is, after its name: its distribution, on the page that says it. */
  hostDetail?: string
  /** The glyph on the tile when Docker's own logo cannot be drawn. */
  fallback?: Icon
  /** The page's verdict, a `Status` or a `VerdictButton` holding one. */
  state?: React.ReactNode
  facts: React.ReactNode
  /** What changes the page's reading — a window — before the command. */
  controls?: React.ReactNode
  /** The page's one brand-faced command. */
  command?: React.ReactNode
  menu?: React.ReactNode
  className?: string
}) {
  return (
    <IdentityHeader
      className={className}
      oneLine
      mark="docker"
      fallback={fallback}
      title={page ?? <DockerTitle version={version} />}
      state={
        state ?? (
          // The verdict's line, held open: on a phone it is a row of its own,
          // and the blocks under the line must not move when it lands.
          <span aria-hidden className="text-xs">
            &nbsp;
          </span>
        )
      }
      facts={
        <>
          {page && <Fact>{version ? `Docker ${version}` : "Docker"}</Fact>}
          {/* Second in the line from `lg`, drawn last below it (`order`), so
              the one line leaves it off before the page's own facts; one
              element, so a reader finds the server once. */}
          {host?.hostname && serverFact(host, hostDetail, "max-sm:hidden max-lg:order-last")}
          {facts}
        </>
      }
      command={
        <>
          <span className="max-sm:hidden">
            <WorkspaceHelp compact />
          </span>
          {controls}
          {command}
        </>
      }
      menu={menu}
    />
  )
}

/**
 * The server as a fact: its name, with what it is after it where the page
 * says so. A `Fact` itself rather than a component that draws one, so the
 * line reads it as a fact (`FactLine`) and its class reaches the fact's box.
 * It keeps its dot (`dotted`): on the overview, which has no Docker fact, it
 * is written first, and below `lg` it is drawn last, after a dot like any.
 */
function serverFact(
  host: { hostname?: string; platform?: string },
  detail: string | undefined,
  className: string,
) {
  return (
    <Fact product={platformProduct(host.platform)} className={className} dotted>
      {host.hostname}
      {detail && ` · ${detail}`}
    </Fact>
  )
}

const selectHost = (state: MetricsState) => state.host

/**
 * The server, for a Docker page that reads nothing else from the metrics
 * stream: it re-renders when the host changes, not on every frame.
 */
export function useDockerHost() {
  return useMetricsValue(selectHost) ?? undefined
}

/**
 * A verdict that narrows or opens something when pressed. A flex box, so the
 * button is as tall as the dot and word in it and the line does not grow when
 * the verdict lands.
 */
export function VerdictButton({
  pressed,
  label,
  onPress,
  children,
}: {
  pressed?: boolean
  label?: string
  onPress: () => void
  children: React.ReactNode
}) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      aria-label={label}
      onClick={onPress}
      className="inline-flex items-center rounded-sm focus-ring hover:underline"
    >
      {children}
    </button>
  )
}
