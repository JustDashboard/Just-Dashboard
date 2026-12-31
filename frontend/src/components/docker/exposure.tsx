"use client"

import { useId, useState, useSyncExternalStore } from "react"
import { External, Globe, Linked, LockClosed, Servers, Shield } from "@/components/icons"
import type { PortExposure } from "@/lib/types"
import { Tag } from "@/components/tag"
import { Explain } from "@/components/explain"
import { Button } from "@/components/ui/button"
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { useAuth } from "@/hooks/use-auth"
import { onThisServer, shareOf, useTailnetShares } from "@/hooks/use-tailnet-shares"
import { notify } from "@/lib/toast"
import { MonoValue } from "@/components/wire/mono-value"

/**
 * A published port, drawn so that the two cases that matter look different.
 *
 * `127.0.0.1:3000 → 3000` and `0.0.0.0:443 → 443` differ by one character and
 * by everything else. The first is reachable only by processes on this server,
 * including the reverse proxy in front of it; the second is offered to
 * anything that can route here. The old badge rendered them identically and
 * differed only in whether it was a link.
 *
 * The classification comes from the server — see dockerx/exposure.go — so this
 * component states it rather than deciding it, and the four surfaces that show
 * a port cannot drift apart.
 *
 * It is a `Tag`, like every other fixed property of a row: an icon carries the
 * scope and only the one worth catching — published on every interface — takes
 * a tone. The tinted fills these used to carry meant a container with six ports
 * published to localhost drew six coloured chips and the one open to the world
 * did not stand out at all.
 */

const SCOPE_STYLE = {
  all: { icon: Globe, tone: "warning" },
  private: { icon: Servers, tone: "default" },
  loopback: { icon: LockClosed, tone: "default" },
  internal: { icon: Shield, tone: "default" },
} as const

export function PortTag({
  port,
  containerId,
  className,
  expanded,
}: {
  port: PortExposure
  /** The container that publishes it, so a loopback port can be shared on the tailnet. */
  containerId?: string
  className?: string
  /** The count's popover has room to show the binding's reach beside it. */
  expanded?: boolean
}) {
  const style = SCOPE_STYLE[port.scope] ?? SCOPE_STYLE.internal
  const Icon = style.icon
  const summaryId = useId()
  const local = useOnThisServer()
  const url = portURL(port, local)

  const label =
    port.scope === "internal"
      ? `${port.containerPort}${port.protocol === "tcp" ? "" : `/${port.protocol}`}`
      : `${port.hostPort} → ${port.containerPort}`

  // A link to 127.0.0.1 opens the reader's own machine unless the page was
  // opened on this server. Anywhere else the port is offered on the tailnet.
  if (!local && containerId && shareable(port))
    return (
      <TailnetPortTag port={port} containerId={containerId} label={label} className={className} />
    )

  const body = (
    <Tag mono tone={style.tone} className={className}>
      <Icon className="size-2.5 shrink-0" />
      {label}
      {url && <External className="size-2.5 shrink-0 opacity-60" />}
    </Tag>
  )

  const link = url && (
    <a
      href={url}
      target="_blank"
      rel="noreferrer"
      aria-describedby={expanded ? summaryId : undefined}
      className="hit-area rounded-sm focus-ring transition-opacity hover:opacity-80"
    >
      {body}
    </a>
  )
  // A second preview on focus swallowed Escape after the reader paused on a link.
  if (expanded)
    return (
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
        {link || body}
        <span className="text-hint text-muted-foreground">{port.label}</span>
        <span id={summaryId} className="w-full text-hint wrap-anywhere text-muted-foreground">
          {port.summary}
        </span>
      </div>
    )

  // A port with no link is only its explanation, so it opens on the shared
  // toggletip a tap reaches. A linked port keeps the hover card: a tap is the
  // link's, and the label it opens on already says where it goes.
  if (!link)
    return (
      <Explain face="wrap" label={port.label} entry={{ title: port.label, body: port.summary }}>
        <button type="button" className="hit-area cursor-help rounded-sm focus-ring">
          {body}
        </button>
      </Explain>
    )
  return (
    <HoverCard openDelay={150}>
      <HoverCardTrigger asChild>{link}</HoverCardTrigger>
      <HoverCardContent className="w-80 space-y-1 text-xs leading-relaxed">
        <p className="text-body font-medium">{port.label}</p>
        <p className="text-muted-foreground">{port.summary}</p>
      </HoverCardContent>
    </HoverCard>
  )
}

/**
 * A loopback address is right only for a browser on this server, so it is a
 * link there and nowhere else. A port on every interface has no single correct host — the answer depends on
 * which of this machine's addresses the reader's browser can reach — so it
 * deliberately gets no link rather than one that leads somewhere else.
 */
function portURL(port: PortExposure, local: boolean): string | undefined {
  if (!port.hostPort) return undefined
  if ((port.scope === "loopback" && local) || port.scope === "private") {
    const host = port.ipv6 ? `[${port.hostIp}]` : (port.hostIp ?? "127.0.0.1")
    return `http://${host}:${port.hostPort}`
  }
  return undefined
}

/** Widest reach first, so a cell that can only show one shows the one that matters. */
const SCOPE_RANK: Record<PortExposure["scope"], number> = {
  all: 0,
  private: 1,
  loopback: 2,
  internal: 3,
}

/**
 * The port list for a table cell: most exposed first, the rest behind a count.
 *
 * `max` is a hard limit on *rows*, not a suggestion. A reverse proxy with six
 * published ports wrapped its cell onto three lines while every other cell in
 * the row was one or two, so one container in the list was half again as tall
 * as its neighbours and the table read as broken — the single most visible
 * defect on the containers page. Each extra port can itself be a link or
 * offer a tailnet share, so the count opens a keyboard-reachable popover.
 */
export function PortList({
  ports,
  containerId,
  max = 3,
}: {
  ports: PortExposure[]
  /** The container that publishes them, for the tailnet offer on a loopback port. */
  containerId?: string
  max?: number
}) {
  const published = ports
    .filter((p) => p.hostPort)
    .slice()
    .sort((a, b) => SCOPE_RANK[a.scope] - SCOPE_RANK[b.scope])
  if (published.length === 0) {
    return <span className="text-hint text-muted-foreground">not published</span>
  }
  const tags = published.map((port, index) => (
    <PortTag
      key={`${port.hostIp}-${port.hostPort}-${index}`}
      port={port}
      containerId={containerId}
      expanded={index >= max}
    />
  ))
  const rest = tags.slice(max)
  const more = `+${rest.length} more published port${rest.length === 1 ? "" : "s"}`
  return (
    <div className="flex min-w-0 items-center gap-1">
      {tags.slice(0, max)}
      {rest.length > 0 && (
        <Popover phoneTitle={more}>
          <PopoverTrigger asChild>
            <button
              type="button"
              aria-label={more}
              className="numeric hit-area min-w-6 shrink-0 rounded-sm text-hint font-medium text-muted-foreground focus-ring hover:text-foreground pointer-coarse:min-w-11"
            >
              +{rest.length}
            </button>
          </PopoverTrigger>
          <PopoverContent aria-label={more} className="flex w-72 flex-col items-start gap-6">
            {rest}
          </PopoverContent>
        </Popover>
      )}
    </div>
  )
}

const noSubscription = () => () => {}

/** Whether the page was opened on this server, where 127.0.0.1 is this server's. */
function useOnThisServer() {
  return useSyncExternalStore(
    noSubscription,
    () => onThisServer(window.location.hostname),
    () => false,
  )
}

/** What a share can reach: a TCP publication on 127.0.0.1, which the share's front forwards to. */
function shareable(port: PortExposure) {
  return (
    port.scope === "loopback" &&
    !port.ipv6 &&
    port.hostIp === "127.0.0.1" &&
    port.protocol === "tcp" &&
    Boolean(port.hostPort)
  )
}

/**
 * A loopback port seen from another machine. Its 127.0.0.1 address is this
 * server's alone, so instead of a link that opens the reader's own computer
 * it says so, and offers the port on the tailnet: tailscaled serves it on this
 * server's MagicDNS name and only devices on the tailnet reach it. A shared
 * port wears a link glyph, and its address is one press away.
 */
function TailnetPortTag({
  port,
  containerId,
  label,
  className,
}: {
  port: PortExposure
  containerId: string
  label: string
  className?: string
}) {
  const { can } = useAuth()
  const admin = can("system.admin")
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const shares = useTailnetShares()
  const share = shareOf(shares.data?.shares, containerId, port.hostPort)
  const status = shares.data?.status
  const live = Boolean(share?.published)
  const Icon = live ? Linked : LockClosed

  const run = async (work: () => Promise<unknown>, failure: string) => {
    setBusy(true)
    try {
      await work()
    } catch (err) {
      notify.error(failure, err)
    } finally {
      setBusy(false)
    }
  }
  const start = () =>
    run(() => shares.share(containerId, port.hostPort ?? 0), "The port could not be shared")
  const stop = () => share && run(() => shares.unshare(share.id), "The port is still shared")

  return (
    <Popover
      phoneTitle={live ? "Shared on your tailnet" : port.label}
      open={open}
      onOpenChange={setOpen}
    >
      <PopoverTrigger asChild>
        <button
          type="button"
          onClick={(event) => event.stopPropagation()}
          aria-label={`Port ${label}: ${live ? "shared on your tailnet" : port.label}`}
          className="hit-area rounded-sm focus-ring transition-opacity hover:opacity-80"
        >
          <Tag mono className={className}>
            <Icon className="size-2.5 shrink-0" />
            {label}
          </Tag>
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        aria-label={live ? "Shared on your tailnet" : port.label}
        onClick={(event) => event.stopPropagation()}
        className="w-80 space-y-2 text-xs leading-relaxed"
      >
        <p className="text-body font-medium phone-screen:hidden">
          {live ? "Shared on your tailnet" : port.label}
        </p>
        {share && live ? (
          <>
            <a
              href={share.url}
              rel="noopener noreferrer"
              className="block font-id wrap-anywhere underline-offset-2 hover:underline"
            >
              <MonoValue value={share.url} />
            </a>
            <p className="text-muted-foreground">
              Any device on your tailnet can open it, and nothing else can. It follows the container
              when it restarts or is deployed again.
            </p>
          </>
        ) : share ? (
          <p className="text-muted-foreground">{share.error || "Not on the tailnet right now."}</p>
        ) : (
          <>
            <p className="text-muted-foreground">
              Bound to 127.0.0.1:{port.hostPort}, so only this server can reach it, and that address
              opens your own computer, not this server.
            </p>
            {!status ? (
              <p className="text-muted-foreground">Checking Tailscale…</p>
            ) : !status.available ? (
              <p className="text-muted-foreground">
                {status.detail || "Tailscale is not running on this server."} Without it the port
                can be opened through an SSH tunnel to this server.
              </p>
            ) : admin ? (
              <p className="text-muted-foreground">
                Share it on your tailnet to open it from your other devices at{" "}
                <span className="font-id">{status.hostname}</span>. It stays off the internet.
              </p>
            ) : (
              <p className="text-muted-foreground">
                An administrator can share it on your tailnet to open it from other devices.
              </p>
            )}
          </>
        )}
        {admin && (share || status?.available) && (
          <div className="flex justify-end pt-1">
            {share ? (
              <Button size="sm" variant="outline" disabled={busy} onClick={stop}>
                Stop sharing
              </Button>
            ) : (
              <Button size="sm" disabled={busy} onClick={start}>
                Share on tailnet
              </Button>
            )}
          </div>
        )}
      </PopoverContent>
    </Popover>
  )
}
