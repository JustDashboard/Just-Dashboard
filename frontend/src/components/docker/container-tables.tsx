"use client"

import { useState } from "react"
import Link from "next/link"
import { Route, Warning } from "@/components/icons"
import { useAuth } from "@/hooks/use-auth"
import type { ContainerDetail, PortRoute, PortSite } from "@/lib/types"
import { cn } from "@/lib/utils"
import { Panel, PanelHeader } from "@/components/panel"
import { Status } from "@/components/status-dot"
import { Tag } from "@/components/tag"
import { Button } from "@/components/ui/button"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { Definition } from "@/components/docker/explain"
import {
  bindingFamily,
  PublishedPathSheet,
  type PublishedBinding,
} from "@/components/docker/published-path"
import { portRows, reachWords } from "@/components/docker/container"

/**
 * Whether the ports have room for Inside and Firewall as columns of their own,
 * read from the panel's width rather than the window's: beside Networks on a
 * wide screen the panel is narrower than alone on a laptop. Narrower, each is
 * the second line under its neighbour, every row two lines; wider, Reached and
 * Firewall share what is left and cut their words, so no row wraps to a third
 * line and nothing scrolls sideways.
 */
const OWN_COLUMN = "hidden @4xl/ports:table-cell"
const SECOND_LINE = "@4xl/ports:hidden"

/** What a firewall's verdict means for a port Docker published, in words. */
export function firewallWords(route: PortRoute | undefined): { word: string; tone?: "warning" } {
  if (!route || !route.firewall.known) return { word: "not read" }
  const { firewall } = route
  const backend = firewall.backend ?? "the firewall"
  if (firewall.enabled === false) return { word: `${backend} is off` }
  if (firewall.dockerBypass && firewall.verdict === "denied")
    return { word: `${backend} denies it, and Docker goes around`, tone: "warning" }
  switch (firewall.verdict) {
    case "allowed":
      return { word: `${backend} allows it` }
    case "denied":
      return { word: `${backend} denies it` }
    case "default":
      return { word: firewall.rule ? firewall.rule : `${backend} has no rule for it` }
    default:
      return { word: "not worked out" }
  }
}

/**
 * The published ports, each traced from its binding out through the reverse
 * proxy and the firewall: where it is reached from, and why.
 *
 * It was a run of port tags and, under them, a second list of the same ports
 * with the route each takes, each row three lines of prose. One table now,
 * read down its columns, with the reasoning on the row's title rather than
 * printed under every row — and the two sentences that change what an
 * operator does (the firewall does not apply; the proxy can be skipped) kept
 * as notices under it.
 */
export function PortsTable({
  detail,
  routes,
}: {
  detail: Pick<ContainerDetail, "id" | "exposure">
  routes?: PortRoute[]
}) {
  const { can } = useAuth()
  const [tracing, setTracing] = useState<PublishedBinding | null>(null)
  // The path reads the host's iptables and firewall, as the connection
  // investigator does, so it is an administrator's.
  const trace = can("system.admin")
  const rows = portRows(detail.exposure ?? [], routes).filter((row) => row.hostPort !== undefined)
  if (rows.length === 0) return null
  const bypassed = (routes ?? []).some(
    (route) => route.firewall.dockerBypass && route.firewall.verdict === "denied",
  )
  const skippable = (routes ?? []).some((route) => route.reach === "external" && route.vhost)

  return (
    <div className="@container/ports flex min-w-0 flex-col gap-3">
      <Panel
        // Framed: a table: the frame is the edge of its scroll (§2).
        framed
      >
        <PanelHeader
          title={<Definition name="port">Ports</Definition>}
          actions={<span className="numeric text-hint text-muted-foreground">{rows.length}</span>}
        />
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="pl-5">Published</TableHead>
              <TableHead className={OWN_COLUMN}>Inside</TableHead>
              <TableHead className={cn(!trace && "pr-5 @4xl/ports:pr-4")}>Reached</TableHead>
              <TableHead className={cn(OWN_COLUMN, !trace && "pr-5")}>Firewall</TableHead>
              {trace && (
                <TableHead className="pr-5">
                  <span className="sr-only">Actions</span>
                </TableHead>
              )}
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((row) => {
              const reach = reachWords(row)
              const firewall = firewallWords(row.route)
              return (
                <TableRow key={row.key} title={row.route?.reasoning}>
                  <TableCell className="py-2.5 pl-5 font-mono whitespace-nowrap">
                    {row.published}
                    <span className={cn("block text-hint text-muted-foreground", SECOND_LINE)}>
                      {row.containerPort}/{row.protocol}
                    </span>
                  </TableCell>
                  <TableCell
                    className={cn(
                      "numeric py-2.5 font-mono whitespace-nowrap text-muted-foreground",
                      OWN_COLUMN,
                    )}
                  >
                    {row.containerPort}/{row.protocol}
                  </TableCell>
                  <TableCell
                    className={cn(
                      "w-full max-w-0 py-2.5 @4xl/ports:w-1/2",
                      !trace && "pr-5 @4xl/ports:pr-4",
                    )}
                  >
                    {/* One line's height: a tag's line is half a pixel taller than
                        the status beside it, which made an inferred port's row the
                        one row taller than the rest. */}
                    <span className="flex h-[1lh] min-w-0 items-center gap-x-2">
                      <Status tone={reach.tone} label={reach.word} truncate className="min-w-0" />
                      {row.route?.reach === "proxied" && (row.route.sites?.length ?? 0) > 1 && (
                        <MoreSites
                          sites={row.route.sites!}
                          port={`${row.hostPort}/${row.protocol}`}
                        />
                      )}
                      {row.route?.inferred && (
                        <Tag className="hidden @lg/ports:inline-flex">inferred</Tag>
                      )}
                    </span>
                    <span
                      className={cn(
                        "block truncate text-hint",
                        SECOND_LINE,
                        firewall.tone === "warning" ? "text-warning" : "text-muted-foreground",
                      )}
                    >
                      {firewall.word}
                    </span>
                  </TableCell>
                  <TableCell
                    className={cn(
                      "max-w-0 py-2.5 @4xl/ports:w-1/2",
                      OWN_COLUMN,
                      !trace && "pr-5",
                      firewall.tone === "warning" ? "text-warning" : "text-muted-foreground",
                    )}
                  >
                    <span className="block truncate">{firewall.word}</span>
                  </TableCell>
                  {trace && (
                    <TableCell className="py-2 pr-5 text-right whitespace-nowrap">
                      {/* The verdict is the binding, proxy and firewall read together;
                          the path is every layer between the outside and the container,
                          with the ones nothing here can see said as unknown. */}
                      <Button
                        size="xs"
                        variant="outline"
                        aria-label={`Trace the path to port ${row.hostPort}/${row.protocol}`}
                        onClick={() =>
                          setTracing({
                            hostPort: row.hostPort!,
                            protocol: row.protocol,
                            family: bindingFamily(row.hostIp, row.ipv6),
                          })
                        }
                      >
                        <Route className="size-3" />
                        <span className="sr-only @lg/ports:not-sr-only">Trace</span>
                      </Button>
                    </TableCell>
                  )}
                </TableRow>
              )
            })}
          </TableBody>
        </Table>
      </Panel>
      <PublishedPathSheet
        container={detail.id}
        binding={tracing}
        onClose={() => setTracing(null)}
      />
      {/* The two facts that change what an operator does, one line each,
          with the reasoning on hover: a paragraph under the table was read
          once and skipped every visit after. */}
      {bypassed && (
        <p
          className="flex items-start gap-2 text-hint text-warning"
          title="Docker publishes a port with NAT rules that run before the firewall's own filter chain, so a rule denying the port has no effect on it."
        >
          <Warning aria-hidden className="mt-0.5 size-3.5 shrink-0" />
          The firewall cannot close a published port. Bind it to 127.0.0.1 instead.
        </p>
      )}
      {skippable && (
        <p
          className="flex items-start gap-2 text-hint text-muted-foreground"
          title="A port published on every interface and proxied can be reached directly, skipping what the proxy site enforces in front of it."
        >
          <Warning aria-hidden className="mt-0.5 size-3.5 shrink-0" />
          Reachable around the proxy. Bind it to 127.0.0.1 to leave the proxy the only way in.
        </p>
      )}
    </div>
  )
}

/**
 * Every proxy site in front of a port, behind a quiet "+N" after the first:
 * two domains on one port are both a way in, and the row stays one line
 * with the first one named (rows never grow; the rest are a press away).
 */
export function MoreSites({ sites, port }: { sites: PortSite[]; port: string }) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={`${sites.length} proxy sites forward to port ${port}`}
          className="numeric shrink-0 rounded-sm text-hint text-muted-foreground focus-ring hover:text-foreground"
        >
          +{sites.length - 1}
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[min(22rem,calc(100vw-2rem))] p-2">
        <ul aria-label={`Proxy sites for port ${port}`} className="flex flex-col">
          {sites.map((site) => (
            <li key={site.name}>
              <Link
                href={`/proxy/sites/${encodeURIComponent(site.name)}`}
                className="flex min-w-0 flex-col rounded-md px-2 py-1.5 focus-ring hover:bg-row-hover"
              >
                <span className="truncate text-body font-medium">{site.name}</span>
                {site.url && (
                  <span className="truncate font-mono text-hint text-muted-foreground">
                    {site.url}
                  </span>
                )}
              </Link>
            </li>
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  )
}

/**
 * The networks it is joined to, with the address and the names other
 * containers reach it by there. The container's own short id is always an
 * alias and says nothing, so it is left out.
 */
export function NetworksTable({
  detail,
}: {
  detail: Pick<ContainerDetail, "id" | "networkDetails">
}) {
  if (detail.networkDetails.length === 0) return null
  const short = detail.id.slice(0, 12)
  return (
    <Panel
      // Framed: a table: the frame is the edge of its scroll (§2).
      framed
      // Its width, not the window's, says whether the gateway has room:
      // beside Ports on a wide screen it is narrower than on a tablet.
      className="@container/networks"
    >
      <PanelHeader
        title={<Definition name="network">Networks</Definition>}
        actions={
          <span className="numeric text-hint text-muted-foreground">
            {detail.networkDetails.length}
          </span>
        }
      />
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead className="pl-5">Network</TableHead>
            <TableHead>Address</TableHead>
            <TableHead className="hidden @xl/networks:table-cell">Gateway</TableHead>
            <TableHead className="pr-5">Reached as</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {detail.networkDetails.map((network) => {
            const aliases = network.aliases.filter((name) => name !== short)
            return (
              <TableRow key={network.networkId || network.name}>
                {/* The name is held to a width and the aliases take what is
                    left, each cut and whole in its title, so the addresses sit
                    by the name and a long one never scrolls the table. */}
                <TableCell className="max-w-40 py-2.5 pl-5 font-medium @xl/networks:max-w-60">
                  <span className="block truncate" title={network.name}>
                    {network.name}
                  </span>
                </TableCell>
                <TableCell className="numeric py-2.5 font-mono">
                  {network.ipAddress || <span className="text-muted-foreground">none</span>}
                </TableCell>
                <TableCell className="numeric hidden py-2.5 font-mono text-muted-foreground @xl/networks:table-cell">
                  {network.gateway || "—"}
                </TableCell>
                <TableCell className="w-full max-w-0 py-2.5 pr-5 font-mono text-muted-foreground">
                  <span className="block truncate" title={aliases.join(", ") || undefined}>
                    {aliases.length > 0 ? aliases.join(", ") : "—"}
                  </span>
                </TableCell>
              </TableRow>
            )
          })}
        </TableBody>
      </Table>
    </Panel>
  )
}
