"use client"

import Link from "next/link"
import { Box, Route, Warning } from "@/components/icons"
import { useAuth } from "@/hooks/use-auth"
import { cn } from "@/lib/utils"
import { Panel, PanelHeader } from "@/components/panel"
import { ProductGlyph, hasProductLogo } from "@/components/product-logo"
import { RowLink } from "@/components/row-link"
import { Status } from "@/components/status-dot"
import { Tag } from "@/components/tag"
import { Button } from "@/components/ui/button"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { Definition } from "@/components/docker/explain"
import { firewallWords, MoreSites } from "@/components/docker/container-tables"
import { reachWords } from "@/components/docker/container"
import { publishedPathHref } from "@/components/docker/published-binding"
import type { StackNetworkRow, StackPort } from "@/components/docker/stack-service-readings"

/**
 * Inside and Firewall as columns of their own only where the table is wide
 * enough, read from its own width: beside Networks on a wide screen it is
 * narrower than alone. Narrower, each is the second line of its neighbour.
 * The container page's Ports reads the same way (`container-tables.tsx`).
 */
const OWN_COLUMN = "hidden @4xl/ports:table-cell"
const SECOND_LINE = "@4xl/ports:hidden"

/**
 * How the stack is reached, said as the container page says it for one
 * container: the published ports, each traced to the service behind it and
 * out through the proxy and the firewall, then the networks its services are
 * on. It replaced the stack's wiring picture (`StackMap`, 8 Dec 2026: no
 * illustrations): every fact the picture drew is a cell here. A service on
 * the server's own network has no port to publish and no network to list,
 * and the one thing to know is said under the tables.
 */
export function StackReach({
  ports,
  networks,
  hostNetworked,
  productOf,
  onOpen,
}: {
  ports: StackPort[]
  networks: StackNetworkRow[]
  hostNetworked: string[]
  productOf: (service: string) => string | undefined
  onOpen: (service: string) => void
}) {
  if (ports.length === 0 && networks.length === 0 && hostNetworked.length === 0) return null
  return (
    <div className="flex min-w-0 flex-col gap-3">
      {(ports.length > 0 || networks.length > 0) && (
        <div className="grid min-w-0 items-start gap-8 @6xl/reading:has-[>:nth-child(2)]:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] [&>*]:min-w-0">
          {ports.length > 0 && (
            <StackPortsTable ports={ports} productOf={productOf} onOpen={onOpen} />
          )}
          {networks.length > 0 && (
            <StackNetworksTable networks={networks} productOf={productOf} onOpen={onOpen} />
          )}
        </div>
      )}
      {hostNetworked.length > 0 && (
        <p
          className="flex items-start gap-2 text-hint text-warning"
          title="A container on the host's network shares the server's own interfaces: Docker publishes nothing for it, and the firewall is all that stands in front of it."
        >
          <Warning aria-hidden className="mt-0.5 size-3.5 shrink-0" />
          {hostNetworked.join(", ")} {hostNetworked.length === 1 ? "is" : "are"} on the
          server&rsquo;s own network: every port {hostNetworked.length === 1 ? "it" : "they"} open
          is open on the server.
        </p>
      )}
    </div>
  )
}

/** A service as the product it runs, at a line's size; a box where it has no logo. */
export function ServiceGlyph({ product }: { product?: string }) {
  return hasProductLogo(product) ? (
    <ProductGlyph id={product} className="size-3.5 shrink-0" />
  ) : (
    <Box aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
  )
}

/** A service named in a cell: its product's glyph and its name, the button that opens it. */
function ServiceCell({
  service,
  productOf,
  onOpen,
}: {
  service: string
  productOf: (service: string) => string | undefined
  onOpen: (service: string) => void
}) {
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      <ServiceGlyph product={productOf(service)} />
      <RowLink
        title={service}
        onClick={() => onOpen(service)}
        className="hit-area overflow-visible text-body"
      >
        <span className="block truncate">{service}</span>
      </RowLink>
    </span>
  )
}

/**
 * The stack's published ports, one row a way in and the service behind it,
 * each traced through the proxy and the firewall by the stack's routes. A
 * port on every interface reads amber until the proxy or the firewall says
 * otherwise; the reasoning is the row's title.
 */
function StackPortsTable({
  ports,
  productOf,
  onOpen,
}: {
  ports: StackPort[]
  productOf: (service: string) => string | undefined
  onOpen: (service: string) => void
}) {
  const { can } = useAuth()
  // The path reads the host's iptables and firewall, so it is an administrator's.
  const trace = can("system.admin")
  const routes = ports.map((port) => port.route)
  const bypassed = routes.some(
    (route) => route?.firewall.dockerBypass && route.firewall.verdict === "denied",
  )
  const skippable = routes.some((route) => route?.reach === "external" && route.vhost)
  return (
    <div className="@container/ports flex min-w-0 flex-col gap-3">
      <Panel
        // Framed: a table that is a block on a reading page (D7), as a container's Ports is.
        framed
        aria-label="Ports"
      >
        <PanelHeader title={<Definition name="port">Ports</Definition>} count={ports.length} />
        {/* Below 32rem the address and destination share the first line.
            Exposure and firewall need the full row, even for a short host name. */}
        <Table className="@max-lg/ports:block">
          <TableHeader className="@max-lg/ports:sr-only">
            <TableRow>
              <TableHead className="pl-5">Published</TableHead>
              <TableHead>Service</TableHead>
              <TableHead className={cn(!trace && "pr-5 @4xl/ports:pr-4")}>Reached</TableHead>
              <TableHead className={cn(OWN_COLUMN, !trace && "pr-5")}>Firewall</TableHead>
              {trace && (
                <TableHead className="pr-5">
                  <span className="sr-only">Actions</span>
                </TableHead>
              )}
            </TableRow>
          </TableHeader>
          <TableBody className="@max-lg/ports:block">
            {ports.map((port) => {
              const scope =
                port.binding === "all"
                  ? "all"
                  : port.binding === "loopback"
                    ? "loopback"
                    : "private"
              const reach = reachWords({ scope, route: port.route })
              const firewall = firewallWords(port.route)
              return (
                <TableRow
                  key={port.key}
                  title={port.route?.reasoning}
                  className="@max-lg/ports:grid @max-lg/ports:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] @max-lg/ports:items-center @max-lg/ports:gap-x-3 @max-lg/ports:gap-y-1.5 @max-lg/ports:px-5 @max-lg/ports:py-3 @max-lg/ports:[&>td]:p-0"
                >
                  <TableCell className="py-2.5 pl-5 font-mono whitespace-nowrap @max-lg/ports:wrap-anywhere @max-lg/ports:whitespace-normal">
                    {port.published}
                    {port.protocol !== "tcp" && (
                      <span className="text-muted-foreground">/{port.protocol}</span>
                    )}
                  </TableCell>
                  <TableCell className="max-w-44 py-2.5">
                    <ServiceCell service={port.service} productOf={productOf} onOpen={onOpen} />
                    <span className="block font-mono text-hint text-muted-foreground">
                      port {port.containerPort}
                    </span>
                  </TableCell>
                  <TableCell
                    className={cn(
                      "w-full max-w-0 py-2.5 @max-lg/ports:col-span-full @max-lg/ports:row-start-2 @max-lg/ports:max-w-none @4xl/ports:w-1/2",
                      !trace && "pr-5 @4xl/ports:pr-4",
                    )}
                  >
                    {/* One line's height: a tag's line is half a pixel taller than
                        the status beside it, which made an inferred port's row the
                        one row taller than the rest. */}
                    <span className="flex h-[1lh] min-w-0 items-center gap-x-2 @max-lg/ports:h-auto">
                      <Status
                        tone={reach.tone}
                        label={reach.word}
                        truncate
                        className="min-w-0 @max-lg/ports:[&>.truncate]:wrap-anywhere @max-lg/ports:[&>.truncate]:whitespace-normal"
                      />
                      {port.route?.reach === "proxied" && (port.route.sites?.length ?? 0) > 1 && (
                        <MoreSites
                          sites={port.route.sites!}
                          port={`${port.hostPort}/${port.protocol}`}
                        />
                      )}
                      {port.route?.inferred && (
                        <Tag className="hidden @lg/ports:inline-flex">inferred</Tag>
                      )}
                    </span>
                    <span
                      className={cn(
                        "block truncate text-hint @max-lg/ports:pl-3 @max-lg/ports:wrap-anywhere @max-lg/ports:whitespace-normal",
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
                    <TableCell className="py-2 pr-5 text-right whitespace-nowrap @max-lg/ports:col-start-3 @max-lg/ports:row-start-1">
                      {port.containerId && (
                        <Button size="xs" variant="outline" asChild>
                          <Link
                            href={publishedPathHref(port.containerId, {
                              hostPort: port.hostPort,
                              protocol: port.protocol,
                              family: port.route?.hostIp?.includes(":") ? "inet6" : "inet",
                            })}
                            aria-label={`Trace the path to port ${port.hostPort}/${port.protocol}`}
                          >
                            <Route className="size-3" />
                            <span className="sr-only @lg/ports:not-sr-only">Trace</span>
                          </Link>
                        </Button>
                      )}
                    </TableCell>
                  )}
                </TableRow>
              )
            })}
          </TableBody>
        </Table>
      </Panel>
      {/* The two facts that change what an operator does, one line each with
          the reasoning on hover, as a container's Ports says them. */}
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
 * The networks the stack's services are on: the name compose gave it without
 * the project's prefix (the whole name on its title), its driver with
 * "internal" where nothing on it reaches out, and which services are on it.
 */
function StackNetworksTable({
  networks,
  productOf,
  onOpen,
}: {
  networks: StackNetworkRow[]
  productOf: (service: string) => string | undefined
  onOpen: (service: string) => void
}) {
  return (
    <Panel
      // Framed: a table that is a block on a reading page (D7).
      framed
      aria-label="Networks"
      className="@container/networks"
    >
      <PanelHeader
        title={<Definition name="network">Networks</Definition>}
        count={networks.length}
      />
      <Table className="@max-md/networks:block">
        <TableHeader className="@max-md/networks:sr-only">
          <TableRow>
            <TableHead className="pl-5">Network</TableHead>
            <TableHead>Driver</TableHead>
            <TableHead className="pr-5">Services</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody className="@max-md/networks:block">
          {networks.map((network) => (
            <TableRow
              key={network.name}
              className="@max-md/networks:grid @max-md/networks:grid-cols-[minmax(0,1fr)_auto] @max-md/networks:items-center @max-md/networks:gap-x-3 @max-md/networks:gap-y-1 @max-md/networks:px-5 @max-md/networks:py-3 @max-md/networks:[&>td]:p-0"
            >
              <TableCell className="max-w-40 py-2.5 pl-5 font-medium @xl/networks:max-w-60">
                <span className="block truncate" title={network.name}>
                  {network.short}
                </span>
              </TableCell>
              <TableCell className="py-2.5 whitespace-nowrap text-muted-foreground">
                {network.driver ?? <span className="text-faint">—</span>}
                {network.internal && <Tag className="ml-2">internal</Tag>}
              </TableCell>
              {/* One service is the button that opens it; several are their
                  names on one line, cut with the whole list on its title. */}
              <TableCell className="w-full max-w-0 py-2.5 pr-5 @max-md/networks:col-span-full @max-md/networks:max-w-none">
                {network.services.length === 1 ? (
                  <ServiceCell
                    service={network.services[0]}
                    productOf={productOf}
                    onOpen={onOpen}
                  />
                ) : (
                  <span className="block truncate" title={network.services.join(", ")}>
                    {network.services.join(", ")}
                  </span>
                )}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </Panel>
  )
}
