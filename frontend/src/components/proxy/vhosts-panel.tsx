"use client"

import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react"
import { useRouter, useSearchParams } from "next/navigation"
import { useBelow } from "@/lib/breakpoints"
import { useSessionState } from "@/lib/view-state"
import { ArrowRight, CloudUpload, Download, Globe, Plus, Warning } from "@/components/icons"
import { notify } from "@/lib/toast"
import { bytes, compactCount, plural } from "@/lib/format"
import { del, get, post } from "@/lib/api"
import type {
  Certificate,
  NpmImportResult,
  ProxyPending,
  SiteBackup,
  SiteCacheUsage,
  SitePlacementResult,
  SiteResult,
  SitesBulkResult,
  SiteTrafficReading,
  SitesTraffic,
  SiteUpstreamHealth,
  SiteUpstreams,
  SystemdUnit,
  VHost,
  VHostLinkResult,
} from "@/lib/types"
import { usePoll } from "@/hooks/use-poll"
import { useQuerySelection } from "@/hooks/use-query-selection"
import { useAuth } from "@/hooks/use-auth"
import { useArrivals } from "@/hooks/use-arrivals"
import { useHost } from "@/hooks/use-metrics"
import { useShortcuts } from "@/hooks/use-shortcuts"
import { TextLink } from "@/components/inline-link"
import { ConfirmDialog, useConfirm } from "@/components/confirm-dialog"
import { ChoiceList, ChoiceRow, GroupRule } from "@/components/choice-row"
import { IdentityHeader } from "@/components/identity-header"
import { Fact } from "@/components/fact-line"
import { Modal } from "@/components/modal"
import { GROUP, Panel, PanelBody } from "@/components/panel"
import { rowChosen } from "@/components/row-list"
import { NoticeLine, NoticeLines } from "@/components/settings/settings-column"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { ListToolbar } from "@/components/toolbar"
import { Page, PageContext } from "@/components/page"
import { SearchInput } from "@/components/search-input"
import { ProductLogos, productsByFrequency } from "@/components/product-logo"
import { Status } from "@/components/status-dot"
import { ChipCount, ChipStrip, FilterChip } from "@/components/chips"
import { EmptyNote, EmptyState, ErrorState, Notice } from "@/components/state"
import { ServerEvidence } from "@/components/server-evidence"
import { LoadingRows } from "@/components/loading"
import { TextShimmer } from "@/components/ui/text-shimmer"
import { PlainActions } from "@/components/icon-action"
import { VerbBar, VerbMenu, type Verb } from "@/components/verbs"
import { Checkbox } from "@/components/ui/checkbox"
import { Select, SelectItem } from "@/components/ui/select"
import { HeadMarks } from "@/components/proxy/head-marks"
import { AuthFilesPanel } from "@/components/proxy/auth-files-panel"
import { AccessListsPanel } from "@/components/proxy/access-lists-panel"
import { RouteResolver } from "@/components/proxy/route-resolver"
import { ConfigEditor } from "@/components/proxy/config-editor"
import { useNewSiteLink } from "@/components/proxy/site-link"
import { UnknownHostsFact } from "@/components/proxy/default-site"
import { siteTraffic, sitesVerdict } from "@/components/proxy/site-apps"
import { useProjects } from "@/hooks/use-projects"
import { siteBackend, type Backend } from "@/components/proxy/site-backend"
import { cardAnswering, compactExposure, siteEncryption } from "@/components/proxy/site-card"
import { errorRateTone } from "@/components/proxy/site-traffic"
import { SiteRenameDialog } from "@/components/proxy/site-rename"
import { SiteImportDialog } from "@/components/proxy/site-import"
import { SiteBackupsPanel } from "@/components/proxy/site-backups"
import {
  HourWords,
  destinationMark,
  RouteMark,
  ServingStatus,
  SiteTLS,
  UpstreamHealth,
} from "@/components/proxy/site-marks"
import { siteSettingsHref } from "@/components/proxy/site-tabs"
import { ExpiryStatus } from "@/components/proxy/expiry-status"
import {
  CHIP_LABEL,
  SORT_LABEL,
  exportBundle,
  isDown,
  matchesChip,
  siteCert,
  siteDestination,
  siteUpstreams,
  sortSites,
  stepSelection,
  type SiteChip,
  type SiteReadings,
  type SiteSort,
} from "@/components/proxy/site-filters"
import {
  activeOwner,
  isLeftover,
  matchesSearch,
  siteKind,
  siteTitle,
} from "@/components/proxy/site-details"
import { reloadFailure, reloadOutput } from "@/components/proxy/site-outcome"
import { sitesReadError, sitesReadFailure } from "@/components/proxy/sites-read-failure"
import {
  KEPT_LOAD,
  disabledHint,
  keptLoad,
  loadKnown,
  loadedSince,
  notLiveLabel,
  siteChanges,
} from "@/components/proxy/site-pending"
import { PendingStrip } from "@/components/proxy/pending-strip"
import {
  engineRun,
  hear,
  markUnloaded,
  reloadOutcome,
  stillUnloaded,
  unitState,
  type ReloadOutcome,
  type ReloadsHeard,
  type Unloaded,
  type UnitReading,
} from "@/components/proxy/site-serving"
import { engineUnit, useProxy, useProxyRead } from "@/components/proxy/proxy-context"
import {
  downloadFrom,
  opensFile,
  leftoverRetirement,
  retireLeftovers,
  siteDeletable,
  sitePath,
  siteSwitchable,
  useSiteVerbs,
} from "@/components/proxy/site-verbs"
import { useSiteChanges } from "@/components/proxy/site-changes"
import { isDisabled, sharedNames } from "@/components/proxy/site-order"
import { MonoValue } from "@/components/wire/mono-value"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import { saveText } from "@/lib/download"

/** What a bulk change is called while it runs and once it has landed. */
const BULK = {
  enable: { word: "Enable", busy: "Enabling", done: "enabled" },
  disable: { word: "Disable", busy: "Disabling", done: "disabled" },
  delete: { word: "Delete", busy: "Deleting", done: "deleted" },
} as const

type BulkAction = keyof typeof BULK

/**
 * The chips that name something wrong carry its tone in their word, so the
 * strip says where the trouble is before a count is read. Drawn only while
 * there is one (the strip leaves out an empty chip).
 */
const CHIP_TONE: Partial<Record<SiteChip, string>> = {
  broken: "text-destructive",
  leftover: "text-warning",
  down: "text-destructive",
  notlive: "text-warning",
  expiring: "text-warning",
  plain: "text-warning",
}

/** A card's identity in the list: two entries may share a name across layouts. */
const siteKey = (v: VHost) => `${v.kind}:${v.layout ?? ""}:${v.name}`

/**
 * One read of the list: the rows, and the error when the read failed; and the
 * read of what nginx has not loaded that went with it.
 */
type ListRead = { read: unknown; data: unknown; pending: unknown }

/**
 * A verb in flight on a site. Once it has answered, the card keeps the busy
 * word until the list is read again: dropping it on the answer drew the state
 * from before the change — "disabled" under a toast saying enabled — until
 * the next read arrived. `answered` is the read the page had then.
 * `unloaded` is a change a verb made that nginx did not reload; it outlives
 * the busy word, and a later verb on the site that is refused keeps it.
 */
type Busy = { verb: string; answered?: ListRead; unloaded?: Unloaded }

/**
 * A file open in the config editor: the site's own, or — for a site whose
 * name in sites-enabled holds a separate copy — the copy nginx serves.
 * `override` is a deployment's route an administrator chose to edit anyway;
 * without it, such a route opens read-only.
 */
type OpenFile = { vhost: VHost; served?: boolean; override?: boolean }

/** Whether one of them has nothing to say yet, not even what it said the last time. */
const unread = (...reads: { loading: boolean; data?: unknown }[]) =>
  reads.some((read) => read.loading && read.data === undefined)

/**
 * The host's sites, each one line: what it fronts over the engine serving
 * it, its name over where its requests go, then in aligned columns its last
 * hour, its ports, its TLS and certificate, and whether it is serving. The
 * rows keep the worst-first groups, and each opens the site's own page —
 * what it is, its requests and errors, and its Settings — for every site and
 * every reader. Everything else a site can do is in its menu.
 *
 * A site was a card about 190px tall until 0.8.7, with its route, its notes
 * and three buttons inside, and editing one opened a sheet over this list.
 * The route is the row's second line now, the notes and the feature words
 * are on the site's page, and editing is that page's Settings view: Edit
 * goes there, and so does every `?site=` link that used to open the sheet.
 * Creation and duplication use the same three questions at /proxy/new.
 */
export function SitesPage({ hasNginx }: { hasNginx: boolean }) {
  const { can } = useAuth()
  const router = useRouter()
  const admin = can("system.admin")
  const { status, loading: statusLoading } = useProxy()
  const [editing, setEditing] = useState<OpenFile | null>(null)
  const [filter, setFilter] = useSessionState("proxy.sites.query", "")
  const [chip, setChip] = useSessionState<SiteChip>("proxy.sites.chip.075", "all")
  const [sortChoice, setSort] = useSessionState<SiteSort>("proxy.sites.sort", "urgency")
  // By name, as the bulk endpoint acts: a name two entries share is never
  // selectable, so a name picks out one site.
  const [selected, setSelected] = useState<string[]>([])
  // The site j and k have moved to, which Enter opens.
  const [cursor, setCursor] = useState<string | null>(null)
  const [exporting, setExporting] = useState(false)
  const [renaming, setRenaming] = useState<VHost | null>(null)
  const [importing, setImporting] = useState(false)
  const searchRef = useRef<HTMLInputElement>(null)
  const [pending, setPending] = useState<Record<string, Busy>>({})
  // In the URL so a deployment finding can link straight at the site serving
  // its hostname, and so the browser's back button restores the selection.
  const [requested, setRequested] = useQuerySelection("site")
  useRequestedFilter(setFilter, setChip)
  const { data, error, loading, refresh } = useProxyRead("vhosts")
  const { confirm, dialog } = useConfirm({ refresh })
  // Readings other parts of the proxy own. Each draws nothing where its
  // endpoint does not answer — no certificates readable, no health check or
  // traffic summary on this build — rather than an error on a page about
  // sites, and nothing drawn is never read as "fine".
  const certPoll = useProxyRead("certs")
  const portsPoll = useProxyRead("ports")
  const host = useHost()
  const upstreamPoll = usePoll(
    (signal) => get<SiteUpstreams>("/proxy/upstreams", undefined, signal),
    30_000,
    [],
    { enabled: hasNginx },
  )
  // The summary covers the ingress's routes as well as nginx's sites: a host
  // that serves everything through the Docker Caddy ingress has an hour to
  // read too, and had no column for it.
  const traffics = hasNginx || Boolean(status?.ingressContainer)
  const trafficPoll = usePoll(
    (signal) => get<SitesTraffic>("/proxy/traffic", undefined, signal),
    60_000,
    [],
    { enabled: traffics },
  )
  // Whether the configuration history answers, which is what its verb
  // leads to; it is an administrator's.
  const historyPoll = usePoll(
    (signal) => get<unknown>("/proxy/history/files", undefined, signal),
    0,
    [admin],
    { enabled: admin && hasNginx },
  )
  const hasTraffic = Array.isArray(trafficPoll.data?.sites)
  const hasHistory = historyPoll.data !== undefined
  const sort: SiteSort = sortChoice === "traffic" && !hasTraffic ? "urgency" : sortChoice
  // What on disk nginx has not loaded. `nginx -s reload` answers before
  // nginx has loaded anything, so a read after a reload the page asked for
  // names the load it saw before, and the backend waits for a newer one.
  // `warn` is a reload a verb knows it sent: nginx still on the load from
  // before it refused what it read, which the verb's toast could not know.
  const reloadFrom = useRef<{ after: string; warn: boolean } | undefined>(undefined)
  // Deleting a site leaves its .bak, so the list is read again after every
  // verb, with the sites.
  const backupsPoll = usePoll<SiteBackup[]>(
    (signal) => get("/proxy/site-backups", undefined, signal),
    0,
    [],
    { enabled: admin && hasNginx },
  )
  const pendingPoll = usePoll(
    async (signal) => {
      const expected = reloadFrom.current
      const res = await get<ProxyPending>(
        "/proxy/pending",
        expected ? { after: expected.after } : undefined,
        signal,
      )
      if (reloadFrom.current === expected) reloadFrom.current = undefined
      if (expected?.warn && loadKnown(res) && !loadedSince(expected.after, res)) {
        notify.warning(KEPT_LOAD, { description: keptLoad(res.lastReload), duration: 12_000 })
      }
      return res
    },
    30_000,
    [],
    { enabled: hasNginx },
  )
  const expectReload = (warn: boolean) => {
    const after = pendingPoll.data?.generation
    if (after) reloadFrom.current = { after, warn }
    pendingPoll.refresh()
  }
  // Each read of the list, failed or not, is a new object here: a failed one
  // brings a new error and keeps the rows, a good one brings new rows. The
  // same goes for what is pending, which is read only where there is nginx.
  const read: unknown = error ?? data
  const pendingRead: unknown = hasNginx ? (pendingPoll.error ?? pendingPoll.data) : undefined
  const lastRead = useRef<ListRead>({ read, data, pending: pendingRead })
  useEffect(() => {
    lastRead.current = { read, data, pending: pendingRead }
  })
  // The read Try again asked for is in once `read` moves on from this one.
  const [retryFrom, setRetryFrom] = useState<unknown>(undefined)
  const retrying = retryFrom !== undefined && retryFrom === read

  // Whether the engine runs, read from systemd the way the Overview reads
  // it: an enabled site is served only while it does.
  const unitName = engineUnit(status)
  const unitPoll = usePoll(
    async (signal) => {
      const r = await get<{ unit: SystemdUnit }>(`/systemd/${unitName}`, undefined, signal)
      // Stamped here rather than during render, which has to stay pure.
      return { at: Date.now(), unit: r.unit }
    },
    30_000,
    [unitName],
    { enabled: Boolean(unitName) },
  )
  // systemd answers `not-found` for a unit it has never seen: an nginx run
  // from a container or by hand has none, and then only the verbs' reloads
  // say whether it runs.
  const unitReading: UnitReading | undefined =
    unitPoll.data?.unit.loadState === "loaded" ? unitPoll.data : undefined
  const unitNow = useRef(unitReading)
  useEffect(() => {
    unitNow.current = unitReading
  })
  const [reloads, setReloads] = useState<ReloadsHeard>({})
  const run = engineRun(unitReading, reloads.last)
  // The verbs' reloads are nginx's; a unit is Caddy's only on a host with
  // no nginx, where it serves the Caddyfile's sites and never the Docker
  // ingress's, which is a container with no unit here.
  const caddyEngine = run?.from === "unit" && unitName === "caddy.service"
  const engineName = caddyEngine ? "Caddy" : "nginx"
  const engineStopped = (v: VHost) =>
    run?.running === false &&
    (caddyEngine ? v.kind === "caddy" && Boolean(v.path) : v.kind === "nginx")

  const openNew = (copyFrom?: string) => {
    router.push(copyFrom ? `/proxy/new?copy=${encodeURIComponent(copyFrom)}` : "/proxy/new")
  }
  useNewSiteLink((prefilled) =>
    router.replace(prefilled ? "/proxy/new?step=routing" : "/proxy/new"),
  )
  const editSite = (name: string) => router.push(siteSettingsHref(name))

  // A ?site= link from elsewhere in the dashboard opens that site as soon as
  // its row loads. For an administrator and a file the form saves back where
  // it found it, that is the site's Settings, which the sheet this link
  // opened became. Anyone else, and any other file, gets the config viewer —
  // read-only unless they may write it — derived from the URL rather than
  // copied into state, so the back button closes it and a reload reopens it.
  // A deployment's route, which a deployment links to, opens read-only: its
  // deployment is where it is changed.
  const linked = requested
    ? (data?.find((vhost) => vhost.name === requested && vhost.formEditable) ??
      data?.find((vhost) => vhost.name === requested))
    : undefined
  const linkedForm = admin && linked?.formEditable && !activeOwner(linked) ? linked : undefined
  const rawEditing: OpenFile | null =
    editing ?? (linked && !linkedForm && opensFile(linked) ? { vhost: linked } : null)
  const rawSite = rawEditing?.vhost
  const rawServed = Boolean(rawEditing?.served)
  const rawReadOnly = !admin || Boolean(rawSite && activeOwner(rawSite) && !rawEditing?.override)
  // A link to nothing has no file to open: the overview's finding links it
  // here, and what there is to do with it is take it out.
  const linkedRemoval = admin && linked?.broken === "dangling" && !linked.path ? linked : undefined
  const linkedSettings = linkedForm?.name
  // A route with no file on the host (the Docker Caddy ingress's) has neither
  // a form nor a file to show: the link opened the list and nothing else.
  // Its page is what there is.
  const linkedPage =
    linked && !linkedForm && !opensFile(linked) && !linkedRemoval ? linked.name : undefined
  useEffect(() => {
    // Replaced, so Back from the site's Settings is not this address again.
    if (linkedSettings) router.replace(siteSettingsHref(linkedSettings))
    else if (linkedPage) router.replace(sitePath(linkedPage))
  }, [linkedSettings, linkedPage, router])

  const closeRaw = (open: boolean) => {
    if (open) return
    setEditing(null)
    setRequested(null)
  }

  const hosts = useMemo(() => data ?? [], [data])
  const shared = useMemo(() => sharedNames(hosts), [hosts])
  const arrived = useArrivals(hosts.map(siteKey))
  const counts = useMemo(
    () => ({
      tls: hosts.filter((v) => v.tls).length,
      disabled: hosts.filter(isDisabled).length,
      caddy: hosts.filter((v) => v.kind === "caddy").length,
    }),
    [hosts],
  )
  // What each site hands its requests to, read through the Ports page's list
  // of sockets: each row's logo and the identity line's marks are this answer.
  const listeners = portsPoll.error ? undefined : portsPoll.data
  const apps = useMemo(() => {
    const out = new Map<string, Backend>()
    for (const v of hosts) out.set(siteKey(v), siteBackend(v, listeners ?? [], upstreamPoll.data))
    return out
  }, [hosts, listeners, upstreamPoll.data])
  const projects = useProjects([...apps.values()].some((app) => app.projectId))
  const appOf = (v: VHost) => apps.get(siteKey(v))!
  // A change nginx did not load waits for a reload; with the engine
  // stopped, the rest are enabled rather than serving, and nothing is live.
  const notLive = (v: VHost) =>
    run?.running === false ? undefined : notLiveLabel(v, siteChanges(pendingPoll.data, v))
  // A card whose change nginx has not loaded is not drawn as serving it.
  // Only a card with a link in sites-enabled can carry one: a verb acts on
  // that link, and a conf.d file of the same name is not what it changed.
  const isUnloaded = (v: VHost) =>
    Boolean(v.enabledPath) &&
    stillUnloaded(pending[v.name]?.unloaded, reloads.loadedAt, unitReading)
  const readings: SiteReadings = {
    notLive: (v) => Boolean(notLive(v)),
    unloaded: isUnloaded,
    certs: certPoll.data,
    upstreams: upstreamPoll.data,
    traffic: trafficPoll.data,
  }
  const chipCounts = Object.fromEntries(
    (Object.keys(CHIP_LABEL) as SiteChip[]).map((key) => [
      key,
      hosts.filter((v) => matchesChip(v, key, readings)).length,
    ]),
  ) as Record<SiteChip, number>
  const needle = filter.trim().toLowerCase()
  const visible = sortSites(
    hosts.filter((v) => matchesChip(v, chip, readings) && matchesSearch(v, needle)),
    sort,
    trafficPoll.data,
  )
  // Selection needs a name only one entry answers to, and something to do
  // with it: a file to export, or a switch or a delete for an administrator.
  const selectable = (v: VHost) =>
    v.kind === "nginx" &&
    !shared.has(v.name) &&
    (opensFile(v) || (admin && (siteSwitchable(v) || siteDeletable(v))))
  const chosen = visible.filter((v) => selected.includes(v.name) && selectable(v))
  // A deployment's route is changed from its deployment, one at a time.
  const bulkable = (v: VHost) => admin && !activeOwner(v)
  const toEnable = chosen.filter((v) => bulkable(v) && siteSwitchable(v) && !v.enabled && !v.broken)
  const toDisable = chosen.filter((v) => bulkable(v) && siteSwitchable(v) && v.enabled)
  const toDelete = chosen.filter((v) => bulkable(v) && siteDeletable(v))
  const toExport = chosen.filter(opensFile)
  const allChosen = visible.filter(selectable)
  const toggleSelected = (v: VHost, on: boolean) =>
    setSelected((list) => (on ? [...list, v.name] : list.filter((name) => name !== v.name)))

  const setBusy = (name: string, verb: string) =>
    setPending((p) => ({ ...p, [name]: { verb, unloaded: p[name]?.unloaded } }))
  // The verb has answered: read the list and what is pending again, and
  // hold the busy word until both reads are in — after a reload, once nginx
  // has loaded something newer or plainly has not.
  const reread = (name: string, reloaded: boolean) => {
    const answered = lastRead.current
    setPending((p) => (p[name] ? { ...p, [name]: { ...p[name], answered } } : p))
    refresh()
    unitPoll.refresh()
    if (admin && hasNginx) backupsPoll.refresh()
    if (reloaded) expectReload(true)
    else pendingPoll.refresh()
  }
  /**
   * Takes in how a verb's reload went: whether nginx runs, whether it has
   * every change loaded, and — on a card the verb leaves in the list — the
   * change it did not load.
   */
  const noteReload = (
    name: string,
    res: Parameters<typeof reloadOutcome>[0],
    keepsCard: boolean,
  ): ReloadOutcome | undefined => {
    // eslint-disable-next-line react-hooks/purity -- a verb's handler reads the clock when nginx answers, never during render; the compiler cannot see that through the hooks it is handed to
    const at = Date.now()
    const outcome = reloadOutcome(res, unitNow.current)
    setReloads((r) => hear(r, at, outcome))
    const mark =
      keepsCard && (outcome === "notRunning" || outcome === "failed")
        ? markUnloaded(at, unitNow.current)
        : undefined
    setPending((p) => (p[name] ? { ...p, [name]: { ...p[name], unloaded: mark } } : p))
    return outcome
  }
  // A read that failed after the verb answered, with no good one since,
  // leaves the card with only the rows from before the change: its state
  // is not drawn from them, under a toast saying what the verb did.
  const stateOf = (name: string): { busy?: string; unread?: boolean } => {
    const busy = pending[name]
    if (!busy) return {}
    if (!busy.answered || busy.answered.read === read) return { busy: busy.verb }
    if (hasNginx && busy.answered.pending === pendingRead) return { busy: busy.verb }
    return { unread: Boolean(error) && data === busy.answered.data }
  }
  const retry = () => {
    setRetryFrom(read)
    refresh()
  }
  const failure = error ? sitesReadFailure(error) : undefined

  const { toggle, remove, retire, rename, reportLink, reportRefusal, showOutput, outputDialog } =
    useSiteChanges({
      confirm,
      hosts,
      begin: setBusy,
      heard: noteReload,
      settle: reread,
      // Whatever pointed at the old name on this page — the URL's selection,
      // the cursor, a ticked box — follows it, since that card is gone.
      onRenamed: (vhost, res) => {
        if (requested === vhost.name) setRequested(res.name)
        const moved = siteKey({ ...vhost, name: res.name })
        setCursor((c) => (c === siteKey(vhost) ? moved : c))
        setSelected((list) => list.map((name) => (name === vhost.name ? res.name : name)))
      },
    })

  /** Takes out a link in sites-enabled that no site's switch owns, and says how it went. */
  const removeLink = async (vhost: VHost): Promise<"reported"> => {
    setBusy(vhost.name, "Removing")
    let outcome: ReloadOutcome | undefined
    try {
      const res = await del<VHostLinkResult>(`/proxy/vhosts/${encodeURIComponent(vhost.name)}/link`)
      // A site in sites-available stays listed, now disabled; a link
      // that was all there was leaves the list with its card.
      outcome = noteReload(vhost.name, res, vhost.layout === "sites-available")
      reportLink(res, outcome, `sites-enabled/${vhost.name} removed`, {
        notRunning: "nginx starts without it.",
        notReloaded:
          "If nginx is running, it keeps the configuration from before until a reload succeeds.",
      })
    } catch (err) {
      reportRefusal(`Could not remove sites-enabled/${vhost.name}`, vhost.name, err)
    } finally {
      reread(vhost.name, outcome === "reloaded")
    }
    return "reported"
  }
  /** What a link removal asks, from a card or from the overview's finding. */
  const linkRemoval = (vhost: VHost) => ({
    title: `Remove sites-enabled/${vhost.name}`,
    confirmLabel: "Remove and reload",
    description:
      vhost.broken === "dangling" ? (
        <p>
          The link points at <MonoValue value={vhost.linkTarget ?? ""} />, which is missing.
          Removing it is what lets nginx load its configuration again; nothing else is deleted.
        </p>
      ) : (
        <p>
          nginx stops reading <MonoValue value={vhost.linkTarget ?? ""} /> once it reloads. The file
          itself stays where it is, but nothing on this page links it back.
        </p>
      ),
  })
  const unlink = (vhost: VHost) =>
    confirm({ ...linkRemoval(vhost), action: () => removeLink(vhost) })
  // A save of the site as the form reads it with the switch changed, which
  // the server refuses for a file the form would not write back whole.
  const maintenance = (vhost: VHost, on: boolean) => {
    const apply = async (c?: string) => {
      setBusy(vhost.name, on ? "Starting maintenance" : "Ending maintenance")
      let reloaded = false
      try {
        const res = await post<SiteResult>(
          `/proxy/sites/${encodeURIComponent(vhost.name)}/maintenance`,
          { on },
          { confirm: c },
        )
        if (res.reloadError) {
          notify.warning(`${vhost.name} saved, but nginx did not reload`, {
            description: res.reloadError,
          })
        } else if (!on) {
          notify.success(`${vhost.name} is out of maintenance`)
        }
        reloaded = !res.reloadError
      } finally {
        reread(vhost.name, reloaded)
      }
    }
    if (on) {
      confirm({
        title: "Start maintenance",
        confirmLabel: "Start and reload",
        description: (
          <p>
            Visitors to <b>{vhost.name}</b> get its maintenance page with a 503 as soon as nginx
            reloads. Addresses let past it in the site form, and certificate renewals, still reach
            the site. Edit the page and those addresses in the form.
          </p>
        ),
        action: apply,
      })
      return
    }
    apply().catch((err) => notify.error("Could not end maintenance", err))
  }

  /** A site an import or a restore added: said like any verb's reload, then read. */
  const placed = (res: SitePlacementResult, done: string) => {
    let outcome: ReloadOutcome | undefined
    try {
      outcome = res.enabled ? noteReload(res.name, res, false) : undefined
      reportLink(res, outcome, done, {
        notRunning: "nginx starts with it.",
        notReloaded: res.enabled
          ? "It is not serving until nginx reloads."
          : "It is in sites-available, not enabled.",
      })
      for (const warning of res.warnings) notify.warning(res.name, { description: warning })
    } finally {
      reread(res.name, outcome === "reloaded")
    }
  }

  /** What an NPM import added: said like a bulk change's reload, then read. */
  const npmImported = (res: NpmImportResult) => {
    const count = res.sites.length + res.disabled.length + res.streams.length + res.authFiles.length
    const title = `${plural(count, "item")} imported from Nginx Proxy Manager`
    const outcome = reloadOutcome(res, unitNow.current)
    setReloads((r) => hear(r, Date.now(), outcome))
    const failure = reloadFailure(res)
    if (!failure) {
      notify.success(title, {
        description: res.added.length
          ? `Also added, because a site uses it: ${res.added.join(", ")}.`
          : undefined,
      })
    } else {
      notify.warning(`${title}, not reloaded`, {
        description: `If nginx is running, it keeps the configuration from before until a reload succeeds. ${failure}`,
        duration: 12_000,
        action: showOutput(title, reloadOutput(res)),
      })
    }
    refresh()
    unitPoll.refresh()
    if (outcome === "reloaded") expectReload(true)
    else pendingPoll.refresh()
  }

  // A deployment's route, opened for editing all the same: the form where
  // it saves the file back, the raw editor otherwise.
  const override = (vhost: VHost) => {
    const owner = activeOwner(vhost)
    confirm({
      title: `Edit ${siteTitle(vhost)} anyway`,
      confirmLabel: "Edit anyway",
      description: (
        <p>
          <b>{owner?.project ?? vhost.name}</b> writes this route on every deploy. The next deploy
          replaces whatever is changed here with what the deployment&apos;s own settings say, so a
          lasting change belongs there.
        </p>
      ),
      action: async (): Promise<"reported"> => {
        // Asked here, so the site's Settings open on the form rather than on
        // the same question.
        if (vhost.formEditable) router.push(`${siteSettingsHref(vhost.name)}&anyway=1`)
        else setEditing({ vhost, override: true })
        return "reported"
      },
    })
  }

  // Measured first, so the confirmation says what is about to go.
  const purgeCache = async (vhost: VHost) => {
    const path = `/proxy/sites/${encodeURIComponent(vhost.name)}/cache`
    let usage: SiteCacheUsage
    try {
      usage = await get<SiteCacheUsage>(path)
    } catch (err) {
      notify.error("Could not read the cache", err)
      return
    }
    confirm({
      title: `Purge the cache of ${vhost.name}`,
      confirmLabel: "Purge cache",
      description: usage.exists ? (
        <p>
          {bytes(usage.bytes)} in {plural(usage.files, "file")} under{" "}
          <code className="font-id">{usage.path}</code> is removed. Every request then reaches the
          application until the cache fills again.
        </p>
      ) : (
        <p>Nothing has been cached for {vhost.name} yet, so there is nothing to remove.</p>
      ),
      action: async () => {
        setBusy(vhost.name, "Purging cache")
        try {
          const purged = await del<SiteCacheUsage>(path)
          notify.success(`${bytes(purged.bytes)} purged from ${vhost.name}`)
        } finally {
          reread(vhost.name, false)
        }
      },
    })
  }

  // The routes deleted deployments left, which Remove all takes out the way
  // a deployment removes its own route, on either engine. Each row keeps its
  // busy word while the whole run is in flight.
  const leftovers = hosts.filter(isLeftover)
  const removeLeftovers = () =>
    confirm({
      ...leftoverRetirement(leftovers),
      action: async () => {
        for (const v of leftovers) setBusy(v.name, "Removing")
        try {
          return await retireLeftovers(leftovers)
        } finally {
          for (const v of leftovers) reread(v.name, false)
        }
      },
    })

  const handlers = {
    admin,
    onEdit: (v: VHost) => editSite(v.name),
    onRaw: (v: VHost) => setEditing({ vhost: v }),
    onServed: (v: VHost) => setEditing({ vhost: v, served: true }),
    onDuplicate: (v: VHost) => openNew(v.name),
    onToggle: toggle,
    onMaintenance: maintenance,
    onPurgeCache: purgeCache,
    onDelete: remove,
    onRename: setRenaming,
    onUnlink: unlink,
    onOverride: override,
    onRetire: retire,
    traffic: hasTraffic,
    history: hasHistory,
  }

  /**
   * Enables, disables or deletes the chosen sites as one change: the backend
   * runs nginx -t once over all of them and puts every one back if it
   * refuses, so the answer is about the whole set.
   */
  const runBulk = async (action: BulkAction, targets: VHost[]): Promise<"reported"> => {
    const names = targets.map((v) => v.name)
    const words = BULK[action]
    const title = `${plural(names.length, "site")} ${words.done}`
    const each = (p: Record<string, Busy>, next: (name: string) => Busy | undefined) => {
      const out = { ...p }
      for (const name of names) {
        const busy = next(name)
        if (busy) out[name] = busy
      }
      return out
    }
    setPending((p) => each(p, (name) => ({ verb: words.busy, unloaded: p[name]?.unloaded })))
    let outcome: ReloadOutcome | undefined
    try {
      const res = await post<SitesBulkResult>("/proxy/sites/bulk", { action, names })
      // eslint-disable-next-line react-hooks/purity -- a verb's handler reads the clock when nginx answers, never during render; the compiler cannot see that through the hooks it is handed to
      const at = Date.now()
      outcome = reloadOutcome(res, unitNow.current)
      setReloads((r) => hear(r, at, outcome))
      const mark =
        action !== "delete" && (outcome === "notRunning" || outcome === "failed")
          ? markUnloaded(at, unitNow.current)
          : undefined
      setPending((p) => each(p, (name) => p[name] && { ...p[name], unloaded: mark }))
      setSelected([])
      const failure = reloadFailure(res)
      const already = res.unchanged.length
        ? `${plural(res.unchanged.length, "site was", "sites were")} already ${words.done}.`
        : undefined
      if (!failure) {
        notify.success(title, { description: already })
      } else if (outcome === "notRunning") {
        notify.warning(`${title}; nginx is not running`, {
          description: "nginx starts with the change.",
          duration: 12_000,
          action: showOutput(title, reloadOutput(res)),
        })
      } else {
        notify.warning(`${title}, not reloaded`, {
          description: `If nginx is running, it keeps the configuration from before until a reload succeeds. ${failure}`,
          duration: 12_000,
          action: showOutput(title, reloadOutput(res)),
        })
      }
    } catch (err) {
      reportRefusal(`Could not ${action} ${plural(names.length, "site")}`, title, err)
    } finally {
      const answered = lastRead.current
      setPending((p) => each(p, (name) => p[name] && { ...p[name], answered }))
      refresh()
      unitPoll.refresh()
      if (outcome === "reloaded") expectReload(true)
      else pendingPoll.refresh()
    }
    return "reported"
  }
  const bulk = (action: BulkAction, targets: VHost[]) => {
    // Enabling is the switch a single site takes without asking.
    if (action === "enable") {
      void runBulk(action, targets)
      return
    }
    const words = BULK[action]
    confirm({
      title: `${words.word} ${plural(targets.length, "site")}`,
      confirmLabel: `${words.word} and reload`,
      description: (
        <>
          <p>
            {action === "disable"
              ? "These stop serving as soon as nginx reloads. Their files stay on disk."
              : "Their files and links are removed and nginx reloads. Each file's previous content is kept beside it as <name>.bak, which nginx does not read and this list does not show."}{" "}
            nginx tests the result once; if it refuses, or any one of them cannot be changed, every
            site is put back and nothing changes.
          </p>
          <p className="font-id text-hint break-words">{targets.map((v) => v.name).join(", ")}</p>
        </>
      ),
      action: () => runBulk(action, targets),
    })
  }
  /** The chosen sites' files, as they are on disk now, in one text file. */
  const exportSites = async (targets: VHost[]) => {
    setExporting(true)
    try {
      const files = await Promise.all(
        targets.map(async (v) => ({
          path: v.path,
          content: (await get<{ content: string }>("/proxy/config", { path: v.path })).content,
        })),
      )
      const at = new Date()
      saveText(
        `nginx-sites-${at.toISOString().slice(0, 10)}.conf`,
        exportBundle(files, at),
        "text/plain",
      )
      notify.success(`${plural(files.length, "site")} exported`)
    } catch (err) {
      notify.error("Could not export the sites", err)
    } finally {
      setExporting(false)
    }
  }

  // The keys: n starts a site, and Enter opens the page of the site the
  // cursor is on. `/` is the section's (the proxy layout's), which finds this
  // page's search by `data-page-search`. Never while typing, and never under
  // a sheet, a dialog or a menu, which have keys of their own.
  const keysFree = !rawSite
  useShortcuts(
    {
      n: admin && hasNginx && (() => openNew()),
      Enter: (event) => {
        const site = visible.find((v) => siteKey(v) === cursor)
        if (!site || (event.target && event.target !== document.body)) return false
        router.push(sitePath(site.name))
      },
    },
    { enabled: keysFree },
  )
  const phone = useBelow("sm")
  // j and k walk the list while focus is in it: letters that answer only
  // there are the list's own, so they work with single-key shortcuts off.
  const listRef = useRef<HTMLDivElement>(null)
  const walk = (event: KeyboardEvent, delta: 1 | -1) => {
    // The list is found from the key's own target, which is inside it.
    const list = (event.target as Element).closest("[data-site-list]")
    const href = (event.target as Element).closest("a[href]")?.getAttribute("href")
    const focused = visible.find((v) => sitePath(v.name) === href)
    const next = stepSelection(visible.map(siteKey), focused ? siteKey(focused) : cursor, delta)
    setCursor(next)
    const site = visible.find((v) => siteKey(v) === next)
    if (site) {
      list?.querySelector<HTMLElement>(`a[href="${CSS.escape(sitePath(site.name))}"]`)?.focus()
    }
  }
  useShortcuts(
    { j: (event) => walk(event, 1), k: (event) => walk(event, -1) },
    { scope: listRef, enabled: keysFree },
  )

  // A save that reloaded waits a moment for nginx to load it; one that did
  // not is read at once, and waiting for a load nobody asked for kept its
  // card reading "serving" for the whole wait.
  const saved = (reloaded: boolean) => {
    refresh()
    if (reloaded) expectReload(false)
    else pendingPoll.refresh()
  }

  const header = <PageContext title="Sites" />

  // The cards wait for systemd's reading too, and for what nginx has not
  // loaded: drawn before either, a stopped nginx's sites — or an edit nginx
  // never read — read "serving" until it arrived.
  if (unread({ loading, data }, { loading: statusLoading, data: status }, unitPoll, pendingPoll)) {
    return (
      <Page>
        {header}
        {/* Reserve the verdict and actions while loading to keep the header
            the same height on a phone. */}
        <IdentityHeader
          loading
          fallback={Globe}
          title={host?.hostname}
          facts={<TextShimmer>Reading the sites…</TextShimmer>}
          state
          command
          menu={false}
        />
        <LoadingRows rows={6} />
      </Page>
    )
  }
  if (error && !data) {
    return (
      <Page>
        {header}
        {/* The list is read from nginx, a host Caddy and the ingress
            container, and the last can fail on a server where the first two
            are fine: the block says which, why, and can be asked again. */}
        <ErrorState error={sitesReadError(error)} onRetry={retry} retryable />
      </Page>
    )
  }

  const newSite = admin && hasNginx && (
    <Button size="sm" onClick={() => openNew()} aria-keyshortcuts="n" title="New site (N)">
      <Plus className="size-4" />
      New site
    </Button>
  )
  // Every site's file in a tar.gz with a manifest (password files are never
  // in it), and the way to bring one in: the list's two other commands.
  const listVerbs: Verb[] =
    admin && hasNginx
      ? [
          { key: "import", label: "Import", icon: CloudUpload, run: () => setImporting(true) },
          {
            key: "export",
            label: "Export all",
            icon: Download,
            run: () => downloadFrom("/proxy/sites-export"),
          },
        ]
      : []

  // Grouped only where the grouping says something a chip has not: once a
  // filter is on, its name *is* the group.
  // Nor once another order is chosen: the groups are the urgency order.
  const narrowed = filter.trim().length > 0 || chip !== "all" || sort !== "urgency"
  const active = visible.filter((v) => v.enabled)
  // Off, and nothing to decide about — the distribution's untouched default
  // site, a conf.d file nginx does not read. Drawn under "Serving", the
  // stock default read as one of the sites that serve.
  const idle = visible.filter((v) => !v.enabled)
  const sorted: { key: string; label: string; sites: VHost[] }[] = [
    { key: "serving", label: active.some(engineStopped) ? "Enabled" : "Serving", sites: active },
    { key: "idle", label: "Not in use", sites: idle },
  ].filter((group) => group.sites.length > 0)
  const groups =
    narrowed || sorted.length < 2 ? [{ key: "all", label: "", sites: visible }] : sorted
  const disabledServed = hosts.filter((v) => isDisabled(v) && notLive(v)).length

  // The line's facts, read over every site rather than the ones a filter
  // leaves, so narrowing the list does not narrow what the host is.
  const servingNow = (v: VHost) =>
    v.enabled && !v.broken && !engineStopped(v) && !isUnloaded(v) && !notLive(v)
  const serving = hosts.filter(servingNow).length
  const hour = hasTraffic
    ? hosts.reduce((sum, v) => sum + (siteTraffic(v, trafficPoll.data)?.requests ?? 0), 0)
    : undefined
  const changes =
    run?.running !== false &&
    loadKnown(pendingPoll.data) &&
    (pendingPoll.data.files.length > 0 || pendingPoll.data.problem)
      ? pendingPoll.data
      : undefined
  const verdict = sitesVerdict({
    stopped: run?.running === false,
    engine: engineName,
    total: hosts.length,
  })
  const engines = [
    status?.nginx && { id: "nginx-static", name: status.nginxVersion || "nginx" },
    (status?.caddy || counts.caddy > 0) && {
      id: "caddy",
      name: status?.caddyVersion || (status?.ingressContainer ? "Caddy ingress" : "Caddy"),
    },
  ].filter((e): e is { id: string; name: string } => Boolean(e))
  // Docker alone tells us the runtime. Lead with the engines if no app is known.
  const marks = productsByFrequency(
    hosts.map((v) => (v.enabled ? destinationMark(appOf(v), projects).named : undefined)),
  ).filter((id) => id !== "docker")
  const tiles = marks.length > 0 ? marks : engines.map((e) => e.id)

  return (
    <Page rise>
      {header}

      {/* One total for the host. Only a filtered list adds a matching count. */}
      <IdentityHeader
        className="animate-rise"
        logo={tiles.length > 0 ? <HeadMarks ids={tiles} /> : undefined}
        fallback={Globe}
        title={host?.hostname ?? "This server"}
        // A fact that wants action (a disabled site nginx still serves) comes
        // first, so a phone's one line of facts never clips it.
        facts={
          <>
            {disabledServed > 0 && (
              <Fact className="numeric">
                {counts.disabled} disabled,{" "}
                <span className="text-warning">{disabledHint(disabledServed)}</span>
              </Fact>
            )}
            {run?.running === false && (
              <Fact className="numeric">{plural(hosts.length, "site")}</Fact>
            )}
            <Fact className="numeric">{serving} serving</Fact>
            <Fact className="numeric">{counts.tls} on TLS</Fact>
            {engines.map((engine) => (
              <Fact key={engine.id} product={engine.id}>
                {engine.name}
              </Fact>
            ))}
            {hour !== undefined && (
              <Fact className="numeric">{compactCount(hour)} requests in the hour</Fact>
            )}
            {counts.disabled > 0 && disabledServed === 0 && (
              <Fact className="numeric">{counts.disabled} disabled</Fact>
            )}
          </>
        }
        state={<Status tone={verdict.tone} label={verdict.label} />}
        // An empty list carries the command in its own empty state.
        command={hosts.length > 0 && newSite}
        menu={listVerbs.length > 0 && <VerbMenu verbs={listVerbs} label="More site actions" />}
      />

      {/* The rows stay on a failed read, and would pass for what nginx
          serves now: the rows below are from the last good one. */}
      {error && (
        <Notice live="alert" tone="warning" icon={Warning} title="Could not read the sites again">
          <p className="break-words">{failure?.message}</p>
          {failure?.reason && <p className="break-words">{failure.reason}</p>}
          <p>The sites below are from the last read, and may be out of date.</p>
          {failure?.raw && <ServerEvidence raw={failure.raw} className="mt-1" />}
          <Button
            size="xs"
            variant="outline"
            className="mt-1.5"
            onClick={retry}
            disabled={retrying}
          >
            {retrying ? "Reading…" : "Try again"}
          </Button>
        </Notice>
      )}

      {run?.running === false && (
        <Notice tone="warning" icon={Warning} title={`${engineName} is not running`}>
          <p>
            {run.from === "unit" && unitReading
              ? `systemd reports ${unitReading.unit.name} ${unitState(unitReading.unit)}, so`
              : `The last reload found no ${engineName} process to signal, so`}{" "}
            no {engineName} site below is served until it starts.
          </p>
          {admin && run.from === "unit" && (
            <p>
              <TextLink href="/proxy">Start it from the Overview</TextLink>
            </p>
          )}
        </Notice>
      )}

      {(leftovers.length > 0 || changes) && (
        <NoticeLines
          aria-label="Site warnings"
          className={cn(
            "-mb-3 md:-mb-5",
            leftovers.length > 0 && changes && "lg:grid lg:grid-cols-2 lg:gap-8 lg:divide-y-0",
          )}
        >
          {leftovers.length > 0 && (
            <Leftovers
              sites={leftovers}
              active={leftovers.filter(servingNow).length}
              onRemove={admin ? removeLeftovers : undefined}
            />
          )}
          {changes && (
            <PendingStrip
              pending={changes}
              nginxDir={status?.nginxDir}
              admin={admin}
              onChanged={() => {
                refresh()
                pendingPoll.refresh()
              }}
              showOutput={showOutput}
            />
          )}
        </NoticeLines>
      )}

      {hosts.length === 0 ? (
        <EmptyState
          mark={<ProductLogos ids={["nginx-static", "caddy"]} size="md" />}
          title="No sites found"
          description={
            hasNginx
              ? "Put a domain in front of something running on this machine — the form writes the nginx config for you."
              : "No nginx configuration directory, Caddyfile or shared Caddy ingress was found on this host."
          }
          action={newSite}
        />
      ) : (
        <Panel aria-label="Sites">
          <SiteToolbar
            searchRef={searchRef}
            query={filter}
            onQuery={setFilter}
            matched={visible.length}
            counts={chipCounts}
            chip={chip}
            onChip={setChip}
            sort={sort}
            onSort={setSort}
            hasTraffic={hasTraffic}
          />
          <PanelBody flush className="mt-4 flex min-w-0 flex-col gap-4">
            {chosen.length > 0 && (
              <div
                role="region"
                aria-label="Selected sites"
                className={cn(GROUP, "flex flex-wrap items-center gap-2 px-3 py-2")}
              >
                <span className="text-body font-medium">{chosen.length} selected</span>
                {chosen.length < allChosen.length && (
                  <Button
                    size="xs"
                    variant="ghost"
                    onClick={() => setSelected(allChosen.map((v) => v.name))}
                  >
                    Select all {allChosen.length}
                  </Button>
                )}
                <div className="flex flex-wrap items-center gap-2 sm:ml-auto">
                  {toEnable.length > 0 && (
                    <Button size="xs" variant="outline" onClick={() => bulk("enable", toEnable)}>
                      Enable {toEnable.length}
                    </Button>
                  )}
                  {toDisable.length > 0 && (
                    <Button size="xs" variant="outline" onClick={() => bulk("disable", toDisable)}>
                      Disable {toDisable.length}
                    </Button>
                  )}
                  {toExport.length > 0 && (
                    <Button
                      size="xs"
                      variant="outline"
                      pending={exporting}
                      onClick={() => void exportSites(toExport)}
                    >
                      Export {toExport.length}
                    </Button>
                  )}
                  {toDelete.length > 0 && (
                    <Button size="xs" variant="outline" onClick={() => bulk("delete", toDelete)}>
                      Delete {toDelete.length}
                    </Button>
                  )}
                  <Button size="xs" variant="ghost" onClick={() => setSelected([])}>
                    Clear
                  </Button>
                </div>
              </div>
            )}

            {visible.length === 0 ? (
              <EmptyNote className="py-6">
                {filter.trim()
                  ? `No site matches “${filter.trim()}”.`
                  : "No sites match this filter."}
              </EmptyNote>
            ) : (
              <div ref={listRef} data-site-list className="flex min-w-0 flex-col gap-5">
                {groups.map((group) => (
                  <div key={group.key} className="flex min-w-0 flex-col gap-2">
                    {group.label && <GroupRule label={group.label} />}
                    <ChoiceList aria-label={group.label || "Sites"}>
                      {group.sites.map((vhost, index) => (
                        <SiteRow
                          key={siteKey(vhost)}
                          phone={phone}
                          index={index}
                          vhost={vhost}
                          {...stateOf(vhost.name)}
                          stopped={engineStopped(vhost)}
                          unloaded={isUnloaded(vhost)}
                          notLive={notLive(vhost)}
                          ambiguous={shared.has(vhost.name)}
                          cert={siteCert(vhost, certPoll.data)}
                          health={siteUpstreams(vhost, upstreamPoll.data)}
                          app={appOf(vhost)}
                          hour={siteTraffic(vhost, trafficPoll.data)}
                          arrived={arrived.has(siteKey(vhost))}
                          selectable={allChosen.includes(vhost)}
                          selected={selected.includes(vhost.name)}
                          onSelectedChange={(on) => toggleSelected(vhost, on)}
                          cursor={cursor === siteKey(vhost)}
                          {...handlers}
                        />
                      ))}
                    </ChoiceList>
                  </div>
                ))}
              </div>
            )}
          </PanelBody>
        </Panel>
      )}

      {hasNginx && <UnknownHostsFact admin={admin} />}

      {admin && hasNginx && <AuthFilesPanel />}
      {admin && hasNginx && <AccessListsPanel />}
      {admin && hasNginx && <RouteResolver />}

      {admin && hasNginx && (
        <SiteBackupsPanel
          backups={backupsPoll}
          onRestored={(res) => placed(res, `${res.name} restored`)}
        />
      )}

      <ConfigEditor
        open={rawSite !== undefined}
        onOpenChange={closeRaw}
        path={(rawServed ? rawSite?.enabledPath : rawSite?.path) ?? ""}
        kind={rawSite?.kind ?? "nginx"}
        title={rawServed ? `sites-enabled/${rawSite?.name}` : (rawSite?.name ?? "Configuration")}
        readOnly={rawReadOnly}
        siteDisabled={
          !rawServed &&
          rawSite?.kind === "nginx" &&
          Boolean(rawSite.enabledPath) &&
          !rawSite.enabled
        }
        onSaved={saved}
        actions={(busy) =>
          rawSite &&
          !rawServed && (
            <SiteFileVerbs
              vhost={rawSite}
              admin={admin}
              busy={busy}
              onEdit={(v) => {
                setEditing(null)
                editSite(v.name)
              }}
            />
          )
        }
      />
      <ConfirmDialog
        request={
          linkedRemoval
            ? { ...linkRemoval(linkedRemoval), action: () => removeLink(linkedRemoval) }
            : null
        }
        onOpenChange={(open) => !open && setRequested(null)}
      />
      <SiteImportDialog
        open={importing}
        onOpenChange={setImporting}
        onImported={(res) => placed(res, `${res.name} imported`)}
        onNpmImported={npmImported}
      />
      <SiteRenameDialog
        vhost={renaming}
        onOpenChange={(open) => !open && setRenaming(null)}
        onRename={rename}
      />
      {outputDialog}
      {dialog}
    </Page>
  )
}

type CardProps = {
  phone: boolean
  vhost: VHost
  busy?: string
  /** Changed by a verb, and not read back since: see `ServingStatus`. */
  unread?: boolean
  /** Its engine is not running. */
  stopped?: boolean
  /** Changed by a verb that nginx did not reload. */
  unloaded?: boolean
  /** Its file changed since nginx loaded its configuration: see `ServingStatus`. */
  notLive?: string
  index: number
  ambiguous: boolean
  /** The certificate it serves that ends soonest, when the inventory has it. */
  cert?: Certificate
  /** Its upstreams as the health check last found them. */
  health: SiteUpstreamHealth[]
  /** What the site hands its requests to, where it proxies. */
  app: Backend
  /** Its last hour, when the traffic summary could read its log. */
  hour?: SiteTrafficReading
  /** New since the last read of the list: it rises in (§11). */
  arrived: boolean
  selectable: boolean
  selected: boolean
  onSelectedChange: (selected: boolean) => void
  /** The site j and k have moved to. */
  cursor: boolean
  /** The traffic and history pages answer; see `useSiteVerbs`. */
  traffic: boolean
  history: boolean
  admin: boolean
  onEdit: (v: VHost) => void
  onRaw: (v: VHost) => void
  onServed: (v: VHost) => void
  onDuplicate: (v: VHost) => void
  onToggle: (v: VHost, enabled: boolean) => void
  onMaintenance: (v: VHost, on: boolean) => void
  onPurgeCache: (v: VHost) => void
  onDelete: (v: VHost) => void
  onRename: (v: VHost) => void
  onUnlink: (v: VHost) => void
  onOverride: (v: VHost) => void
  onRetire: (v: VHost) => void
}

/**
 * A site at the same height whatever it holds: what it fronts with
 * the engine serving it in the tile's corner, as the overview's Routes list
 * draws it, its name over what it is and where its requests go,
 * then in aligned columns its last hour, the ports it listens on, its TLS
 * and how long its certificate has, and its state. Opening it is the site's
 * page, for every site and every reader: a Docker Caddy route with no file
 * to edit still has requests to read, and a link to nothing is explained
 * there. Everything else it can do is in its menu, the same verbs the card
 * drew as three buttons and a menu.
 *
 * The state is one word: an upstream that refuses is what its visitors meet,
 * so it takes the place of "serving"; anything the switch or nginx says about
 * the site itself is said first. A phone's row is the name on a line of its
 * own and `PhoneSiteLine` under it.
 */
function SiteRow({
  phone,
  vhost,
  busy,
  unread,
  stopped,
  unloaded,
  notLive,
  index,
  ambiguous,
  cert,
  health,
  app,
  hour,
  arrived,
  selectable,
  selected,
  onSelectedChange,
  cursor,
  ...handlers
}: CardProps) {
  const verbs = useSiteVerbs({ vhost, busy, ambiguous, ...handlers })
  // A link to nothing has no domain or upstream to draw, only where it points.
  const linkOnly = vhost.broken === "dangling" && !vhost.path
  const title = siteTitle(vhost)
  const names = vhost.serverNames.join(", ")
  const destination = siteDestination(vhost) || "served by configuration"
  const origin = siteKind(vhost)
  const answering = cardAnswering(app, { kind: origin, destination })
  const kind = answering ? `${answering} · ${origin}` : origin
  // The title is the first domain. What it leaves unsaid goes before the
  // arrow: the file where that is another word, else the other domains.
  const beside = vhost.name !== title ? vhost.name : names !== title ? names || "Default host" : ""
  const leftover = isLeftover(vhost)
  const ports = listenPorts(vhost.listen)
  // The words the switch and nginx have about the site come before its
  // upstream's: a site that is off has no visitors for a dead upstream to fail.
  const plainlyServing =
    !busy && !unread && !vhost.broken && !stopped && !unloaded && !notLive && vhost.enabled
  // A leftover's upstream is often gone with its deployment; what there is
  // to do about it is remove the route, which is the word it keeps.
  const down = plainlyServing && !leftover && health.some(isDown)
  const narrowHour = handlers.traffic && !linkOnly ? hour : undefined
  const encryption = siteEncryption(vhost, cert)
  const risk = !linkOnly && compactExposure(encryption)
  // Where they are on the line, a kind the tile already says (its engine, the
  // application whose logo it draws) gives them its place; one that names an
  // owner or a leftover keeps it.
  const tileSaysKind = !activeOwner(vhost) && !leftover
  const kindHidden =
    tileSaysKind && narrowHour
      ? "@max-5xl/choice:hidden"
      : tileSaysKind && risk
        ? "@max-3xl/choice:hidden"
        : "max-sm:hidden"
  const state = down ? (
    <UpstreamHealth targets={health} />
  ) : (
    <ServingStatus
      vhost={vhost}
      busy={busy}
      unread={unread}
      stopped={stopped}
      unloaded={unloaded}
      notLive={notLive}
    />
  )
  const details = (
    <span className="flex min-w-0 items-center gap-1.5">
      {risk && (
        <span
          className={cn(
            "shrink-0 @max-3xs/choice:max-w-full @max-3xs/choice:whitespace-normal @3xl/choice:hidden",
            encryption.tone === "danger" && "text-destructive",
            encryption.tone === "warning" && "text-warning",
          )}
        >
          {risk}
        </span>
      )}
      {narrowHour && (
        <HourWords
          hour={narrowHour}
          compact
          className="min-w-0 truncate @max-3xs/choice:max-w-full @max-3xs/choice:whitespace-normal @5xl/choice:hidden"
        />
      )}
      {(narrowHour || risk) && (
        <span
          aria-hidden
          className={cn(
            "shrink-0",
            narrowHour ? "@5xl/choice:hidden" : "@3xl/choice:hidden",
            narrowHour && risk && "@max-2xl/choice:hidden",
          )}
        >
          ·
        </span>
      )}
      {/* Half the line where a file wants the rest, more where only the destination
          follows: a leftover's reason was cut beside room. */}
      <span
        className={cn(
          "min-w-0 truncate",
          !linkOnly && (beside ? "max-w-1/2" : "max-w-2/3"),
          kindHidden,
        )}
        title={kind}
      >
        {kind}
      </span>
      {!linkOnly && (
        <>
          <span aria-hidden className={cn("shrink-0", kindHidden)}>
            ·
          </span>
          <span
            data-slot="site-route"
            className={cn(
              "@container/route flex min-w-0 flex-1 items-center gap-1.5 font-id",
              narrowHour && risk && "@max-2xl/choice:hidden",
            )}
            title={`${beside || names || "Default host"} → ${destination}`}
          >
            {/* A file name may use the room left by the destination.
                When the route itself is narrow, retain it in the title. */}
            {beside && (
              <span className="flex min-w-0 items-center gap-1.5 max-sm:hidden @max-3xs/route:hidden">
                <span className={cn("truncate", !names && "font-sans")}>{beside}</span>
                <ArrowRight aria-hidden className="size-3 shrink-0" />
              </span>
            )}
            <span
              className={cn(
                "max-w-full shrink-0 truncate",
                vhost.enabled && "text-foreground",
                beside && "@3xs/route:max-w-3/4",
              )}
            >
              {destination}
            </span>
          </span>
        </>
      )}
    </span>
  )
  return (
    <ChoiceRow
      href={sitePath(vhost.name)}
      verb={`Open ${title}`}
      index={index}
      busy={Boolean(busy)}
      wrapTitle
      className={cn(phone && "gap-2 px-2", cursor && rowChosen, arrived && "animate-rise")}
      off={!vhost.enabled}
      leading={
        <>
          {cursor && <ScrollHere />}
          {/* One tile on every row, so the names stand on one edge: what
              the site's visitors reach, the engine in its corner. */}
          <RouteMark vhost={vhost} backend={app} />
        </>
      }
      title={
        phone ? (
          <span
            aria-hidden
            className="block max-w-full truncate @max-3xs/choice:whitespace-normal"
            title={title}
          >
            {title}
          </span>
        ) : (
          title
        )
      }
      description={
        phone ? (
          <PhoneSiteLine
            state={state}
            risk={risk}
            riskTone={encryption.tone}
            hour={narrowHour}
            target={linkOnly ? vhost.linkTarget || kind : destination}
            route={linkOnly ? undefined : `${beside || names || "Default host"} → ${destination}`}
            off={!vhost.enabled}
          />
        ) : (
          details
        )
      }
      trailing={
        !phone && (
          <>
            {/* The hour's column is there on a host whose traffic summary
              answers, on every row or on none, so the columns after it stand
              in one line down the list. */}
            {handlers.traffic && (
              <span className="flex w-36 justify-end @max-5xl/choice:hidden">
                {hour && !linkOnly && <HourWords hour={hour} />}
              </span>
            )}
            <span
              className="w-16 truncate text-right font-id text-hint text-muted-foreground @max-4xl/choice:hidden"
              title={vhost.listen.join(" · ")}
            >
              {linkOnly ? "" : ports.map((port) => `:${port}`).join(" ")}
            </span>
            <span className="flex w-24 text-hint @max-3xl/choice:hidden">
              {!linkOnly && <SiteTLS vhost={vhost} />}
            </span>
            <span className="flex w-20 text-hint @max-3xl/choice:hidden">
              {cert && !linkOnly && <ExpiryStatus cert={cert} />}
            </span>
            <span className="flex w-36 justify-end @max-2xl/choice:w-auto @max-2xl/choice:max-w-28 @max-2xl/choice:*:whitespace-normal">
              {state}
            </span>
          </>
        )
      }
      actions={
        <PlainActions>
          {/* The box keeps its place on a row that cannot be chosen, so the
              menus stand in one column. On touch it needs the same slot as
              the menu so their 44px press boxes meet at the gap. */}
          <span className="flex size-5 items-center justify-center max-sm:hidden pointer-coarse:size-10">
            {selectable && (
              <Checkbox
                aria-label={`Select ${title}`}
                checked={selected}
                onCheckedChange={(on) => onSelectedChange(on === true)}
              />
            )}
          </span>
          {verbs.length > 0 ? (
            <VerbMenu verbs={verbs} label={`More actions for ${title}`} />
          ) : (
            <span aria-hidden className="size-8 pointer-coarse:size-10" />
          )}
        </PlainActions>
      }
    />
  )
}

/**
 * The line under a site's name on a phone: its state, then a certificate that
 * needs a hand, its last hour and where its requests go. What does not fit
 * gives way from the end: the address first, then an hour that went well. A
 * refusal, its failures and its certificate are kept, on a line more.
 */
function PhoneSiteLine({
  state,
  risk,
  riskTone,
  hour,
  target,
  route,
  off,
}: {
  state: React.ReactNode
  risk?: string | false
  riskTone?: "danger" | "warning"
  hour?: SiteTrafficReading
  target: string
  /** The names and the address they reach, for the hover; a link to nothing has none. */
  route?: string
  /** A site that is not served: its address takes the line's ink. */
  off?: boolean
}) {
  const quiet = hour && errorRateTone(hour.errorRate) === "default"
  return (
    <span className="flex min-h-5 min-w-0 flex-wrap items-center gap-x-2">
      <span className="flex max-w-full shrink-0 items-center @max-3xs/choice:*:whitespace-normal">
        {state}
      </span>
      {risk && (
        <span
          className={cn(
            "shrink-0 @max-3xs/choice:max-w-full @max-3xs/choice:whitespace-normal",
            riskTone === "danger" && "text-destructive",
            riskTone === "warning" && "text-warning",
          )}
        >
          {risk}
        </span>
      )}
      {hour && (
        <HourWords
          hour={hour}
          compact
          className={cn(
            "min-w-0 truncate @max-3xs/choice:max-w-full @max-3xs/choice:whitespace-normal",
            risk && quiet && "@3xs/choice:flex-1 @3xs/choice:@max-xs/choice:hidden",
          )}
        />
      )}
      {/* It takes the room the others leave and asks for none, the gap before
          it included, so it never makes a line of its own. Where that is too
          little to read, the address wraps under the empty box and is clipped. */}
      <span
        data-slot={route ? "site-route" : undefined}
        className={cn(
          "-ml-2 flex h-5 min-w-0 flex-1 flex-wrap overflow-hidden font-id",
          hour && risk && "hidden",
        )}
        title={route}
      >
        <span aria-hidden className="h-5 w-0" />
        <span className={cn("min-w-20 flex-1 truncate leading-5", hour ? "pl-1.5" : "pl-2")}>
          {hour && (
            <span aria-hidden className="mr-1.5">
              ·
            </span>
          )}
          <span className={cn(!off && "text-foreground")}>{target.replace(/^http:\/\//, "")}</span>
        </span>
      </span>
    </span>
  )
}

/** A review names the domains and files before the existing removal confirmation. */
function Leftovers({
  sites,
  active,
  onRemove,
}: {
  sites: VHost[]
  active: number
  onRemove?: () => void
}) {
  const [review, setReview] = useState(false)
  const count = sites.length
  return (
    <>
      <NoticeLine
        tone="warning"
        title={
          <span data-slot="site-leftovers" role="status">
            {plural(count, "leftover route")}
            {active === count
              ? count === 1
                ? " still answers"
                : " still answer"
              : active
                ? ` · ${active} active`
                : ""}
          </span>
        }
      >
        <Button
          size="xs"
          variant="outline"
          aria-label="Review leftover routes"
          aria-haspopup="dialog"
          onClick={() => setReview(true)}
        >
          Review
        </Button>
      </NoticeLine>
      <Modal
        open={review}
        onOpenChange={setReview}
        title={plural(count, "leftover route")}
        initialFocus="body"
        bodyClassName="scroll-fade space-y-3 p-4 text-body"
        footer={
          onRemove && (
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                setReview(false)
                onRemove()
              }}
            >
              {count === 1 ? "Remove route" : "Remove all"}
            </Button>
          )
        }
      >
        <p className="leading-relaxed text-muted-foreground">
          Deleted or archived deployments can leave routes answering their domains.
        </p>
        <ul className="min-w-0 divide-y divide-hairline">
          {sites.map((site) => (
            <li key={siteKey(site)} className="flex min-h-11 flex-col gap-1 py-2 wrap-anywhere">
              <TextLink
                href={sitePath(site.name)}
                className="hit-area w-fit max-w-full font-medium"
              >
                {site.serverNames.join(", ") || siteTitle(site)}
              </TextLink>
              <span className="text-hint text-muted-foreground">{siteKind(site)}</span>
              <span className="font-id text-hint">{site.path || site.name}</span>
            </li>
          ))}
        </ul>
      </Modal>
    </>
  )
}

/** The ports a site listens on, each once, in the order nginx was told them. */
function listenPorts(listen: string[]): string[] {
  const ports: string[] = []
  for (const entry of listen) {
    const port = entry.match(/(\d+)(?!.*\d)/)?.[1]
    if (port && !ports.includes(port)) ports.push(port)
  }
  return ports
}

/** Keep the most urgent filters and the selected one next to search when they fit.
 * The menu always has the complete set and takes the sort on a narrow screen. */
function SiteToolbar({
  searchRef,
  query,
  onQuery,
  matched,
  counts,
  chip,
  onChip,
  sort,
  onSort,
  hasTraffic,
}: {
  searchRef: React.Ref<HTMLInputElement>
  query: string
  onQuery: (query: string) => void
  matched: number
  counts: Record<SiteChip, number>
  chip: SiteChip
  onChip: (value: SiteChip) => void
  sort: SiteSort
  onSort: (value: SiteSort) => void
  hasTraffic: boolean
}) {
  const compactSort = useBelow("md")
  const filterSummary = [
    (query.trim() || chip !== "all") && `${matched} of ${plural(counts.all, "site")}`,
    chip !== "all" && CHIP_LABEL[chip],
    sort !== "urgency" && `By ${SORT_LABEL[sort].toLowerCase()}`,
  ]
    .filter(Boolean)
    .join(" · ")
  const choices = (Object.keys(CHIP_LABEL) as SiteChip[]).filter(
    (key) => key === "all" || key === chip || counts[key] > 0,
  )
  const quick = choices.slice(0, 4)
  if (!quick.includes(chip)) quick[quick.length - 1] = chip
  const sorts = (Object.keys(SORT_LABEL) as SiteSort[]).filter(
    (key) => key !== "traffic" || hasTraffic,
  )
  return (
    <>
      <ListToolbar
        className="@container/toolbar"
        search={
          <>
            <SearchInput
              ref={searchRef}
              value={query}
              onChange={(event) => onQuery(event.target.value)}
              placeholder="Find a site"
              aria-label="Search sites"
              aria-keyshortcuts="/"
              title="Name, domain, upstream, port, file or path"
              clearable
              containerClassName="flex-[1_1_11rem] max-sm:basis-36 sm:w-auto @max-3xs/toolbar:basis-full"
            />
            <ChipStrip
              aria-label="Filter sites"
              bleed={false}
              className="hidden xl:@4xl/toolbar:flex"
            >
              {quick.map((key) => (
                <FilterChip key={key} selected={chip === key} onClick={() => onChip(key)}>
                  <span className={CHIP_TONE[key]}>{CHIP_LABEL[key]}</span>
                  {key !== "all" && <ChipCount>{counts[key]}</ChipCount>}
                </FilterChip>
              ))}
            </ChipStrip>
          </>
        }
        actions={
          <>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  size="sm"
                  variant="outline"
                  className={cn(
                    "max-sm:h-11 pointer-coarse:h-11",
                    choices.length === quick.length && "xl:@4xl/toolbar:hidden",
                  )}
                >
                  <span className="xl:@4xl/toolbar:hidden">Filters</span>
                  <span className="hidden xl:@4xl/toolbar:inline">More filters</span>
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                phoneTitle={compactSort ? "Sort and filter sites" : "Site filters"}
                align="end"
                className="w-52"
                aria-label="Site filters"
              >
                {compactSort && (
                  <>
                    <DropdownMenuLabel>Sort sites</DropdownMenuLabel>
                    <DropdownMenuRadioGroup
                      value={sort}
                      onValueChange={(value) => onSort(value as SiteSort)}
                    >
                      {sorts.map((key) => (
                        <DropdownMenuRadioItem key={key} value={key}>
                          {SORT_LABEL[key]}
                        </DropdownMenuRadioItem>
                      ))}
                    </DropdownMenuRadioGroup>
                    <DropdownMenuSeparator />
                  </>
                )}
                <DropdownMenuLabel>Filter sites</DropdownMenuLabel>
                <DropdownMenuRadioGroup
                  value={chip}
                  onValueChange={(value) => onChip(value as SiteChip)}
                >
                  {choices.map((key) => (
                    <DropdownMenuRadioItem key={key} value={key}>
                      <span className={CHIP_TONE[key]}>{CHIP_LABEL[key]}</span>
                      {key !== "all" && <ChipCount className="ml-auto">{counts[key]}</ChipCount>}
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </DropdownMenuContent>
            </DropdownMenu>
            <Select
              value={sort}
              onValueChange={(value) => onSort(value as SiteSort)}
              size="sm"
              className="w-36 max-md:hidden"
              aria-label="Sort sites"
            >
              {sorts.map((key) => (
                <SelectItem key={key} value={key}>
                  {SORT_LABEL[key]}
                </SelectItem>
              ))}
            </Select>
          </>
        }
      />
      {filterSummary && (
        <div className="mt-2 flex min-w-0 items-center gap-2 text-hint text-muted-foreground">
          <span role="status">{filterSummary}</span>
          <Button
            size="xs"
            variant="ghost"
            className="ml-auto"
            onClick={() => {
              onQuery("")
              onChip("all")
              onSort("urgency")
            }}
          >
            Reset
          </Button>
        </div>
      )}
    </>
  )
}

/** The site's verbs the file's sheet carries in its header. */
const EDITOR_VERBS = ["open", "scan", "log", "errors", "edit", "deployment"]

/** Brings the site j or k moved to into view as it becomes the one. */
function ScrollHere() {
  return <span aria-hidden ref={(el) => el?.scrollIntoView({ block: "nearest" })} />
}

/**
 * The site's own verbs in the raw editor's header: the ones that still make
 * sense with the file open. Edit waits while a save is in flight. The Sites
 * list and a site's own page open the same sheet.
 */
export function SiteFileVerbs({
  vhost,
  admin,
  busy,
  onEdit,
  verbs: keys = EDITOR_VERBS,
}: {
  vhost: VHost
  admin: boolean
  busy: boolean
  onEdit: (vhost: VHost) => void
  /** Which of the site's verbs its header carries: the site's page leaves out the way to itself. */
  verbs?: string[]
}) {
  const noop = () => {}
  const verbs = useSiteVerbs({
    vhost,
    admin,
    busy: busy ? "Saving" : undefined,
    onEdit,
    onRaw: noop,
    onServed: noop,
    onDuplicate: noop,
    onToggle: noop,
    onDelete: noop,
    onRename: noop,
    onUnlink: noop,
    onOverride: noop,
  }).filter((v) => keys.includes(v.key))
  return <VerbBar verbs={verbs.map((v) => ({ ...v, inline: true }))} className="ml-auto" />
}

/** Adopt a search or the overview's failed routes once, then let the reader change it. */
function useRequestedFilter(setFilter: (text: string) => void, setChip: (chip: SiteChip) => void) {
  const params = useSearchParams()
  const asked = params.get("q")
  const down = params.get("chip") === "down"
  const search = useEffectEvent(() => {
    setFilter(asked ?? "")
    setChip(down ? "down" : "all")
    const url = new URL(window.location.href)
    url.searchParams.delete("q")
    if (down) url.searchParams.delete("chip")
    window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`)
  })
  useEffect(() => {
    if (asked !== null || down) search()
  }, [asked, down])
}
