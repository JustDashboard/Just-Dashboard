"use client"

import Link from "next/link"
import { Box } from "@/components/icons"
import { plural } from "@/lib/format"
import type { ContainerDetail } from "@/lib/types"
import { cn } from "@/lib/utils"
import { IdentityHeader } from "@/components/identity-header"
import { Fact } from "@/components/fact-line"
import { Skeleton } from "@/components/ui/skeleton"
import { ProductLogo, containerProduct } from "@/components/product-logo"
import { Status, StatusDot } from "@/components/status-dot"
import { useNow } from "@/hooks/use-now"
import {
  builtByProject,
  imageWords,
  restartWords,
  sinceWords,
  upWords,
  type Verdict,
} from "@/components/docker/container"

/**
 * The container as the thing it runs, with its state in the tile's corner,
 * the way the runtime map and the event feed draw a container.
 */
export function ContainerMark({
  detail,
  verdict,
  size = "lg",
}: {
  detail: Pick<ContainerDetail, "image" | "labels">
  verdict: Verdict
  size?: "lg" | "md"
}) {
  return (
    <span className="relative flex shrink-0">
      <ProductLogo
        id={containerProduct(detail)}
        fallback={Box}
        className={size === "lg" ? "size-12 rounded-xl [&_img]:size-7" : undefined}
      />
      <StatusDot tone={verdict.tone} live={verdict.live} corner="lg" />
    </span>
  )
}

/**
 * The line a container's page opens on, the one every destination in the
 * product opens on (`IdentityHeader`): the product it runs as its mark, its
 * name and state, and after it only the facts that are not the expected
 * answer (8 Dec 2026, "hide what's useless"): the image when the project did
 * not build it, the project and service, how long it has been up (ticking),
 * and its restarts once there are any. A restart policy that brings it back
 * is what a service has, so only "never restarted" is said; the id is Copy
 * id in the ⋯.
 */
export function ContainerIdentity({
  detail,
  verdict,
  command,
  menu,
}: {
  detail: ContainerDetail
  verdict: Verdict
  /** The one brand-faced command, from `IdentityVerbs`. */
  command?: React.ReactNode
  /** Every other verb, behind ⋯. */
  menu?: React.ReactNode
}) {
  const running = detail.state === "running"
  const now = useNow(1000, running)
  const up =
    running || detail.state === "paused"
      ? upWords(detail.startedAt, now)
      : sinceWords(detail.state, detail.status)
  const stack = detail.composeStack
  const image = imageWords(detail.image)
  const ownImage = builtByProject(detail.image, stack, detail.composeService)
  const policy = (detail.restartPolicy ?? "").split(":")[0]
  const neverRestarted = !policy || policy === "no"

  return (
    <IdentityHeader
      // The views strip under it draws the rule, so the line draws none of its own.
      className="animate-rise border-b-0 pb-0"
      logo={<ContainerMark detail={detail} verdict={verdict} />}
      title={detail.name}
      facts={
        <>
          {detail.restartCount >= 5 && (
            <Fact className="numeric text-warning">{plural(detail.restartCount, "restart")}</Fact>
          )}
          {!ownImage && (
            <Fact>
              <span className="inline-flex min-w-0 items-baseline font-mono" title={detail.image}>
                <span className="truncate">{image.name}</span>
                {/* A tag is short; a CI's `sha-…` one is cut at a length a
                    line of facts can hold rather than pushing the rest off. */}
                {image.tag && (
                  <span className="max-w-[24ch] shrink-0 truncate text-foreground">
                    {image.tag}
                  </span>
                )}
              </span>
            </Fact>
          )}
          {stack && (
            <Fact>
              <Link
                href={`/docker/stacks/${encodeURIComponent(stack)}`}
                title={ownImage ? `Built by ${stack} as ${detail.image}` : undefined}
                className="inline-flex min-w-0 items-center gap-1.5 rounded-sm focus-ring hover:text-foreground hover:underline"
              >
                <span className="truncate">
                  {stack}
                  {detail.composeService && (
                    <span className="text-faint"> · {detail.composeService}</span>
                  )}
                </span>
              </Link>
            </Fact>
          )}
          {up && <Fact className={cn("numeric", running && "text-foreground")}>{up}</Fact>}
          {neverRestarted && <Fact>{restartWords(detail.restartPolicy)}</Fact>}
          {detail.restartCount > 0 && detail.restartCount < 5 && (
            <Fact className="numeric">{plural(detail.restartCount, "restart")}</Fact>
          )}
        </>
      }
      // The state word beside the name and the verbs at the line's end, as
      // every detail page lays them (PGH-02).
      state={
        <span className="inline-flex min-w-0 items-baseline gap-2">
          <Status
            tone={verdict.tone}
            live={verdict.live}
            label={verdict.word}
            announce="Container state"
          />
          {verdict.detail && (
            <span className="truncate text-hint text-muted-foreground">{verdict.detail}</span>
          )}
        </span>
      }
      command={command}
      menu={menu}
    />
  )
}

/** The line at its loaded height while the container is read: a tile, a name and a run of facts. */
export function ContainerIdentityWaiting() {
  return (
    <IdentityHeader
      className="border-b-0 pb-0"
      loading
      state
      command
      logo={<Skeleton className="size-12 shrink-0 rounded-xl" />}
    />
  )
}
