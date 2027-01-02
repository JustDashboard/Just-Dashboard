"use client"

import { Explain } from "@/components/explain"
import { Detail, DetailList } from "@/components/detail-list"
import { useMemo, useState } from "react"
import { useAuth } from "@/hooks/use-auth"
import { useNetworkColumns } from "@/components/network/use-network-columns"
import { IconAction } from "@/components/icon-action"
import { Pencil, Plus, Trash } from "@/components/icons"
import { del } from "@/lib/api"
import { plural } from "@/lib/format"
import { notify } from "@/lib/toast"
import type { NetworkRoute, NetworkRouting, NetworkRule } from "@/lib/types"
import { Select, SelectItem } from "@/components/ui/select"
import { cn } from "@/lib/utils"

import { Panel, PanelBody, PanelHeader } from "@/components/panel"
import { rowChosen } from "@/components/row-list"
import { EmptyNote } from "@/components/state"
import { Tag } from "@/components/tag"
import { ChipCount, ChipStrip, FilterChip } from "@/components/chips"
import { LogoGlyph } from "@/components/logo"
import { ProductGlyph } from "@/components/product-logo"
import { useConfirm } from "@/components/confirm-dialog"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import {
  stickyTableHeader,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { Cidr } from "@/components/address"
import {
  policyRows,
  routeRows,
  routeVia,
  ruleSelectors,
  ruleThen,
  type RouteRow,
} from "./route-reading"
import type { RouteFamily } from "./decision-reading"

const OWNER_PRODUCT: Partial<Record<NetworkRoute["owner"], string>> = {
  tailscale: "tailscale",
  docker: "docker",
  wireguard: "wireguard",
}

const OWNER_WORD: Record<NetworkRoute["owner"], string> = {
  kernel: "kernel",
  dhcp: "DHCP",
  tailscale: "Tailscale",
  docker: "Docker",
  wireguard: "WireGuard",
  "just-dashboard": "made here",
  system: "system",
}

// Measure inside the frame so the loading rows and their replacements
// agree even when the view list takes a column of its own.
const TABLES = {
  routes: { title: "Routes", minimum: "md" },
  rules: { title: "Policy rules", minimum: "sm" },
} as const

// The table selector and help have independent touch targets, also while loading.
const ROUTES_HEADER_GAP = "pointer-coarse:gap-y-6"

function useTableLayout(kind: keyof typeof TABLES) {
  const { title, minimum } = TABLES[kind]
  const { ref: body, wide } = useNetworkColumns(minimum)
  return { body, title, wide }
}

export type RouteTarget = {
  /** What was typed, trimmed. */
  text: string
  /** Per table: the routes covering it and the one that table selects. */
  matches: Map<number, { covering: NetworkRoute[]; selected?: NetworkRoute }>
  /** The table the kernel named for it, once it has been asked. */
  answered?: number
}

/**
 * Every route in one table, framed because it is a table (§2): where to, by
 * which hop, out of which device and from which source, the table it is in,
 * whose it is and its metric, a line each. There was a framed table per
 * routing table, each with its own header row, and a device cell that went to
 * two lines when a route had a source; the table is a column and a chip now,
 * and the device and its source share one mono line.
 *
 * A route the dashboard made can be edited and removed from its row; a
 * guarded one says why it stays behind the ⓘ where those would be. With a
 * target, the table holds the routes covering it, each table's own choice is
 * marked, and the row the kernel's answer came from is washed.
 */
export function RoutesTable({
  tables,
  hiddenLocal,
  target,
  onChanged,
  onEdit,
}: {
  tables: NetworkRouting["tables"]
  hiddenLocal: number
  target?: RouteTarget
  onChanged: () => void
  onEdit: (route: NetworkRoute, tableId: number) => void
}) {
  const { can } = useAuth()
  const { body, title, wide } = useTableLayout("routes")
  const changeable = can("system.admin") && can("destructive")
  const [chosen, setChosen] = useState<number>()
  const chosenTable = tables.find((table) => table.id === chosen)
  const scope = chosenTable?.id
  const { confirm, dialog } = useConfirm({ refresh: onChanged })

  const all = routeRows(tables)
  // A set, so a table of a few thousand routes is narrowed in one pass.
  const covered = target && new Set([...target.matches.values()].flatMap((m) => m.covering))
  const covering = covered ? all.filter((row) => covered.has(row.route)) : all
  const rows = scope === undefined ? covering : covering.filter((row) => row.table.id === scope)
  const counts = new Map<number, number>()
  for (const row of covering) counts.set(row.table.id, (counts.get(row.table.id) ?? 0) + 1)
  const selected = (row: RouteRow) => target?.matches.get(row.table.id)?.selected === row.route
  // The kernel's table, where it was asked; before that every table's choice counts alike.
  const answers = (row: RouteRow) =>
    selected(row) && (target?.answered === undefined || target.answered === row.table.id)

  const remove = (route: NetworkRoute) =>
    confirm({
      title: `Remove the route to ${route.destination}`,
      confirmLabel: "Remove",
      description: (
        <p>
          Traffic for <span className="font-id">{route.destination}</span> falls back to the next
          route that covers it, and the route is not made again at boot.
        </p>
      ),
      action: async () => {
        await del(`/network/routing/routes/${route.id}`)
        notify.success("Route removed")
        onChanged()
        return "reported"
      },
    })

  const verbs = (row: RouteRow) => (
    <RowVerbs
      guard={row.route.guard}
      why={`Why the route to ${row.route.destination} stays`}
      edit={
        changeable && row.route.managed && !row.route.guard
          ? {
              label: `Edit the route to ${row.route.destination}`,
              run: () => onEdit(row.route, row.table.id),
            }
          : undefined
      }
      remove={
        changeable && row.route.managed && !row.route.guard
          ? {
              label: `Remove the route to ${row.route.destination}`,
              run: () => remove(row.route),
            }
          : undefined
      }
    />
  )

  return (
    <section aria-label={title} className="flex min-w-0 flex-col">
      <PanelHeader
        plain
        title={
          target ? (
            title
          ) : (
            <>
              {title}{" "}
              <span className="text-hint font-normal text-muted-foreground">Both families</span>
            </>
          )
        }
        className={ROUTES_HEADER_GAP}
        count={
          target &&
          `${rows.length} of ${chosenTable?.routes.length ?? all.length} cover ${target.text}`
        }
        actions={
          hiddenLocal > 0 && (
            <Explain label="What is not listed">
              The local table&rsquo;s {hiddenLocal} entries, the kernel&rsquo;s own record of which
              addresses are this machine&rsquo;s, are not listed.
            </Explain>
          )
        }
      >
        {wide ? (
          <ChipStrip aria-label="Routing table" className="mr-auto">
            <FilterChip selected={scope === undefined} onClick={() => setChosen(undefined)}>
              All <ChipCount>{covering.length}</ChipCount>
            </FilterChip>
            {tables.map((table) => (
              <FilterChip
                key={table.id}
                selected={scope === table.id}
                title={`table ${table.id}`}
                onClick={() => setChosen(scope === table.id ? undefined : table.id)}
              >
                {table.id === 52 && <ProductGlyph id="tailscale" className="size-3.5" />}
                {table.name}
                <ChipCount>{counts.get(table.id) ?? 0}</ChipCount>
              </FilterChip>
            ))}
          </ChipStrip>
        ) : (
          <Select
            aria-label="Routing table"
            value={scope?.toString() ?? "all"}
            onValueChange={(value) => setChosen(value === "all" ? undefined : Number(value))}
            className="order-last h-11 w-full basis-full"
          >
            <SelectItem value="all">All tables · {plural(covering.length, "route")}</SelectItem>
            {tables.map((table) => (
              <SelectItem key={table.id} value={String(table.id)}>
                {table.name} · {plural(counts.get(table.id) ?? 0, "route")}
              </SelectItem>
            ))}
          </Select>
        )}
      </PanelHeader>
      <Panel framed>
        <PanelBody ref={body} flush>
          {rows.length === 0 ? (
            <EmptyNote>
              {target
                ? scope === undefined
                  ? `No route covers ${target.text}.`
                  : `No route in this table covers ${target.text}.`
                : scope === undefined
                  ? "No routes."
                  : "This table holds no routes; a rule sending here falls through to the next."}
            </EmptyNote>
          ) : wide ? (
            <Table
              className="table-fixed @max-4xl/routes:[&_td]:px-2 @max-4xl/routes:[&_th]:px-2"
              containerClassName="@container/routes max-h-[calc(100svh-12rem)]"
            >
              <TableHeader className={stickyTableHeader}>
                <TableRow>
                  <TableHead className="w-[20%]">Destination</TableHead>
                  <TableHead className="w-[13%]">Via</TableHead>
                  <TableHead>Device</TableHead>
                  <TableHead className="w-[12%]">Table</TableHead>
                  <TableHead className="w-[19%]">From</TableHead>
                  <TableHead className="w-16 text-right">Metric</TableHead>
                  <TableHead className="w-[4.5rem] pointer-coarse:w-28">
                    <span className="sr-only">Actions</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((row) => (
                  <TableRow
                    key={row.key}
                    data-routing-row="route"
                    data-selected={answers(row) ? "" : undefined}
                    data-state={answers(row) ? "selected" : undefined}
                    className="h-11"
                  >
                    <TableCell className="py-0">
                      <RouteReading row={row} selected={selected(row)} />
                    </TableCell>
                    <TableCell className="py-0">
                      <Via route={row.route} />
                    </TableCell>
                    <TableCell className="py-0">
                      <Device route={row.route} />
                    </TableCell>
                    <TableCell className="py-0">
                      <TableName table={row.table} />
                    </TableCell>
                    <TableCell className="py-0">
                      <Owner route={row.route} />
                    </TableCell>
                    <TableCell className="numeric py-0 text-right font-id">
                      {row.route.metric || "—"}
                    </TableCell>
                    <TableCell className="py-0">{verbs(row)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          ) : (
            <ul aria-label={title} className="@container/routing divide-y divide-hairline">
              {rows.map((row) => (
                <li
                  key={row.key}
                  data-routing-row="route"
                  data-selected={answers(row) ? "" : undefined}
                  className="flex h-16 min-w-0 px-2 text-xs @max-3xs/routing:h-auto"
                >
                  <div
                    className={cn(
                      "flex min-w-0 flex-1 items-center gap-x-3 rounded-lg px-3",
                      "@max-3xs/routing:grid @max-3xs/routing:grid-cols-main-end @max-3xs/routing:gap-2 @max-3xs/routing:px-0 @max-3xs/routing:py-2",
                      answers(row) && rowChosen,
                    )}
                  >
                    <RouteReading compact row={row} selected={selected(row)} />
                    <div className="flex max-w-1/3 min-w-0 flex-col items-end gap-1 @max-3xs/routing:max-w-full @max-3xs/routing:items-start">
                      <TableName table={row.table} />
                      <Owner route={row.route} short />
                    </div>
                    {verbs(row)}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </PanelBody>
      </Panel>
      {dialog}
    </section>
  )
}

type DestinationProps = { row: RouteRow; selected: boolean; compact?: boolean }

/** Even the widest table can clip an IPv6 prefix. Open the same full
 * reading from its destination as from both lines of a compact route. */
function RouteReading(props: DestinationProps) {
  const { route, table } = props.row
  const via = routeVia(route)
  return (
    <Explain
      face="term"
      className={cn(
        "flex min-w-0 flex-col justify-center gap-1 text-left no-underline",
        props.compact ? "h-14 flex-1 @max-3xs/routing:col-span-full" : "h-6 w-full",
      )}
      label={`Route to ${route.destination}`}
      entry={{
        title: <span className="font-id">{route.destination}</span>,
        body: (
          <DetailList>
            {route.type !== "unicast" && <Detail label="Type">{route.type}</Detail>}
            {via && (
              <Detail label="Via" mono>
                {via}
              </Detail>
            )}
            {route.device && (
              <Detail label="Device" mono>
                {route.device}
              </Detail>
            )}
            {route.source && (
              <Detail label="Source" mono>
                {route.source}
              </Detail>
            )}
            <Detail label="Table" mono>
              {table.name} ({table.id})
            </Detail>
            <Detail label="Protocol" mono>
              {route.protocol}
            </Detail>
            {route.metric > 0 && (
              <Detail label="Metric" mono>
                {route.metric}
              </Detail>
            )}
            {route.comment && <Detail label="Comment">{route.comment}</Detail>}
          </DetailList>
        ),
      }}
    >
      <Destination {...props} />
      {props.compact && (
        <span className="flex w-full min-w-0 items-center gap-x-2 overflow-hidden font-id">
          {via && <span className="max-w-[42%] shrink-0 truncate">{via}</span>}
          <Device route={route} compact />
        </span>
      )}
    </Explain>
  )
}

function Destination({ row, selected, compact }: DestinationProps) {
  const route = row.route
  const term = "truncate underline decoration-dotted underline-offset-2"
  return (
    <span className="flex min-w-0 items-center gap-2 overflow-hidden whitespace-nowrap">
      {route.destination === "default" ? (
        <span className={cn("font-id font-medium", term)}>default</span>
      ) : (
        <Cidr cidr={route.destination} className={term} />
      )}
      {compact && <HopKind route={route} />}
      {route.family === "inet6" && <Tag>IPv6</Tag>}
      {selected && <Tag>selected</Tag>}
      {route.comment && (
        <span
          className="min-w-0 flex-1 truncate text-hint text-muted-foreground"
          title={route.comment}
        >
          {route.comment}
        </span>
      )}
    </span>
  )
}

// In the table the hop has its own column. Keep the warning there, clear
// of the address and its selection, even when the destination is long.
function HopKind({ route }: { route: NetworkRoute }) {
  if (route.type !== "unicast") return <Tag tone="danger">{route.type}</Tag>
  return route.nexthops.length > 0 ? <Tag>multipath</Tag> : null
}

function Via({ route }: { route: NetworkRoute }) {
  const via = routeVia(route)
  return (
    <span className="flex min-w-0 items-center gap-1.5" title={via}>
      <HopKind route={route} />
      {via ? (
        <span className="truncate font-id">{via}</span>
      ) : (
        route.type === "unicast" && <span className="font-id text-muted-foreground">on-link</span>
      )}
    </span>
  )
}

/** Keep the source off the end of the device when the two cannot share one line. */
function Device({ route, compact }: { route: NetworkRoute; compact?: boolean }) {
  return (
    <span
      className={cn(
        "flex min-w-0 flex-1 items-baseline gap-x-2 font-id whitespace-nowrap",
        compact ? "@max-3xs/routing:flex-col" : "@max-5xl/routes:flex-col",
      )}
      title={[route.device, route.source && `source ${route.source}`].filter(Boolean).join(" · ")}
    >
      <span
        className={cn(
          "shrink-0 truncate",
          compact && route.source ? "max-w-2/3 @max-3xs/routing:max-w-full" : "max-w-full",
        )}
      >
        {route.device ?? "—"}
      </span>
      {route.source && (
        <span className="max-w-full min-w-0 truncate text-muted-foreground">
          <span className={compact ? "sr-only" : undefined}>source </span>
          {route.source}
        </span>
      )}
    </span>
  )
}

function TableName({ table }: { table: { id: number; name: string } }) {
  return (
    <span
      className="flex max-w-full min-w-0 items-center gap-1.5 whitespace-nowrap text-muted-foreground"
      title={`table ${table.id}`}
    >
      {table.id === 52 && <ProductGlyph id="tailscale" className="size-3.5" />}
      <span className="truncate">{table.name}</span>
    </span>
  )
}

function Owner({ route, short }: { route: NetworkRoute; short?: boolean }) {
  return (
    <span className="flex min-w-0 items-center gap-1.5 whitespace-nowrap">
      {OWNER_PRODUCT[route.owner] && <ProductGlyph id={OWNER_PRODUCT[route.owner]!} />}
      {route.owner === "just-dashboard" && (
        <LogoGlyph small className="h-3.5 w-auto shrink-0 text-brand" />
      )}
      <span className={cn("truncate", !route.managed && "text-muted-foreground")}>
        {OWNER_WORD[route.owner]}
      </span>
      {!short && <span className="text-faint">· {route.protocol}</span>}
    </span>
  )
}

/**
 * The end of a row: Edit and Remove where the row is the dashboard's and the
 * account may change it, or why the row stays, behind an ⓘ a keyboard and a
 * phone can reach. The compact list gives an empty slot back to the address.
 */
function RowVerbs({
  guard,
  why,
  edit,
  remove,
}: {
  guard?: string
  why: string
  edit?: { label: string; run: () => void }
  remove?: { label: string; run: () => void }
}) {
  if (!edit && !remove && !guard) return null
  return (
    <span className="flex h-6 shrink-0 items-center justify-end gap-0.5 @max-3xs/routing:h-auto @max-3xs/routing:compact-toolbar pointer-coarse:gap-3">
      {edit && (
        <IconAction
          size="icon-xs"
          variant="ghost"
          className="[&_svg:not([class*='size-'])]:size-3"
          label={edit.label}
          onClick={edit.run}
        >
          <Pencil aria-hidden />
        </IconAction>
      )}
      {remove && (
        <IconAction
          size="icon-xs"
          variant="ghost"
          className="[&_svg:not([class*='size-'])]:size-3"
          label={remove.label}
          onClick={remove.run}
        >
          <Trash aria-hidden />
        </IconAction>
      )}
      {guard && !edit && !remove && (
        <span className="flex size-6 items-center justify-center">
          <Explain label={why}>{guard}</Explain>
        </span>
      )}
    </span>
  )
}

/**
 * The policy rules in the order the kernel asks them, including its own rule
 * zero. A single list carries both the reply evidence and the commands.
 * Only the dashboard's own (priorities 10000–19999) can be removed.
 */
export function RulesTable({
  routing,
  family,
  asked,
  answered,
  onChanged,
  onAdd,
}: {
  routing: NetworkRouting
  family: RouteFamily
  asked: string
  answered?: number
  onChanged: () => void
  /** Absent for an account that cannot add one. */
  onAdd?: () => void
}) {
  const { can } = useAuth()
  const { body, title, wide } = useTableLayout("rules")
  const rows = useMemo(
    () => policyRows(routing, family, asked, answered),
    [routing, family, asked, answered],
  )
  const removable = can("system.admin") && can("destructive")
  const { confirm, dialog } = useConfirm({ refresh: onChanged })
  const remove = (rule: NetworkRule) =>
    confirm({
      title: `Remove rule ${rule.priority}`,
      confirmLabel: "Remove",
      description: <p>The traffic it matched is decided by the rules after it again.</p>,
      action: async () => {
        await del(`/network/routing/rules/${rule.id}`)
        notify.success("Rule removed")
        onChanged()
        return "reported"
      },
    })
  const verbs = (rule: NetworkRule) => (
    <RowVerbs
      guard={rule.guard}
      why={`Why rule ${rule.priority} stays`}
      remove={
        removable && rule.managed && !rule.guard
          ? { label: `Remove rule ${rule.priority}`, run: () => remove(rule) }
          : undefined
      }
    />
  )
  return (
    <section
      id="policy-rules"
      tabIndex={-1}
      className="flex min-w-0 scroll-mt-4 flex-col rounded-lg focus-ring"
      aria-label={title}
    >
      <PanelHeader
        plain
        title={title}
        count={rows.length}
        actions={
          onAdd && (
            <Button size="xs" variant="outline" onClick={onAdd}>
              <Plus aria-hidden />
              Add rule
            </Button>
          )
        }
      />
      <Panel framed>
        <PanelBody ref={body} flush>
          {!rows.some(({ rule }) => rule.family === family) && (
            <EmptyNote>No visible {family === "inet6" ? "IPv6" : "IPv4"} policy rules.</EmptyNote>
          )}
          {wide ? (
            <Table className="table-fixed">
              <TableHeader className={stickyTableHeader}>
                <TableRow>
                  <TableHead className="w-24 text-right">Priority</TableHead>
                  <TableHead>Matches</TableHead>
                  <TableHead className="w-[30%]">Then</TableHead>
                  <TableHead className="w-[16%]">Whose</TableHead>
                  <TableHead className="w-[4.5rem]">
                    <span className="sr-only">Actions</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map(({ rule, table, answer }) => (
                  <TableRow
                    key={ruleKey(rule)}
                    data-routing-row="rule"
                    data-answers={answer ? "" : undefined}
                    data-state={answer ? "selected" : undefined}
                    className="h-11"
                  >
                    <TableCell className="numeric py-0 text-right font-id">
                      {rule.priority}
                    </TableCell>
                    <TableCell className="py-0">
                      <Matches rule={rule} />
                    </TableCell>
                    <TableCell className="py-0">
                      <Then rule={rule} table={table} answer={answer} />
                      {answer && (
                        <span className="block truncate text-hint text-muted-foreground">
                          {answer}
                        </span>
                      )}
                    </TableCell>
                    <TableCell className="py-0">
                      <Whose rule={rule} />
                    </TableCell>
                    <TableCell className="py-0">{verbs(rule)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          ) : (
            <ul aria-label={title} className="@container/routing divide-y divide-hairline">
              {rows.map(({ rule, table, answer }) => (
                <li
                  key={ruleKey(rule)}
                  data-routing-row="rule"
                  data-answers={answer ? "" : undefined}
                  className="flex h-14 min-w-0 px-2 text-xs @max-3xs/routing:h-auto"
                >
                  <div
                    className={cn(
                      "grid min-w-0 flex-1 grid-cols-[2.75rem_minmax(0,1fr)_auto_1.5rem] items-center gap-x-3 rounded-lg px-3",
                      "@max-3xs/routing:grid-cols-start-main-end @max-3xs/routing:gap-2 @max-3xs/routing:px-0 @max-3xs/routing:py-2",
                      answer && rowChosen,
                    )}
                  >
                    <span className="numeric text-right font-id">{rule.priority}</span>
                    <div className="min-w-0 space-y-1 @max-3xs/routing:col-span-2">
                      <Matches rule={rule} />
                      <Then rule={rule} table={table} answer={answer} />
                    </div>
                    <div className="flex flex-col items-end gap-1 @max-3xs/routing:col-span-2 @max-3xs/routing:min-h-9 @max-3xs/routing:items-start">
                      <Whose rule={rule} />
                      {answer && (
                        <span className="text-hint text-muted-foreground">
                          <span aria-hidden>{asked ? "Target" : "Your replies"}</span>
                          <span className="sr-only">{answer}</span>
                        </span>
                      )}
                    </div>
                    {verbs(rule)}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </PanelBody>
      </Panel>
      {dialog}
    </section>
  )
}

const ruleKey = (rule: NetworkRule) =>
  `${rule.family}:${rule.priority}:${rule.id}:${rule.from}:${rule.fwmark}`

function Matches({ rule }: { rule: NetworkRule }) {
  const selectors = ruleSelectors(rule).join(" ")
  return (
    <span className="flex min-w-0 items-center gap-2 whitespace-nowrap">
      <span className="min-w-0 truncate font-id" title={selectors || undefined}>
        {selectors || <span className="text-muted-foreground">everything</span>}
      </span>
      {rule.family === "inet6" && <Tag>IPv6</Tag>}
    </span>
  )
}

function Then({ rule, table, answer }: ReturnType<typeof policyRows>[number]) {
  const then = ruleThen(rule)
  const gateway = table?.routes.find((route) => route.destination === "default")
  return (
    <span
      title={table ? undefined : then}
      className={cn(
        "block min-w-0",
        !table && "truncate",
        rule.action !== "lookup" &&
          rule.action !== "goto" &&
          rule.action !== "nop" &&
          "text-destructive",
        rule.unresolved && "text-warning",
      )}
    >
      {table ? (
        <Explain
          face="term"
          className="block max-w-full"
          label={`Rule ${rule.priority}`}
          tip={
            <>
              {ruleSelectors(rule).join(" ") || "Everything"} · {then} ·{" "}
              {plural(table.routes.length, "route")}
              {gateway && ` · default via ${gateway.gateway ?? gateway.device ?? "—"}`}
              {answer && ` · ${answer}`}
            </>
          }
        >
          <span className="block truncate">{then}</span>
        </Explain>
      ) : (
        then
      )}
    </span>
  )
}

function Whose({ rule }: { rule: NetworkRule }) {
  return (
    <span className="flex min-w-0 items-center gap-1.5 whitespace-nowrap">
      {rule.owner === "tailscale" && <ProductGlyph id="tailscale" />}
      {rule.owner === "just-dashboard" && (
        <LogoGlyph small className="h-3.5 w-auto shrink-0 text-brand" />
      )}
      <span className={cn("truncate", !rule.managed && "text-muted-foreground")}>
        {rule.owner === "just-dashboard" ? "made here" : rule.owner}
      </span>
    </span>
  )
}

/**
 * A table before the first read, at the height it had last time: its frame,
 * its title line and that many rows, in the layout the width will give it.
 */
export function TableWaiting({ kind, rows }: { kind: keyof typeof TABLES; rows: number }) {
  const { body, title, wide } = useTableLayout(kind)
  return (
    <section aria-label={title} aria-busy className="flex min-w-0 flex-col">
      <PanelHeader
        plain
        title={title}
        className={kind === "routes" ? ROUTES_HEADER_GAP : undefined}
      >
        {/* The picker or chips over the routes, the command over the rules. */}
        <span
          aria-hidden
          className={kind === "rules" ? "h-6 pointer-coarse:h-8" : wide ? "h-7" : "h-11 basis-full"}
        />
      </PanelHeader>
      <Panel framed>
        <PanelBody ref={body} flush>
          {wide && <div className="h-10 border-b" />}
          <ul className="divide-y divide-hairline">
            {Array.from({ length: rows }, (_, i) => (
              <li
                key={i}
                className={cn(
                  "flex items-center gap-4 px-5",
                  wide ? "h-11" : kind === "routes" ? "h-16" : "h-14",
                )}
              >
                <Skeleton className="h-3 w-40 max-w-[40%]" />
                <Skeleton className="h-3 w-24 max-sm:hidden" />
                <Skeleton className="ml-auto h-3 w-20" />
              </li>
            ))}
          </ul>
        </PanelBody>
      </Panel>
    </section>
  )
}
