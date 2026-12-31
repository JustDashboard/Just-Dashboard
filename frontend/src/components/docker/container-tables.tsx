"use client"

import { Fragment } from "react"
import Link from "@/components/link"
import { useRouter } from "next/navigation"
import { Route, Warning } from "@/components/icons"
import { useAuth } from "@/hooks/use-auth"
import type { ContainerDetail, PortRoute, PortSite } from "@/lib/types"
import { cn } from "@/lib/utils"
import { Explain } from "@/components/explain"
import { Section } from "@/components/section"
import { Status } from "@/components/status-dot"
import { Tag } from "@/components/tag"
import { Button } from "@/components/ui/button"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import {
  ROW_NAME,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { Definition } from "@/components/docker/explain"
import { publishedPathHref } from "@/components/docker/published-binding"
import { networkHref } from "@/components/docker/networks"
import { networkRows, portAccess, portRows, type PortRow } from "@/components/docker/container"

/** What a firewall's verdict means for a port Docker published, in words. */
export function firewallWords(route: PortRoute | undefined): { word: string; tone?: "warning" } {
  if (!route || !route.firewall.known) return { word: "not read" }
  const { firewall } = route
  const backend = firewall.backend ?? "the firewall"
  // The API omits a false enabled flag and reports an inactive firewall as allowed.
  if (firewall.enabled === false || (!firewall.enabled && firewall.verdict === "allowed"))
    return { word: `${backend} is off` }
  if (firewall.dockerBypass && firewall.verdict === "denied")
    return { word: `Bypasses ${backend}`, tone: "warning" }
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
 * A binding is read from host to container. Keep both ends on a phone, on
 * one line above the route, so a long proxy name still has the whole row.
 * Beside Networks the firewall may fit only under the access verdict.
 */
const OWN_MAPPING = "hidden @xl/ports:table-cell"
const OWN_FIREWALL = "hidden @3xl/ports:table-cell"

export function PortsTable({
  detail,
  routes,
}: {
  detail: Pick<ContainerDetail, "id" | "exposure">
  routes?: PortRoute[]
}) {
  const { can } = useAuth()
  const rows = portRows(detail.exposure ?? [], routes).filter((row) => row.hostPort !== undefined)
  if (rows.length === 0) return null
  // Tracing reads the host's iptables and firewall.
  const trace = can("system.admin") && rows.some((row) => row.trace)
  const bypassed = rows.some(
    ({ route }) => route?.firewall.dockerBypass && route.firewall.verdict === "denied",
  )
  const skippable = rows.some(({ route }) => route?.reach === "external" && route.vhost)
  return (
    <div className="@container/ports flex min-w-0 flex-col gap-3">
      <Section grouped title={<Definition name="port">Ports</Definition>} count={rows.length}>
        {/* At large type put Trace below the mapping so the binding stays pressable. */}
        <Table aria-label="Published ports" className="table-fixed @max-3xs/ports:block">
          <TableHeader className="@max-3xs/ports:sr-only">
            <TableRow>
              <TableHead className={cn(OWN_MAPPING, "w-44 pl-5 @4xl/ports:w-52")}>
                Host binding
              </TableHead>
              <TableHead className={cn(OWN_MAPPING, "w-24 px-2 @4xl/ports:w-28")}>
                Container
              </TableHead>
              <TableHead className="px-2 @max-xl/ports:pl-5">
                <span className="@xl/ports:hidden">Host → container</span>
                <span className="hidden @xl/ports:inline">Access</span>
              </TableHead>
              <TableHead className={cn(OWN_FIREWALL, "w-40 px-2 @4xl/ports:w-1/4")}>
                Firewall
              </TableHead>
              {trace && <TableHead label="Actions" className="w-20 @xl/ports:w-22" />}
            </TableRow>
          </TableHeader>
          <TableBody className="@max-3xs/ports:block">
            {rows.map((row) => {
              const reach = portAccess(row)
              const { route } = row
              const firewall = route?.firewall.known
                ? firewallWords(route)
                : { word: "Firewall unknown" }
              const inside = `${row.containerPort}/${row.protocol}`
              const firewallTone =
                firewall.tone === "warning" ? "text-warning" : "text-muted-foreground"
              return (
                <TableRow
                  key={row.key}
                  title={route?.reasoning}
                  className="@max-3xs/ports:grid @max-3xs/ports:grid-cols-1 @max-3xs/ports:gap-y-2 @max-3xs/ports:px-3 @max-3xs/ports:py-3 @max-3xs/ports:[&>td]:h-auto @max-3xs/ports:[&>td]:p-0"
                >
                  <TableCell className={cn(OWN_MAPPING, "py-2.5 pr-2 pl-5")}>
                    <HostBinding row={row} />
                  </TableCell>
                  <TableCell className={cn(OWN_MAPPING, "px-2 py-2.5 font-id")}>{inside}</TableCell>
                  <TableCell
                    className={cn(
                      "px-2 py-3 @max-xl/ports:pl-5 pointer-coarse:h-12",
                      !trace && "pr-5 @3xl/ports:pr-2",
                    )}
                  >
                    <div className="mb-1.5 flex min-w-0 items-center gap-2 font-id @max-3xs/ports:flex-wrap @max-3xs/ports:gap-y-1 @xl/ports:hidden @max-3xs/ports:[&>:first-child]:basis-full">
                      <HostBinding row={row} />
                      <span className="shrink-0 text-muted-foreground">→</span>
                      <span className="shrink-0">{inside}</span>
                    </div>
                    <div className="flex h-4 min-w-0 items-center gap-2 @max-3xs/ports:h-auto @max-3xs/ports:flex-wrap @max-3xs/ports:gap-y-1 @max-3xs/ports:[&_.truncate]:wrap-anywhere @max-3xs/ports:[&_.truncate]:whitespace-normal">
                      <Status tone={reach.tone} label={reach.word} truncate className="min-w-0" />
                      {route?.reach === "proxied" && route.sites && route.sites.length > 1 && (
                        <MoreSites sites={route.sites} port={`${row.hostPort}/${row.protocol}`} />
                      )}
                      {route?.inferred && (
                        <Tag className="@xl/ports:@max-2xl/ports:hidden">inferred</Tag>
                      )}
                    </div>
                    <span
                      className={cn(
                        "mt-1 block truncate pl-3 text-hint @max-3xs/ports:pl-0 @max-3xs/ports:whitespace-normal @3xl/ports:hidden",
                        firewallTone,
                      )}
                    >
                      {firewall.word}
                    </span>
                  </TableCell>
                  <TableCell
                    className={cn(OWN_FIREWALL, "px-2 py-2.5", !trace && "pr-5", firewallTone)}
                  >
                    <span className="block truncate" title={firewall.word}>
                      {firewall.word}
                    </span>
                  </TableCell>
                  {trace && (
                    <TableCell className="py-2 pr-5 pl-1 text-right">
                      {row.trace && (
                        <Button
                          size="xs"
                          variant="outline"
                          className="pointer-coarse:min-w-11"
                          asChild
                        >
                          <Link
                            href={publishedPathHref(detail.id, row.trace)}
                            aria-label={`Trace the path to port ${row.hostPort}/${row.protocol}${row.trace.family === "inet6" ? " (IPv6)" : ""}`}
                          >
                            <Route aria-hidden className="size-3 @max-xl/ports:hidden" />
                            Trace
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
      </Section>
      {bypassed && (
        <p className="text-hint text-warning">
          <Warning aria-hidden className="message-mark" />
          Docker can bypass a firewall deny rule. Bind to loopback to restrict direct access.
        </p>
      )}
      {skippable && (
        <p className="text-hint text-warning">
          <Warning aria-hidden className="message-mark" />
          Direct connections may bypass the proxy. Bind to loopback to prevent this.
        </p>
      )}
    </div>
  )
}

/** Clip a long address before the port, with the full binding and its reasoning a tap away. */
function HostBinding({ row }: { row: PortRow }) {
  const port = `:${row.hostPort}`
  const address = row.published.slice(0, -port.length)
  const value = (
    <>
      <span className="truncate">{address}</span>
      <span className="shrink-0">{port}</span>
    </>
  )
  const style = "flex min-w-0 shrink font-id font-medium"
  if (!row.route?.reasoning && !row.ipv6 && row.published.length <= 16)
    return <span className={style}>{value}</span>
  return (
    <Explain
      face="term"
      className={cn(style, "max-w-full decoration-muted-foreground")}
      contentClassName="wrap-anywhere"
      label={`Published on ${row.published}`}
      entry={{
        title: (
          <span className="font-id wrap-anywhere">
            {row.published} → {row.containerPort}/{row.protocol}
          </span>
        ),
        body: row.route?.reasoning ?? portAccess(row).word,
      }}
    >
      {value}
    </Explain>
  )
}

/**
 * Every proxy site in front of a port, behind a quiet "+N" after the first:
 * two domains on one port are both a way in, and the row stays one line
 * with the first one named (rows never grow; the rest are a press away).
 */
export function MoreSites({ sites, port }: { sites: PortSite[]; port: string }) {
  return (
    <Popover phoneTitle={`Proxy sites for port ${port}`}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={`+${sites.length - 1} more. ${sites.length} proxy sites forward to port ${port}`}
          className="numeric hit-area min-w-6 shrink-0 rounded-sm text-hint text-muted-foreground focus-ring hover:text-foreground pointer-coarse:min-w-11"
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
                className="flex min-w-0 flex-col justify-center rounded-lg px-2 py-1.5 focus-ring hover:bg-row-hover in-[[data-screen-content]]:min-h-11"
              >
                <span className="truncate text-body font-medium in-[[data-screen-content]]:wrap-anywhere in-[[data-screen-content]]:whitespace-normal">
                  {site.name}
                </span>
                {site.url && (
                  <span className="truncate font-id text-hint text-muted-foreground in-[[data-screen-content]]:wrap-anywhere in-[[data-screen-content]]:whitespace-normal">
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
 * Show Docker's gateway even on the default bridge with no aliases. When the
 * panel is narrow, keep it with the address rather than losing it altogether.
 */
export function NetworksTable({
  detail,
}: {
  detail: Pick<ContainerDetail, "id" | "networkDetails">
}) {
  const router = useRouter()
  const rows = networkRows(detail)
  if (!rows.length) return null
  const gateway = rows.some((row) => row.gateway)
  const aliases = rows.some((row) => row.aliases.length)
  return (
    <Section
      grouped
      className="@container/networks"
      title={<Definition name="network">Networks</Definition>}
      count={rows.length}
    >
      <Table aria-label="Networks" className="table-fixed">
        <TableHeader>
          <TableRow>
            <TableHead className="w-2/5 pl-5 @xl/networks:w-1/3">Network</TableHead>
            <TableHead className={cn("px-2", aliases && "w-2/5 @xl/networks:w-1/4")}>
              Address
            </TableHead>
            {gateway && (
              <TableHead className="hidden px-2 @xl/networks:table-cell @xl/networks:w-1/4">
                Gateway
              </TableHead>
            )}
            {aliases && <TableHead className="pr-5 pl-2">Aliases</TableHead>}
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((row) => (
            <TableRow
              key={row.networkId || row.name}
              onActivate={() => router.push(networkHref(row.name))}
            >
              <TableCell className="py-3 pr-2 pl-5 pointer-coarse:h-11">
                <Link
                  {...ROW_NAME}
                  className="hit-area block rounded-sm font-medium focus-ring hover:underline"
                  href={networkHref(row.name)}
                  title={row.name}
                >
                  {/* Beside the address and its gateway a narrow name has two lines to stand
                      on, and breaks after a separator where it has one. */}
                  <span className="block wrap-anywhere whitespace-normal @xl/networks:truncate">
                    {row.name.split(/(?<=[_-])/).map((part, index) => (
                      <Fragment key={index}>
                        {index > 0 && <wbr />}
                        {part}
                      </Fragment>
                    ))}
                  </span>
                </Link>
              </TableCell>
              <TableCell className="px-2 py-3">
                <NetworkValues values={row.addresses} label={`Addresses on ${row.name}`} />
                {gateway && (
                  <span className="mt-1 block truncate text-hint text-muted-foreground @xl/networks:hidden">
                    {row.gateway ? (
                      <>
                        via <span className="font-id">{row.gateway}</span>
                      </>
                    ) : (
                      "No gateway"
                    )}
                  </span>
                )}
              </TableCell>
              {gateway && (
                <TableCell className="hidden px-2 py-3 font-id text-muted-foreground @xl/networks:table-cell">
                  <span className="block truncate" title={row.gateway}>
                    {row.gateway || "—"}
                  </span>
                </TableCell>
              )}
              {aliases && (
                <TableCell className="py-3 pr-5 pl-2 text-muted-foreground">
                  <NetworkValues values={row.aliases} label={`Aliases on ${row.name}`} alias />
                </TableCell>
              )}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </Section>
  )
}

/** Long literals and second addresses must also be available without hover. */
function NetworkValues({
  values,
  label,
  alias,
}: {
  values: string[]
  label: string
  alias?: boolean
}) {
  if (!values.length) return <span className="text-muted-foreground">—</span>
  // A phone has space for an IPv4 address, but only a short alias.
  if (values.length === 1 && values[0].length <= (alias ? 6 : 15))
    return (
      <span className="block truncate font-id" title={values[0]}>
        {values[0]}
      </span>
    )
  return (
    <Explain
      face="term"
      className="flex max-w-full min-w-0 items-center gap-1.5 pointer-coarse:min-w-11"
      contentClassName="wrap-anywhere"
      label={label}
      entry={{
        title: label,
        body: (
          <ul className="space-y-1 font-id">
            {values.map((value) => (
              <li className="wrap-anywhere" key={value}>
                {value}
              </li>
            ))}
          </ul>
        ),
      }}
    >
      <span className="truncate font-id">{values[0]}</span>
      {values.length > 1 && <span className="shrink-0 text-hint">+{values.length - 1}</span>}
    </Explain>
  )
}
