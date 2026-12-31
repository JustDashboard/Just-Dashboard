"use client"

import { Suspense, useEffect, useMemo, useState } from "react"
import { useRouter, useSearchParams } from "next/navigation"
import {
  AcronymCsv,
  AcronymJson,
  Pause,
  Play,
  RefreshClockwise,
  Router,
  Warning,
} from "@/components/icons"
import { errorMessage, get } from "@/lib/api"
import { ago as agoWords, plural } from "@/lib/format"
import type { PortsFirewall, PortsMeta, SeenListener } from "@/lib/types"
import { cn } from "@/lib/utils"
import { useSessionState, useViewState } from "@/lib/view-state"
import { useAuth } from "@/hooks/use-auth"
import { usePoll } from "@/hooks/use-poll"
import { useNow } from "@/hooks/use-now"
import { useConfirm } from "@/components/confirm-dialog"
import { Explain } from "@/components/explain"
import { Status } from "@/components/status-dot"
import { Fact } from "@/components/fact-line"
import { IdentityHeader } from "@/components/identity-header"
import { Page, PageContext } from "@/components/page"
import { SearchInput } from "@/components/search-input"
import { ListToolbar } from "@/components/toolbar"
import { Panel, PanelBody, PanelHeader } from "@/components/panel"
import { ChoiceList, ChoiceRow, GroupRule } from "@/components/choice-row"
import { ChipCount, ChipStrip, FilterChip } from "@/components/chips"
import { EmptyState, ErrorState, Notice } from "@/components/state"
import { ChoiceListSkeleton } from "@/components/choice-row"
import { Tag } from "@/components/tag"
import { TextShimmer } from "@/components/ui/text-shimmer"
import { VerbActions, VerbMenu } from "@/components/verbs"
import {
  dangerousPorts,
  foldDualStack,
  internetHint,
  keyHref,
  onUplink,
  ownerLabel,
  ownerTitle,
  parseSocketParam,
  PORTS_VIEW_KEYS,
  portHref,
  privateHint,
  socketClients,
  socketPids,
  tallyReach,
  type Socket,
} from "@/components/proxy/ports"
import { firewallWords, noFirewallWords, OrphanRules } from "@/components/proxy/ports-firewall"
import { FreePortFinder, proxyWords } from "@/components/proxy/ports-proxy"
import {
  DEFAULT_SORT,
  facetCounts,
  formatEndpoint,
  groupByOwner,
  groupPids,
  groupPorts,
  isLoopbackEphemeral,
  parseProtoFilter,
  parseQuery,
  parseReachFilter,
  parseSort,
  sortParam,
  sortSockets,
  toCsv,
  toJson,
  viewFromParams,
  visibleSockets,
  withView,
  type ProtoFilter,
  type ReachFilter,
  type SocketGroup,
} from "@/components/proxy/ports-list"
import { isNew } from "@/components/proxy/ports-history"
import { NewMark, PortChanges } from "@/components/proxy/port-changes"
import { addressLine, NAT_WORDS, ProcessMark, ReachWord } from "@/components/proxy/port-marks"
import { socketMenuLabel, useSocketVerbs } from "@/components/proxy/port-verbs"
import { useProxy } from "@/components/proxy/proxy-context"
import type { Reading } from "@/components/proxy/freshness"
import { Button } from "@/components/ui/button"
import { Select, SelectItem } from "@/components/ui/select"
import { saveText } from "@/lib/download"

/** The firewall's verdicts are read at the list's own cadence. */
const POLL_MS = 15_000

const REACH_LABEL: Record<ReachFilter, string> = {
  all: "All",
  internet: "Internet-facing",
  private: "Private networks",
  local: "This server",
}

const PROTO_LABEL: Record<Exclude<ProtoFilter, "all">, string> = { tcp: "TCP", udp: "UDP" }

/** The list's orders: by reach, port or application, each way round. */
const SORT_CHOICES: { value: string; label: string }[] = [
  { value: "-reach", label: "Worst first" },
  { value: "port", label: "Port, low to high" },
  { value: "-port", label: "Port, high to low" },
  { value: "process", label: "Application, A to Z" },
  { value: "-process", label: "Application, Z to A" },
  { value: "reach", label: "Safest first" },
]

/**
 * A run of the list: one application's sockets under its name where it holds
 * more than one, or the sockets between such groups with no head.
 */
type Block = { group?: SocketGroup; sockets: Socket[] }

const header = <PageContext title="Listening ports" />

/**
 * Every listening socket on the host, and who can reach it.
 *
 * It opens on what it is about — the line of what listens and what faces the
 * internet — then the list, read down its columns (who
 * owns each socket, who can reach it, what the firewall does, who is
 * connected), one line per socket with the port as the way to its page
 * (`port-page.tsx`), which holds the rest: the reach in full, the owner, the
 * clients, and its history. Under the list, what opened and closed.
 *
 * It opened on four tiles — listening, internet-facing, private networks,
 * dangerous services exposed — that the reach chips repeated one row down.
 * Their figures are the identity line's facts now, and the chips keep theirs.
 * Until 0.9.22 a picture stood between the line and the list, each network
 * wired to the programs on it (#721); the reach column and its chips say the
 * same, a database the internet reaches in red there too.
 *
 * The view — search, reach, protocol and sort — is in the address bar, so the
 * overview, Connections and the TLS report link into it already narrowed. The
 * side sheet's old address, `?socket=tcp:0.0.0.0:443`, opens the port's page.
 */
export function PortsPage() {
  // The view is read from the address bar, which the server does not have.
  return (
    <Suspense fallback={<PortsLoading />}>
      <PortsView />
    </Suspense>
  )
}

/**
 * The page's shape while the list is read: the identity line, the list's head
 * and its toolbar where they will stand, and grey rows under them. It was the
 * line and the rows alone, and the toolbar landed over the first row and
 * moved it down.
 */
function PortsLoading() {
  return (
    <Page>
      {header}
      <Identity
        state={<Status tone="unknown" label="Reading" />}
        facts={<TextShimmer>Reading the sockets…</TextShimmer>}
      />
      <Panel>
        <PanelHeader title="Listening sockets" />
        <ListToolbar
          className="mb-3 max-sm:*:w-full"
          search={
            <SearchInput
              disabled
              placeholder="Port, process, user or address"
              aria-label="Search sockets"
            />
          }
          sort={
            <Select
              disabled
              value={sortParam(DEFAULT_SORT)}
              size="sm"
              className="w-48 max-w-full max-sm:grow"
              aria-label="Sort"
            >
              {SORT_CHOICES.map((choice) => (
                <SelectItem key={choice.value} value={choice.value}>
                  {choice.label}
                </SelectItem>
              ))}
            </Select>
          }
          chips={
            <ChipStrip>
              <FilterChip selected disabled>
                {REACH_LABEL.all}
              </FilterChip>
              <FilterChip disabled>Group by application</FilterChip>
            </ChipStrip>
          }
        />
        <PanelBody flush>
          <ChoiceListSkeleton rows={7} lines={2} />
        </PanelBody>
      </Panel>
    </Page>
  )
}

/**
 * A group of the toolbar's chips, inside the one strip that scrolls sideways
 * on a phone, as every list's chips do (`ListToolbar`). The groups were
 * strips of their own that wrapped onto one line or two by how many networks
 * a host has, so the list under them could not wait where it would land.
 */
function ChipGroup({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div
      role="group"
      aria-label={label}
      className="flex shrink-0 items-center gap-1.5 sm:shrink sm:flex-wrap"
    >
      {children}
    </div>
  )
}

function PortsView() {
  const router = useRouter()
  const params = useSearchParams()
  // The side sheet's address, from before a port had a page of its own.
  const legacy = params.get("socket")
  useEffect(() => {
    if (legacy === null) return
    const key = parseSocketParam(legacy)
    if (key) router.replace(keyHref(key))
  }, [legacy, router])

  const arrival = viewFromParams(params)
  const [query, setQuery] = useSessionState(PORTS_VIEW_KEYS.query, "", arrival?.q)
  const [reachValue, setReach] = useSessionState<string>(
    PORTS_VIEW_KEYS.reach,
    "all",
    arrival?.reach,
  )
  const [protoValue, setProto] = useSessionState<string>(
    PORTS_VIEW_KEYS.proto,
    "all",
    arrival?.proto,
  )
  const [sortValue, setSort] = useSessionState(
    PORTS_VIEW_KEYS.sort,
    sortParam(DEFAULT_SORT),
    arrival ? sortParam(arrival.sort) : null,
  )
  // Values another version of the page remembered read as the default.
  const reach = parseReachFilter(reachValue) ?? "all"
  const proto = parseProtoFilter(protoValue) ?? "all"
  const sort = useMemo(() => parseSort(sortValue) ?? DEFAULT_SORT, [sortValue])
  const [grouped, setGrouped] = useViewState("proxy.ports.grouped", false)
  const [hideEphemeral, setHideEphemeral] = useViewState(PORTS_VIEW_KEYS.hideEphemeral, false)
  const [onlyNew, setOnlyNew] = useSessionState(PORTS_VIEW_KEYS.onlyNew, false)

  // The section's own read of the list, which the overview and the rail
  // answer from too: the page asking again on a timer of its own was a
  // second read of the same list every fifteen seconds. Paused, the rows on
  // screen are the reading the pause was pressed on.
  const shared = useProxy().reads.ports
  const live = shared.data as Reading<SeenListener[]> | undefined
  const [paused, setPaused] = useState(false)
  const [held, setHeld] = useState<Reading<SeenListener[]>>()
  // Two replies can share a clock tick. The reading itself identifies a new
  // answer, including a refresh just after resuming a paused list.
  const [asked, setAsked] = useState<{ reading?: typeof live; error?: Error } | null>(null)
  const refreshing =
    asked !== null && asked.reading === live && asked.error === shared.error && !paused
  if (asked && !refreshing) setAsked(null)
  const data = paused ? (held ?? live) : live
  const error = paused ? undefined : shared.error
  const meta = usePoll((signal) => get<PortsMeta>("/ports/meta", undefined, signal), 0)
  const firewall = usePoll(
    (signal) => get<PortsFirewall>("/ports/firewall", undefined, signal),
    POLL_MS,
    [],
    { enabled: !paused },
  )
  const { can } = useAuth()
  const admin = can("system.admin")
  const { confirm, dialog } = useConfirm()
  const range = meta.data?.ephemeralRange ?? null

  useEffect(() => {
    if (legacy !== null) return
    const write = () => {
      const url = new URL(window.location.href)
      const next = withView(url.search, { q: query, reach, proto, sort })
      if (next !== url.search) {
        window.history.replaceState(null, "", `${url.pathname}${next}${url.hash}`)
      }
    }
    // Written a moment after the last keystroke: Safari refuses a page more
    // than a hundred history writes in thirty seconds.
    const timer = setTimeout(write, 250)
    // A press writes it first. The router takes a history write for a
    // navigation of its own and drops the one it had under way, so a port
    // pressed inside that moment, on a server slow to answer, was written
    // over and never opened; ahead of the press, the write is the entry Back
    // returns to.
    const early = () => {
      clearTimeout(timer)
      write()
    }
    window.addEventListener("click", early, { capture: true, once: true })
    return () => {
      clearTimeout(timer)
      window.removeEventListener("click", early, { capture: true })
    }
  }, [query, reach, proto, sort, legacy])

  const listeners = useMemo(() => data?.value ?? [], [data])
  // A service on 0.0.0.0 and :: is one row and one count.
  const all = useMemo(() => foldDualStack(listeners), [listeners])
  const counts = useMemo(() => tallyReach(all), [all])
  const onTheUplink = useMemo(() => all.filter(onUplink).length, [all])
  const dangerous = useMemo(() => dangerousPorts(listeners), [listeners])
  const ephemeralOnHost = useMemo(
    () => all.filter((socket) => isLoopbackEphemeral(socket, range)).length,
    [all, range],
  )
  const filters = useMemo(
    () => ({ terms: parseQuery(query), reach, proto, hide: hideEphemeral ? range : null }),
    [query, reach, proto, hideEphemeral, range],
  )
  // What the ports history first saw open in the last day, dated when the
  // list arrived; "New in 24 hours" narrows every chip's count to them.
  const listedAt = data?.at ?? 0
  const fresh = useMemo(() => all.filter((socket) => isNew(socket, listedAt)), [all, listedAt])
  const pool = onlyNew ? fresh : all
  const newCount = useMemo(() => visibleSockets(fresh, filters).length, [fresh, filters])
  const facets = useMemo(() => facetCounts(pool, filters, range), [pool, filters, range])
  const visible = useMemo(
    () => sortSockets(visibleSockets(pool, filters), sort),
    [pool, filters, sort],
  )
  const hidden = filters.hide ? facets.ephemeral : 0
  // Grouped, an application's sockets stand under its name as a section of
  // the list, never as a row that opens rows under it (a row never grows).
  const blocks = useMemo<Block[]>(() => {
    if (!grouped) return [{ sockets: visible }]
    const out: Block[] = []
    for (const group of groupByOwner(visible)) {
      if (group.sockets.length > 1) out.push({ group, sockets: group.sockets })
      else if (out.length > 0 && !out[out.length - 1].group)
        out[out.length - 1].sockets.push(group.sockets[0])
      else out.push({ sockets: [group.sockets[0]] })
    }
    return out
  }, [grouped, visible])
  // A column nobody fills is not drawn: a host with no firewall read says it
  // on every row, and UDP and a quiet host have no clients.
  const showFirewall = useMemo(() => visible.some((socket) => socket.firewall), [visible])
  const showClients = useMemo(
    () => visible.some((socket) => (socketClients(socket)?.count ?? 0) > 0),
    [visible],
  )

  const filtered = query.trim() !== "" || reach !== "all" || proto !== "all" || onlyNew
  const clearFilters = () => {
    setQuery("")
    setReach("all")
    setProto("all")
    setOnlyNew(false)
  }
  const refreshNow = () => {
    setAsked({ reading: live, error: shared.error })
    setPaused(false)
    setHeld(undefined)
    shared.refresh()
    firewall.refresh()
  }
  const pause = () => {
    setHeld(live)
    setAsked(null)
    setPaused(true)
  }
  const exportRows = (format: "csv" | "json") => {
    const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-")
    if (format === "csv") saveText(`listening-sockets-${stamp}.csv`, toCsv(visible), "text/csv")
    else saveText(`listening-sockets-${stamp}.json`, toJson(visible), "application/json")
  }
  const verbsFor = useSocketVerbs({ firewall: firewall.data, confirm, onDone: refreshNow })

  if (legacy !== null || (!data && (shared.loading || !shared.error))) return <PortsLoading />
  if (!data) {
    return (
      <Page>
        {header}
        <Identity
          state={<Status tone="danger" label="Not read" />}
          facts={<span>couldn&apos;t read the sockets</span>}
        />
        <ErrorState
          error={shared.error ?? new Error("The sockets could not be read.")}
          onRetry={refreshNow}
        />
      </Page>
    )
  }

  const internetTone =
    counts.internet > 0 ? "text-warning" : onTheUplink > 0 ? undefined : "text-success"
  const critical = dangerous.some((d) => d.level === "critical")

  const empty = (() => {
    if (all.length === 0) {
      return (
        <EmptyState
          icon={Router}
          title="Nothing is listening"
          description="The kernel's socket tables list no listening TCP socket and no bound UDP socket."
          className="mt-4"
        />
      )
    }
    const showHidden = hidden > 0 && (
      <Button variant="outline" size="sm" onClick={() => setHideEphemeral(false)}>
        Show {plural(hidden, "hidden socket")}
      </Button>
    )
    if (!filtered) {
      return (
        <EmptyState
          icon={Router}
          title="Only loopback ephemeral ports are listening"
          description="Every socket is on loopback, on a port the kernel handed out."
          action={showHidden}
          className="mt-4"
        />
      )
    }
    return (
      <EmptyState
        icon={Router}
        title="No sockets match"
        description={
          hidden > 0
            ? `${plural(hidden, "loopback socket")} on ephemeral ports would, but ${hidden === 1 ? "it is" : "they are"} hidden.`
            : undefined
        }
        action={
          <div className="flex flex-wrap justify-center gap-2">
            <Button variant="outline" size="sm" onClick={clearFilters}>
              Clear filters
            </Button>
            {showHidden}
          </div>
        }
        className="mt-4"
      />
    )
  })()

  return (
    <Page rise>
      {header}

      <Identity
        facts={
          <>
            {/* How many, and how many of them the internet reaches: the page's
                reading. The protocols and the private networks were here too,
                each the figure on its chip over the list, said twice. */}
            <Fact>
              <span className={cn("numeric", internetTone)} title={internetHint(all)}>
                {counts.internet > 0
                  ? `${counts.internet} internet-facing`
                  : onTheUplink > 0
                    ? `${onTheUplink} internet-facing if the uplink is mapped`
                    : "nothing the internet can reach"}
              </span>
            </Fact>
            <Fact className="numeric text-foreground">{counts.all} listening</Fact>
            {/* A component is not a Fact to the line: it is wrapped in one,
                or the line gives it a second dot. */}
            <Fact>
              <Freshness
                at={data.at}
                paused={paused}
                refreshing={refreshing}
                stale={Boolean(shared.error)}
              />
            </Fact>
          </>
        }
        state={
          dangerous.length ? (
            <Status
              tone={critical ? "danger" : "warning"}
              label={
                <span
                  className={cn("numeric", critical ? "text-destructive" : "text-warning")}
                  title="Counted once per port"
                >
                  {plural(dangerous.length, "dangerous service")} exposed
                </span>
              }
            />
          ) : (
            <Status tone="running" label="Nothing dangerous exposed" />
          )
        }
        command={admin && <FreePortFinder />}
        menu={
          <VerbMenu
            label="More actions for the list"
            verbs={[
              ...(paused
                ? []
                : [
                    {
                      key: "refresh",
                      label: refreshing ? "Refreshing…" : "Refresh now",
                      icon: RefreshClockwise,
                      disabled: refreshing,
                      run: refreshNow,
                    },
                  ]),
              {
                key: "pause",
                label: paused ? "Resume refreshing" : "Pause refreshing",
                icon: paused ? Play : Pause,
                run: paused ? refreshNow : pause,
              },
              {
                key: "csv",
                label: "Export as CSV",
                icon: AcronymCsv,
                group: "Export",
                disabled: visible.length === 0,
                run: () => exportRows("csv"),
              },
              {
                key: "json",
                label: "Export as JSON",
                icon: AcronymJson,
                group: "Export",
                disabled: visible.length === 0,
                run: () => exportRows("json"),
              },
            ]}
          />
        }
      />

      {error && (
        // The rows below are the last list that arrived; saying nothing
        // would let an incident be read off a list minutes old.
        <Notice
          tone="warning"
          icon={Warning}
          title="Refreshing failed, so this is the last list that arrived"
        >
          <p>
            {errorMessage(error)} The page tries again every {POLL_MS / 1000} seconds.
          </p>
          <Button variant="outline" size="xs" className="mt-2" onClick={refreshNow}>
            Try again
          </Button>
        </Notice>
      )}

      <Panel>
        <PanelHeader
          title="Listening sockets"
          count={visible.length === all.length ? all.length : `${visible.length} of ${all.length}`}
        />
        {/* With nothing listening there is nothing to search or narrow. */}
        {all.length > 0 && (
          <ListToolbar
            className="mb-3 max-sm:*:w-full"
            search={
              <SearchInput
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Port, process, user or address"
                aria-label="Search sockets"
                className="pr-8 pointer-coarse:pr-12"
                trailing={
                  <span className="flex size-7 items-center justify-center pointer-coarse:size-11">
                    <Explain label="Search syntax" layout="control">
                      Words match the port, process, command, user, address and reach. Narrow by
                      field with <code>:443</code>, <code>[::]:22</code>, <code>0.0.0.0:80</code>,{" "}
                      <code>port:8000-8100</code>, <code>port:5432,6379</code>,{" "}
                      <code>proto:udp</code>, <code>user:postgres</code> or <code>pid:812</code>.
                    </Explain>
                  </span>
                }
              />
            }
            sort={
              <Select
                value={sortParam(sort)}
                onValueChange={setSort}
                size="sm"
                className="w-48 max-w-full max-sm:grow"
                aria-label="Sort"
              >
                {SORT_CHOICES.map((choice) => (
                  <SelectItem key={choice.value} value={choice.value}>
                    {choice.label}
                  </SelectItem>
                ))}
              </Select>
            }
            chips={
              // One strip on a phone, which scrolls (`ChipGroup`).
              <ChipStrip className="[--strip-gap:0.75rem] sm:gap-y-2">
                <ChipGroup label="Reach">
                  {(Object.keys(REACH_LABEL) as ReachFilter[])
                    .filter((key) => key === "all" || key === reach || facets.reach[key] > 0)
                    .map((key) => (
                      <FilterChip
                        key={key}
                        selected={reach === key}
                        onClick={() => setReach(key)}
                        // Which networks, where the count alone does not say.
                        title={key === "private" ? privateHint(all) : undefined}
                      >
                        {REACH_LABEL[key]} <ChipCount>{facets.reach[key]}</ChipCount>
                      </FilterChip>
                    ))}
                </ChipGroup>
                <ChipGroup label="Protocol">
                  {(Object.keys(PROTO_LABEL) as Exclude<ProtoFilter, "all">[])
                    .filter((key) => key === proto || facets.proto[key] > 0)
                    .map((key) => (
                      // A second press on the chosen protocol lists both again.
                      <FilterChip
                        key={key}
                        selected={proto === key}
                        onClick={() => setProto(proto === key ? "all" : key)}
                      >
                        {PROTO_LABEL[key]} <ChipCount>{facets.proto[key]}</ChipCount>
                      </FilterChip>
                    ))}
                </ChipGroup>
                <FilterChip selected={grouped} onClick={() => setGrouped(!grouped)}>
                  Group by application
                </FilterChip>
                {(fresh.length > 0 || onlyNew) && (
                  <FilterChip
                    selected={onlyNew}
                    onClick={() => setOnlyNew(!onlyNew)}
                    title="Sockets the ports history first saw listening in the last 24 hours"
                  >
                    New in 24 hours <ChipCount>{newCount}</ChipCount>
                  </FilterChip>
                )}
                {range && ephemeralOnHost > 0 && (
                  <FilterChip
                    selected={hideEphemeral}
                    onClick={() => setHideEphemeral(!hideEphemeral)}
                    title={`Loopback sockets on ports ${range.low}–${range.high}, which the kernel hands to a program that asks for any port`}
                  >
                    Hide loopback ephemeral ports <ChipCount>{facets.ephemeral}</ChipCount>
                  </FilterChip>
                )}
              </ChipStrip>
            }
          />
        )}
        <PanelBody flush>
          {visible.length === 0 ? (
            empty
          ) : (
            // The list is the page's: it scrolls with the page, not in a box
            // of its own (PGP-17).
            <div className="flex min-w-0 flex-col gap-4">
              {blocks.map((block) => (
                <div
                  key={
                    block.group ? `group:${block.group.key}` : `run:${socketKey(block.sockets[0])}`
                  }
                  className="flex min-w-0 flex-col gap-2"
                >
                  {block.group && <GroupHead group={block.group} />}
                  <ChoiceList
                    aria-label={
                      block.group ? `${block.group.process} sockets` : "Listening sockets"
                    }
                  >
                    {block.sockets.map((socket) => (
                      <SocketRow
                        key={socketKey(socket)}
                        socket={socket}
                        all={all}
                        listedAt={listedAt}
                        firewall={showFirewall}
                        clients={showClients}
                        verbs={verbsFor(socket)}
                      />
                    ))}
                  </ChoiceList>
                </div>
              ))}
            </div>
          )}
          {hidden > 0 && range && (
            <p className="mt-3 text-hint text-muted-foreground">
              <span className="numeric">
                {hidden} on loopback ports {range.low}–{range.high} hidden
              </span>
            </p>
          )}
        </PanelBody>
      </Panel>

      <OrphanRules firewall={firewall.data} admin={admin} onChange={firewall.refresh} />
      <PortChanges query={query} onClearQuery={() => setQuery("")} />
      {dialog}
    </Page>
  )
}

/**
 * The line the page opens on, laid out as a project's header: what it is
 * about and how much, what is dangerous beside the name, one command at the
 * end and the rest behind `⋯`. The state is always given, so the line has the
 * one layout while the list is read, when it fails and when it lands.
 */
function Identity({
  facts,
  state,
  command,
  menu,
}: {
  facts: React.ReactNode
  state?: React.ReactNode
  command?: React.ReactNode
  menu?: React.ReactNode
}) {
  return (
    <IdentityHeader
      fallback={Router}
      title="Listening ports"
      state={state ?? null}
      facts={facts}
      command={command}
      menu={menu}
    />
  )
}

/**
 * One socket as a card that opens its page: the owner as its product, the
 * port, protocol and who it answers for, where it is bound and how the owner
 * runs under them, and at the end where it answers, what the firewall does
 * and, where any socket has them, how many are connected. The row's verbs are
 * behind its `⋯`, last, as on every list of things you open.
 */
function SocketRow({
  socket,
  all,
  listedAt,
  firewall,
  clients,
  verbs,
}: {
  socket: Socket
  all: Socket[]
  listedAt: number
  /** Some socket on the list has a firewall reading: the column is drawn. */
  firewall: boolean
  /** Some socket on the list has clients: the column is drawn. */
  clients: boolean
  verbs: ReturnType<ReturnType<typeof useSocketVerbs>>
}) {
  return (
    <ChoiceRow
      wrapTitle
      workspaceItem={{
        id: `${socket.protocol}-${socket.address}-${socket.port}`,
        name: `${socket.port} ${ownerTitle(socket)}`,
      }}
      href={portHref(socket, all)}
      verb={`Open ${socket.protocol} ${formatEndpoint(socket.address, socket.port)}`}
      leading={<ProcessMark listener={socket} />}
      title={
        <span
          data-slot="port-row"
          className="flex min-w-0 items-baseline gap-2 @max-xs/choice:flex-wrap @max-xs/choice:gap-y-0"
        >
          <span className="numeric shrink-0 font-id">{socket.port}</span>
          <span className="shrink-0 text-hint font-normal text-muted-foreground">
            {socket.protocol.toUpperCase()}
          </span>
          <NewMark socket={socket} now={listedAt} />
          <span className="max-w-[70%] min-w-0 shrink-0 truncate @max-xs/choice:max-w-full @max-xs/choice:wrap-anywhere @max-xs/choice:whitespace-normal">
            {ownerTitle(socket)}
          </span>
          {socket.self && <Tag>This dashboard</Tag>}
          <OwnerDetail socket={socket} />
        </span>
      }
      description={
        <span className="flex min-w-0 items-center gap-2 @max-xs/choice:flex-col @max-xs/choice:items-start @max-xs/choice:gap-y-0.5">
          <ReachWord socket={socket} className="max-w-full shrink-0" />
          <span
            className="min-w-0 truncate font-id @max-xs/choice:wrap-anywhere @max-xs/choice:whitespace-normal"
            title={addressLine(socket)}
          >
            {addressLine(socket)}
          </span>
        </span>
      }
      trailing={
        (firewall || clients) && (
          <span className="flex items-center gap-4 max-lg:hidden">
            {firewall && (
              <span className="w-36">
                <FirewallWord socket={socket} />
              </span>
            )}
            {clients && (
              <span className="w-10 text-right">
                <ClientsCell socket={socket} />
              </span>
            )}
          </span>
        )
      }
      actions={
        <VerbActions
          mode="dim"
          verbs={verbs.map((verb) => ({ ...verb, inline: false }))}
          menuLabel={socketMenuLabel(socket)}
        />
      }
    />
  )
}

/**
 * How the owner runs, after the address: the label a supervisor gives it
 * ("ssh.socket → ssh.service") or else the command, with the account and
 * processes in its title. The rest is the port's page.
 */
function OwnerDetail({ socket }: { socket: Socket }) {
  const nat = socket.source === "docker-nat"
  const label = ownerLabel(socket)
  const proxy = proxyWords(socket)
  const pids = socketPids(socket)
  const command = nat ? NAT_WORDS : socket.cmdline || "No command reported"
  const detail = label ?? command
  const who = [socket.user || "unknown user", pids.length > 0 && `PID ${pids.join(", ")}`]
    .filter(Boolean)
    .join(" · ")
  return (
    <span
      className={cn(
        "min-w-0 truncate text-hint font-normal text-muted-foreground max-sm:hidden @max-xs/choice:hidden",
        !label && "font-id",
      )}
      title={[label, proxy, command, nat ? undefined : who].filter(Boolean).join("\n")}
    >
      {detail}
    </span>
  )
}

/** What the firewall does with a socket, as one coloured line; why is its tooltip and the port's page. */
function FirewallWord({ socket }: { socket: Socket }) {
  const fw = socket.firewall
  if (!fw) return <span className="text-xs text-muted-foreground">{noFirewallWords(socket)}</span>
  const words = firewallWords(fw)
  const tone =
    words.verdict === "warning"
      ? "text-warning"
      : words.verdict === "ok"
        ? "text-success"
        : "text-muted-foreground"
  return (
    <span
      className={cn("block truncate text-xs font-medium", tone)}
      title={`${words.label}. ${words.conclusion}`}
    >
      {words.label}
    </span>
  )
}

/** How many are connected to a TCP socket; the busiest of them is its tooltip. */
function ClientsCell({ socket }: { socket: Socket }) {
  const clients = socketClients(socket)
  if (!clients) return <span className="text-xs text-muted-foreground">—</span>
  return (
    <span
      className={cn("numeric text-body", clients.count === 0 && "text-muted-foreground")}
      title={clients.peers[0] ? `Busiest: ${clients.peers[0].address}` : undefined}
    >
      {clients.count}
    </span>
  )
}

/** The kernel keeps one socket per protocol, family, address and port. */
function socketKey(socket: Socket) {
  return `${socket.protocol}-${socket.family}-${socket.address}-${socket.port}`
}

/**
 * How old the rows are, ticking on its own so the table under it does not
 * redraw every second.
 */
function Freshness({
  at,
  paused,
  refreshing,
  stale,
}: {
  at: number
  paused: boolean
  refreshing: boolean
  stale: boolean
}) {
  const now = useNow(1000)
  const ago = agoWords(at, now)
  return (
    <span className="whitespace-nowrap tabular-nums">
      {refreshing
        ? "Refreshing…"
        : paused
          ? `Paused · updated ${ago}`
          : stale
            ? `Last updated ${ago}`
            : `Updated ${ago}`}
    </span>
  )
}

/**
 * An application's sockets as a section of the list: its name over its
 * sockets, with the account and processes after the count.
 */
function GroupHead({ group }: { group: SocketGroup }) {
  const pids = groupPids(group)
  return (
    <GroupRule
      label={group.process}
      count={group.sockets.length}
      leading={
        <ProcessMark
          listener={group.sockets[0]}
          className="size-5 rounded-check [&_img]:size-3.5"
        />
      }
      detail={[
        group.user || "unknown user",
        pids.length === 1 ? `PID ${pids[0]}` : pids.length > 1 ? `${pids.length} PIDs` : "",
        groupPorts(group),
      ]
        .filter(Boolean)
        .join(" · ")}
    />
  )
}
