"use client"

import { useEffect, useMemo, useRef, useState } from "react"
import { useColumnWidth } from "@/hooks/use-column-width"
import Link from "@/components/link"
import { useRouter, useSearchParams } from "next/navigation"
import { forgetSessionState, useSessionState } from "@/lib/view-state"
import { Connection, Plus, Slash, Warning } from "@/components/icons"
import { notify } from "@/lib/toast"
import { errorMessage, get, post } from "@/lib/api"
import { plural } from "@/lib/format"
import type {
  StreamEntry,
  StreamIncludeResult,
  StreamSpec,
  StreamTrafficSummary,
} from "@/lib/types"
import {
  STREAM_FILTERS,
  byUrgency,
  blocksReloads,
  disconnectChange,
  duplicateSpec,
  moduleLabel,
  moduleMissing,
  protocolLabel,
  saveBlocked,
  stateStatus,
  streamDraftFromQuery,
  streamFilterCounts,
  streamMatchesFilter,
  streamMatchesQuery,
  streamsLive,
  type StreamFilter,
} from "@/lib/streams"
import { cn } from "@/lib/utils"
import { usePoll } from "@/hooks/use-poll"
import { useAuth } from "@/hooks/use-auth"
import { useShortcuts } from "@/hooks/use-shortcuts"
import { useConfirm } from "@/components/confirm-dialog"
import { ChoiceList, ChoiceRow } from "@/components/choice-row"
import { Fact } from "@/components/fact-line"
import { IdentityHeader } from "@/components/identity-header"
import { Page, PageContext } from "@/components/page"
import { SearchInput } from "@/components/search-input"
import { Panel, PanelBody, PanelHeader, PanelToolbar } from "@/components/panel"
import { ListToolbar } from "@/components/toolbar"
import { ChipCount, ChipStrip, FilterChip } from "@/components/chips"
import {
  ProductLogo,
  ProductLogos,
  hasProductLogo,
  portProduct,
  productsByFrequency,
} from "@/components/product-logo"
import { EmptyNote, EmptyState, ErrorState, Notice } from "@/components/state"
import { LoadingRows } from "@/components/loading"
import { Status } from "@/components/status-dot"
import { VerdictButton } from "@/components/verdict-button"
import { Button } from "@/components/ui/button"
import { VerbMenu, type Verb } from "@/components/verbs"
import { HeadMarks } from "@/components/proxy/head-marks"
import { ConfigEditor } from "@/components/proxy/config-editor"
import { MissingThing } from "@/components/missing-thing"
import { EngineSetup } from "@/components/proxy/engine-setup"
import { StreamSetup } from "@/components/proxy/stream-setup"
import { BLANK, StreamForm } from "@/components/proxy/stream-form"
import { TestResults, useStreamVerbs } from "@/components/proxy/stream-verbs"
import {
  hourWords,
  legacyStreamHref,
  restrictionWords,
  routeLine,
  streamHref,
  streamsVerdict,
} from "@/components/proxy/stream-facts"
import { useProxy, useProxyRead } from "@/components/proxy/proxy-context"

/**
 * Forwarding the things that do not speak HTTP.
 *
 * A Postgres replica, a game server, an SSH bastion, a syslog collector —
 * nginx carries all of them through its stream module, and without it a
 * single-server operator with one non-HTTP service has to leave the dashboard
 * and write nginx by hand.
 *
 * Two things stand between a file here and a forwarded port, and the page has
 * to be loud about both, in order: nginx needs the stream module — Debian and
 * Ubuntu ship it as a separate package, and a stream block without it stops
 * nginx reloading at all — and nginx.conf has to include this directory from a
 * top-level stream block, or the files are written and silently ignored. The
 * page installs the one and connects the other (stream-setup.tsx), and takes
 * its own include out again from the identity line's menu.
 *
 * It opens on what it is about — the module, the forwards and the verdict on
 * them, with New stream at the line's end — then the forwards as one-line
 * rows, each a way to that stream's own page. Four tiles stood on top until
 * 0.8.7 (Live, TCP, UDP, Open to anyone): Live is the verdict at the line's
 * end, a press of which narrows the list to what it counts; TCP and UDP were
 * already the chips; Open to anyone is a fact in the line and a warning
 * colour on the row. A picture of the ports wired through nginx to where they
 * go stood between the line and the rows until 0.9.22 (#721); each row says
 * its port, who may connect and where it goes.
 */
export function StreamsPage() {
  const { can } = useAuth()
  const router = useRouter()
  const proxy = useProxy()
  const [form, setForm] = useSessionState("proxy.streams.form", { open: false, session: 0 })
  // A new stream's starting fields — a duplicate, or a link's ?new=1 — kept
  // for the tab like the form's own fields, so a reload opens the same form.
  const [draft, setDraft] = useSessionState<StreamSpec | null>("proxy.streams.draft", null)
  const [raw, setRaw] = useState<StreamEntry | null>(null)
  const [chip, setChip] = useSessionState<StreamFilter>("proxy.streams.filter", "all")
  const [query, setQuery] = useSessionState("proxy.streams.query", "")
  // At @2xl/choice the last hour's column also holds a test result.
  const [forwards, width] = useColumnWidth<HTMLUListElement>("rem")
  const params = useSearchParams()
  const { data, error, refresh } = useProxyRead("streams")
  const { confirm, dialog } = useConfirm({ refresh }, data)
  // A re-check reads the listing again; it is over when the reading it was
  // asked from is replaced — by the next one, or by a failure.
  const reading: unknown = error ?? data
  const [checkingFrom, setCheckingFrom] = useState<unknown>(undefined)
  const checking = checkingFrom !== undefined && checkingFrom === reading
  const recheck = () => {
    setCheckingFrom(reading)
    refresh()
  }
  // The last hour of every stream that logs; a stream that does not log has
  // no figure rather than a zero it never measured.
  const { data: summaries } = usePoll<Record<string, StreamTrafficSummary>>(
    (signal) => get("/proxy/streams/traffic", undefined, signal),
    60_000,
  )
  const admin = can("system.admin")
  const noNginx = !proxy.loading && !proxy.hasNginx
  // Caddy in a container holds ports 80 and 443 here, so the page must not
  // offer an nginx that would be installed to answer on them.
  const ingress = noNginx && Boolean(proxy.status?.ingressContainer)

  const openNew = (start: StreamSpec | null = null) => {
    // A starting point replaces whatever a closed-by-reload new form left
    // behind, which would otherwise win over it.
    forgetSessionState("proxy.stream.form.new.")
    setDraft(start)
    setForm((f) => ({ open: true, session: f.session + 1 }))
  }

  // Paused streams are listed with the rest, apart only from the counts of
  // what nginx reads.
  const listed = useMemo(() => [...(data?.streams ?? []), ...(data?.paused ?? [])], [data])
  const chips = useMemo(() => streamFilterCounts(listed), [listed])
  const shown = useMemo(
    () =>
      listed
        .filter((stream) => streamMatchesFilter(stream, chip) && streamMatchesQuery(stream, query))
        .sort(byUrgency),
    [listed, chip, query],
  )

  const live = data ? streamsLive(data) : false
  const blocked = data ? saveBlocked(data) : null
  const canCreate = admin && !noNginx && !blocked

  // ?stream=<name> was the form over this list; a stream has a page of its
  // own now, and the old address lands on it — on Settings where the form
  // would have opened. ?new=1&listen=&upstream=&protocol= still opens a new
  // one filled in, once the first listing is here to check against. The
  // parameters are then taken out of the address, so a reload or Back does
  // not open the form again over one closed by hand.
  const linked = useRef(false)
  useEffect(() => {
    if (!data || linked.current) return
    linked.current = true
    const name = params.get("stream")
    if (name) {
      router.replace(
        legacyStreamHref(
          name,
          listed.find((s) => s.name === name),
          admin,
        ),
      )
      return
    }
    const start = streamDraftFromQuery(params)
    if (!start) return
    if (canCreate) openNew({ ...BLANK, ...start })
    const url = new URL(window.location.href)
    for (const key of ["new", "listen", "upstream", "protocol", "name"]) {
      url.searchParams.delete(key)
    }
    window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when the first listing lands; the address is then cleared
  }, [data])

  // "n" starts a new stream, as on the other lists. `/` is the section's (the
  // proxy layout's), which finds this page's filter by `data-page-search`.
  // `useShortcuts` holds both while the reader types, while a dialog or menu
  // owns the keyboard, and when single-key shortcuts are off; n also waits
  // while a form or the raw config is open.
  const formOpen = form.open || raw !== null
  useShortcuts({ n: canCreate && (() => openNew()) }, { enabled: !formOpen })

  const verbs = useStreamVerbs({
    admin,
    confirm,
    refresh,
    checking,
    recheck,
    onDuplicate: canCreate ? (stream) => openNew(duplicateSpec(stream)) : undefined,
    onRaw: setRaw,
  })

  // Only the include the dashboard added can be taken out from here; one
  // written by hand stays for the hand that wrote it.
  const connection = data?.connection
  const disconnect = () => {
    if (!connection || !data) return
    let result: StreamIncludeResult | undefined
    confirm((now = data) => {
      const count = now.streams.length
      return {
        title: "Disconnect the stream directory",
        confirmLabel: "Disconnect and reload",
        description: (
          <p>
            nginx stops reading <code className="font-id">{now.dir}</code>
            {count > 0
              ? `, and ${count === 1 ? "its stream stops" : `its ${count} streams stop`} forwarding as soon as it reloads`
              : ""}
            . {disconnectChange(connection.mode, connection.path)} The stream files stay, and
            Connect puts it back.
          </p>
        ),
        action: async () => {
          result = await post<StreamIncludeResult>("/proxy/streams/include/remove", {
            reload: true,
          })
          refresh()
        },
        onDone: () => {
          if (result?.reloadError) {
            notify.warning("nginx did not reload", {
              description: `The include is out and nginx's test passed, but the streams forward until nginx reloads: ${result.reloadError}`,
            })
          }
        },
      }
    })
  }
  const directoryVerbs: Verb[] =
    admin && connection
      ? [{ key: "disconnect", label: "Disconnect", icon: Slash, danger: true, run: disconnect }]
      : []

  const verdict = data ? streamsVerdict(data, listed) : null
  // "Not live" also includes quiet or shadowed streams that do not block
  // reloads. Name only ports nginx has confirmed another listener holds.
  const blockers = live ? (data?.streams.filter(blocksReloads) ?? []) : []
  const newStream = admin && !noNginx && data && !blocked && (
    // Staging a forward is still useful before nginx reads the directory,
    // but not while its test refuses every file there: the notice under the
    // line says why, and a form could only end in "Not saved".
    <Button
      size="sm"
      variant={live ? "default" : "outline"}
      onClick={() => openNew()}
      aria-keyshortcuts="n"
      title="New stream (N)"
    >
      <Plus className="size-4" />
      {live ? "New stream" : "Prepare a stream"}
    </Button>
  )

  // The forwards as the services they reach, the commonest first; nginx
  // where none of their ports names one.
  const products = useMemo(
    () =>
      productsByFrequency(
        listed.map((stream) => portProduct(stream.listen)).filter(hasProductLogo),
      ),
    [listed],
  )
  const open = (data?.streams ?? []).filter((s) => s.open && !s.error).length
  const paused = data?.paused?.length ?? 0
  const hour = summaries
    ? Object.values(summaries).reduce((sum, summary) => sum + summary.sessions, 0)
    : undefined

  const identity = (
    <IdentityHeader
      className="animate-rise"
      // While the list is read the line keeps a place for its command, as the
      // loaded line has one, so on a phone it is as tall as the line it becomes.
      loading={!data && !error && !noNginx}
      logo={products.length > 0 ? <HeadMarks ids={products.slice(0, 4)} /> : undefined}
      mark="nginx"
      fallback={Connection}
      title="Port forwarding"
      // Laid out as a project's header, as the overview's line is: what needs
      // the reader beside the name, one command at the end, the rest in `⋯`.
      // The state keeps one box whatever it is, so the pressable verdict
      // does not stand taller than the "Reading" it replaces.
      state={
        <span className="flex h-6 items-center">
          {verdict ? (
            <Verdict
              verdict={verdict}
              pressed={verdict.chip !== undefined && chip === verdict.chip}
              onPress={() => verdict.chip && setChip(chip === verdict.chip ? "all" : verdict.chip)}
            />
          ) : noNginx ? (
            <Status tone="stopped" label={ingress ? "Needs nginx" : "Not installed"} />
          ) : !data ? (
            error ? (
              <Status tone="danger" label="Not read" />
            ) : (
              <Status tone="unknown" label="Reading" />
            )
          ) : (
            <Status tone="stopped" label="No forwards" />
          )}
        </span>
      }
      // An empty list carries the command in its own empty state.
      command={!data && !error && !noNginx ? true : listed.length > 0 ? newStream : undefined}
      menu={
        directoryVerbs.length > 0 ? (
          <VerbMenu verbs={directoryVerbs} label="More stream directory actions" />
        ) : undefined
      }
      // The facts that want action (a missing module, a forward open to
      // anyone) come first, so a phone's one line of facts never clips them.
      facts={
        noNginx ? (
          ingress ? (
            <Fact product="caddy">the Caddy ingress serves this server</Fact>
          ) : (
            <Fact>nginx is not installed on this host</Fact>
          )
        ) : !data ? (
          <Fact>{error ? "couldn't read the streams" : "Reading the streams…"}</Fact>
        ) : (
          <>
            {open > 0 && <Fact className="numeric text-warning">{open} open to anyone</Fact>}
            <Fact product="nginx">
              <span className={cn(moduleMissing(data.module) && "font-medium text-warning")}>
                stream module {moduleLabel(data.module)}
              </span>
            </Fact>
            {/* None is the state beside the name; a count of nothing under it said it twice. */}
            {data.streams.length > 0 && (
              <Fact className="numeric">{plural(data.streams.length, "forward")}</Fact>
            )}
            {paused > 0 && <Fact className="numeric">{paused} paused</Fact>}
            {hour !== undefined && hour > 0 && (
              <Fact className="numeric">{plural(hour, "session")} in the hour</Fact>
            )}
          </>
        )
      }
    />
  )

  const header = <PageContext title="Streams" />

  if (noNginx) {
    return (
      <Page rise>
        {header}
        {identity}
        {/* The section's own install screen: the module and the forwards
            come once nginx does, and the overview draws the same one. */}
        {ingress ? (
          <MissingThing
            thing="nginx"
            title="Streams need nginx"
            step={
              <Button asChild size="sm" variant="outline">
                <Link href="/proxy/sites">Sites</Link>
              </Button>
            }
          >
            Streams forward TCP and UDP through nginx&apos;s stream module; this server&apos;s sites
            are served by the Caddy ingress.
          </MissingThing>
        ) : (
          proxy.status && (
            <EngineSetup
              status={proxy.status}
              admin={admin}
              onInstalled={() => {
                proxy.refresh()
                refresh()
              }}
            />
          )
        )}
      </Page>
    )
  }

  if (!data) {
    return (
      <Page>
        {header}
        {identity}
        {error ? (
          <ErrorState error={error} onRetry={refresh} />
        ) : (
          // The list's own silhouette, so nothing moves when it lands.
          <LoadingRows rows={4} />
        )}
      </Page>
    )
  }

  return (
    <Page rise>
      {header}
      {identity}

      {error && (
        // The poll failed after an earlier one did: what is below is that
        // earlier reading, and a directory that became unreadable must not
        // pass for one that is fine.
        <Notice
          live="alert"
          tone="warning"
          icon={Warning}
          title="The list below is from the last read"
        >
          <div className="space-y-2">
            <p className="break-words">{errorMessage(error)}</p>
            <Button size="sm" variant="outline" onClick={refresh}>
              Try again
            </Button>
          </div>
        </Notice>
      )}

      <StreamSetup status={data} admin={admin} onChanged={refresh} />
      {blockers.length > 0 && (
        <Notice
          tone="danger"
          icon={Warning}
          title="nginx cannot reload while these ports are in use"
        >
          <ul className="divide-y divide-hairline">
            {blockers.map((stream) => (
              <li
                key={stream.name}
                className="flex min-w-0 flex-wrap items-center gap-x-2 py-1 text-hint wrap-anywhere"
              >
                <Link
                  href={streamHref(stream.name)}
                  className="inline-flex min-h-8 items-center rounded-sm font-medium underline focus-ring pointer-coarse:min-h-11"
                >
                  {stream.name}
                </Link>
                <span>
                  {protocolLabel(stream.protocol)} {stream.listen}
                  {stream.listenEnd ? `–${stream.listenEnd}` : ""}
                </span>
                {stream.stateReason && <span>{stream.stateReason}</span>}
              </li>
            ))}
          </ul>
        </Notice>
      )}

      <Panel aria-label="Forwards">
        <PanelHeader
          title="Forwards"
          count={
            listed.length > 0 &&
            (shown.length === listed.length
              ? plural(listed.length, "stream")
              : `${shown.length} of ${plural(listed.length, "stream")}`)
          }
        />
        {(listed.length > 1 || chip !== "all" || query !== "") && (
          // A chip no stream is under is hidden, except the one chosen: it
          // stays to say why the list is empty, and All is beside it.
          <PanelToolbar>
            <ListToolbar
              search={
                <SearchInput
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Name, port, upstream or source"
                  aria-label="Search streams"
                  aria-keyshortcuts="/"
                />
              }
              chips={
                <ChipStrip aria-label="Filter streams">
                  {STREAM_FILTERS.filter(
                    ({ key }) => key === "all" || chips[key] > 0 || chip === key,
                  ).map(({ key, label }) => (
                    <FilterChip key={key} selected={chip === key} onClick={() => setChip(key)}>
                      {label} <ChipCount>{chips[key]}</ChipCount>
                    </FilterChip>
                  ))}
                </ChipStrip>
              }
            />
          </PanelToolbar>
        )}
        <PanelBody flush>
          {listed.length === 0 ? (
            <EmptyState
              mark={<ProductLogos ids={["postgresql", "redis", "minecraft-java"]} size="md" />}
              title="Nothing forwarded"
              description="Point a port on this host at a service somewhere else — a database replica, a bastion, a game server. Anything TCP or UDP."
              action={newStream}
            />
          ) : shown.length === 0 ? (
            <EmptyNote className="py-6">
              {query.trim()
                ? `No stream matches “${query.trim()}”`
                : "No stream is under this chip"}
              {query.trim() && chip !== "all" ? " under this chip." : "."}
            </EmptyNote>
          ) : (
            <ChoiceList ref={forwards} aria-label="Streams">
              {shown.map((stream, index) => (
                <StreamRow
                  key={stream.name}
                  stream={stream}
                  index={index}
                  hour={hourWords(summaries?.[stream.name])}
                  tests={verbs.tests[stream.name]}
                  verbs={verbs.rowVerbs(stream, width < 42)}
                />
              ))}
            </ChoiceList>
          )}
        </PanelBody>
      </Panel>

      {verbs.testReport}
      <StreamForm
        key={`new:${form.session}`}
        open={form.open}
        draft={draft}
        status={data}
        onOpenChange={(open) => {
          setForm((f) => ({ ...f, open }))
          if (!open) {
            forgetSessionState("proxy.stream.form.new.")
            setDraft(null)
          }
        }}
        onSaved={() => refresh()}
      />
      <ConfigEditor
        open={raw !== null}
        onOpenChange={(o) => !o && setRaw(null)}
        path={raw?.path ?? ""}
        kind="nginx"
        title={raw ? `${raw.name}.conf` : ""}
        onSaved={refresh}
      />
      {dialog}
    </Page>
  )
}

/**
 * Each row shows the service behind the port, the stream name above
 * its route,
 * then in aligned columns the protocol, who may connect, its last hour (or a
 * test's outcome, which takes that place until the next one), and its state.
 * The row is a way to the stream's own page; everything else it can do is in
 * its menu. Why a stream is not live is the state's tooltip here and a
 * sentence on its page.
 */
function StreamRow({
  stream,
  index,
  hour,
  tests,
  verbs,
}: {
  stream: StreamEntry
  index: number
  hour?: string
  tests?: ReturnType<typeof useStreamVerbs>["tests"][string]
  verbs: Verb[]
}) {
  const who = restrictionWords(stream)
  const scope = stream.open
    ? stream.rules?.some((rule) => rule.action === "deny")
      ? "Open with exceptions"
      : "Open to anyone"
    : who.mono
      ? "Restricted"
      : who.label
  const scopeTone =
    who.tone === "danger"
      ? "font-medium text-destructive"
      : who.tone === "warning"
        ? "text-warning"
        : "text-muted-foreground"
  const state = stateStatus(stream)
  return (
    <ChoiceRow
      href={streamHref(stream.name)}
      verb={`Open ${stream.name}`}
      index={index}
      busy={tests === "running"}
      wrapTitle
      className={cn(
        // Between the stacked layout and a full row, a long state like
        // “not listening” still needs to leave room for the access warning.
        "@3xs/choice:@max-xs/choice:gap-x-1.5 @3xs/choice:@max-xs/choice:px-2",
      )}
      off={stream.paused}
      leading={<ProductLogo id={portProduct(stream.listen)} size="sm" fallback={Connection} />}
      title={stream.name}
      description={
        stream.error ? (
          <span title={stream.path}>{stream.error}</span>
        ) : (
          <>
            <span
              className={cn(
                "inline-block max-w-full whitespace-normal @3xl/choice:hidden",
                scopeTone,
              )}
            >
              {scope}
            </span>
            <span aria-hidden className="@3xl/choice:hidden">
              {" "}
              ·{" "}
            </span>
            <span className="font-id">{routeLine(stream)}</span>
          </>
        )
      }
      trailing={
        <>
          <span className="w-16 text-hint text-muted-foreground @max-3xl/choice:hidden">
            {stream.error ? "" : protocolLabel(stream.protocol)}
          </span>
          <span
            title={who.label}
            className={cn(
              "w-40 truncate text-hint @max-3xl/choice:hidden",
              who.mono && "font-id",
              scopeTone,
            )}
          >
            {who.label}
          </span>
          <span className="flex w-28 justify-end text-hint @max-2xl/choice:hidden">
            {Array.isArray(tests) ? (
              <TestResults name={stream.name} results={tests} />
            ) : (
              <span className="numeric text-muted-foreground">{hour ?? ""}</span>
            )}
          </span>
          <span
            className="flex max-w-full justify-end @max-md/choice:max-w-24 @max-md/choice:*:whitespace-normal @2xl/choice:w-28"
            title={stream.stateReason ?? stream.error}
          >
            <Status {...state} />
          </span>
        </>
      }
      actions={
        verbs.length > 0 ? (
          <VerbMenu verbs={verbs} label={`More actions for ${stream.name}`} />
        ) : (
          <span aria-hidden className="size-8" />
        )
      }
    />
  )
}

/**
 * The line's verdict. A count of streams is a question about which, so a
 * press narrows the list to exactly them; an all-clear has nothing to press.
 */
function Verdict({
  verdict,
  pressed,
  onPress,
}: {
  verdict: NonNullable<ReturnType<typeof streamsVerdict>>
  pressed: boolean
  onPress: () => void
}) {
  const status = <Status tone={verdict.tone} label={verdict.label} />
  if (!verdict.chip) return status
  return (
    <VerdictButton pressed={pressed} onPress={onPress}>
      {status}
    </VerdictButton>
  )
}
