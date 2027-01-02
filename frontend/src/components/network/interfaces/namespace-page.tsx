"use client"

import { StaleNotice } from "@/components/stale"
import { useState } from "react"
import Link from "@/components/link"
import { useParams, useRouter } from "next/navigation"
import { Box, Layers, Trash } from "@/components/icons"
import { useBelow } from "@/lib/breakpoints"
import { del, errorMessage, get } from "@/lib/api"
import { plural } from "@/lib/format"
import { notify } from "@/lib/toast"
import { decodeSegment } from "@/lib/route-params"
import type {
  NetworkLink,
  NetworkNamespace,
  NetworkNamespaceDetail,
  NetworkPath,
} from "@/lib/types"
import { useAuth } from "@/hooks/use-auth"
import { usePoll } from "@/hooks/use-poll"
import { DetailPage, useDetailTab } from "@/components/detail-page"
import { Fact } from "@/components/fact-line"
import { IdentityHeader, IdentityVerbs } from "@/components/identity-header"
import { Panel, PanelBody } from "@/components/panel"
import { GroupSection } from "@/components/network/group-section"
import { Detail, DetailList } from "@/components/detail-list"
import { LoadingRows } from "@/components/loading"
import { PageViewsWaiting } from "@/components/page-views"
import { imageProduct } from "@/components/product-logo"
import { EmptyNote, EmptyState, ErrorState, Notice } from "@/components/state"
import { Status } from "@/components/status-dot"
import { Tag } from "@/components/tag"
import { ViewTabList } from "@/components/tabs"
import { Field, FieldRow } from "@/components/form"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Tabs, TabsContent } from "@/components/ui/tabs"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { useConfirm } from "@/components/confirm-dialog"
import type { Verb } from "@/components/verbs"
import { Cidr } from "@/components/address"

import { ReadingWords } from "./device-detail"
import { NAMESPACE_TABS, deviceHref, type NamespaceTab } from "./device-facts"
import { useDevices } from "./use-devices"

const BACK = { href: "/network/interfaces", label: "Interfaces" }

const LABEL: Record<NamespaceTab, string> = { overview: "Overview", routes: "Routes" }

type Kind = NetworkNamespace["kind"]

/**
 * One network namespace, read as the separate network it is, as a place of
 * its own.
 *
 * It was a sheet over the Interfaces page until 0.9.22: its devices, routes,
 * resolver and listeners in a drawer's width, over a list nobody could read
 * behind it, and with no address to send anybody. It is a destination with a
 * way back now, on the shape a device has (`device-page`): the line it opens
 * on, its views in the address (`?tab=`).
 *
 * - **Overview**: the devices on this host that lead into it, its own
 *   devices, the resolver its processes are told to use, and what listens
 *   inside it.
 * - **Routes**: its routes in both families, and the question the Routing
 *   page asks of the host, asked of its kernel instead.
 *
 * Nothing here changes it but Delete, for a namespace the dashboard made.
 */
export function NamespacePage() {
  const params = useParams<{ kind: string; name: string }>()
  const router = useRouter()
  const kind: Kind | undefined =
    params.kind === "named" || params.kind === "container" ? params.kind : undefined
  const name = decodeSegment(params.name)
  const [tab, setTab] = useDetailTab(NAMESPACE_TABS)

  const list = usePoll<NetworkNamespace[]>(
    (signal) => get("/network/namespaces", undefined, signal),
    30_000,
  )
  const { links, devices } = useDevices()
  const listed = list.data?.find((ns) => ns.kind === kind && ns.name === name)

  return (
    <DetailPage
      name="Namespace"
      stateKey="network.namespace.page"
      refresh={() => {
        list.refresh()
        links.refresh()
      }}
      back={BACK}
      title={name || "Namespace"}
      identity={
        kind && (
          <NamespaceIdentity
            kind={kind}
            name={name}
            listed={listed}
            reading={list.loading && !list.data}
            listFailed={Boolean(list.error)}
            onDeleted={() => {
              list.refresh()
              router.push(BACK.href)
            }}
          />
        )
      }
    >
      {kind &&
        list.error &&
        (list.data ? (
          <StaleNotice
            reading="namespace list"
            error={list.error}
            refresh={list.refresh}
            lastSuccess={list.lastSuccess}
          />
        ) : (
          <ErrorState what="the namespace list" error={list.error} onRetry={list.refresh} />
        ))}
      {!kind || (list.data && !list.error && !listed) ? (
        <Missing name={name} />
      ) : (
        <NamespaceViews
          // A namespace's readings and its route question are its own.
          key={`${kind}:${name}`}
          kind={kind}
          name={name}
          listed={listed}
          links={devices ?? []}
          tab={tab}
          setTab={setTab}
        />
      )}
    </DetailPage>
  )
}

function Missing({ name }: { name: string }) {
  return (
    <EmptyState
      icon={Layers}
      title={`No namespace named ${name || "that"}`}
      description="A container's goes when it stops, and a named one when it is deleted. Pick another from the list."
      action={
        <Link
          href={BACK.href}
          className="rounded-sm text-body font-medium underline-offset-2 focus-ring hover:underline"
        >
          Back to the interfaces
        </Link>
      }
    />
  )
}

/**
 * The line a namespace opens on: what runs in it, its name, how many devices
 * it holds, and whether the dashboard made it. Delete is behind `⋯`, for a
 * named namespace made here, to an administrator who may use a destructive
 * route; a container's belongs to Docker and is never changed here.
 */
function NamespaceIdentity({
  kind,
  name,
  listed,
  reading,
  listFailed,
  onDeleted,
}: {
  kind: Kind
  name: string
  listed: NetworkNamespace | undefined
  /** The list has not answered yet. */
  reading: boolean
  listFailed: boolean
  onDeleted: () => void
}) {
  const { can } = useAuth()
  const { confirm, dialog } = useConfirm()
  const verbs: Verb[] = []
  if (listed?.managed && kind === "named" && can("system.admin") && can("destructive"))
    verbs.push({
      key: "delete",
      label: "Delete",
      icon: Trash,
      danger: true,
      run: () =>
        confirm({
          title: `Delete namespace ${name}`,
          confirmLabel: "Delete",
          description: (
            <p>
              The namespace and the devices the dashboard made into it go now, and are not made
              again at boot. Anything running inside it loses its network.
            </p>
          ),
          action: async () => {
            await del(`/network/namespaces/${encodeURIComponent(name)}`)
            notify.success(`${name} deleted`)
            onDeleted()
          },
        }),
    })
  return (
    <>
      <IdentityHeader
        label={`About ${name}`}
        slot="namespace-identity"
        mark={listed?.image ? imageProduct(listed.image) : undefined}
        fallback={kind === "named" ? Layers : Box}
        className="animate-rise"
        loading={reading}
        title={<span className="truncate font-id">{name}</span>}
        state={
          reading ? (
            true
          ) : !listed ? (
            <Status tone="unknown" label={listFailed ? "List unavailable" : "Not listed"} />
          ) : listed.readError ? (
            <Status tone="warning" label="Devices unknown" />
          ) : (
            <Status tone="running" label={plural(listed.devices.length, "device")} />
          )
        }
        facts={
          <>
            <Fact>{kind === "container" ? "a container's namespace" : "a named namespace"}</Fact>
            {listed?.managed && <Fact>made here</Fact>}
            {listed?.pid ? <Fact className="numeric">pid {listed.pid}</Fact> : null}
          </>
        }
        {...IdentityVerbs({ verbs, name })}
      />
      {dialog}
    </>
  )
}

function NamespaceViews({
  kind,
  name,
  listed,
  links,
  tab,
  setTab,
}: {
  kind: Kind
  name: string
  listed: NetworkNamespace | undefined
  links: NetworkLink[]
  tab: NamespaceTab
  setTab: (next: string) => void
}) {
  const detail = usePoll<NetworkNamespaceDetail>(
    (signal) => get(`/network/namespaces/${encodeURIComponent(name)}`, { kind }, signal),
    30_000,
    [kind, name],
  )
  const d = detail.data
  const hostEnds = links.filter((l) =>
    kind === "named" ? l.peerNamespace === name : l.container === name,
  )
  return (
    <div className="flex min-w-0 flex-col gap-4">
      {listed?.readError && (
        <Notice tone="warning" title="Its devices could not be read">
          {listed.readError}
        </Notice>
      )}
      {d && (
        <StaleNotice
          error={detail.error}
          refresh={detail.refresh}
          lastSuccess={detail.lastSuccess}
          reading="namespace"
        />
      )}
      {!d ? (
        detail.error ? (
          <ErrorState error={detail.error} onRetry={detail.refresh} retryable />
        ) : (
          <PageViewsWaiting>
            <LoadingRows />
          </PageViewsWaiting>
        )
      ) : (
        <Tabs pageViews value={tab} onValueChange={setTab}>
          <ViewTabList
            label={`Views of ${name}`}
            views={NAMESPACE_TABS.map((key) => ({
              key,
              label: LABEL[key],
              count: key === "routes" ? d.routes.length : undefined,
            }))}
            value={tab}
          />
          <TabsContent value="overview">
            {tab === "overview" && <NamespaceOverview detail={d} hostEnds={hostEnds} />}
          </TabsContent>
          <TabsContent value="routes">
            {tab === "routes" && <NamespaceRoutes detail={d} kind={kind} name={name} />}
          </TabsContent>
        </Tabs>
      )}
    </div>
  )
}

function NamespaceOverview({
  detail: d,
  hostEnds,
}: {
  detail: NetworkNamespaceDetail
  hostEnds: NetworkLink[]
}) {
  return (
    <div className="flex min-w-0 flex-col gap-8">
      {hostEnds.length > 0 && (
        <GroupSection title="From this host">
          <ul className="flex flex-wrap gap-2" aria-label="Devices on this host that lead in">
            {hostEnds.map((l) => (
              <li key={l.name}>
                <Button size="sm" variant="outline" asChild>
                  <Link href={deviceHref(l.name)}>Open {l.name}</Link>
                </Button>
              </li>
            ))}
          </ul>
        </GroupSection>
      )}

      <GroupSection title="Devices">
        {d.devicesRead.state !== "ok" ? (
          <ReadingWords reading={d.devicesRead} />
        ) : d.devices.length === 0 ? (
          <p className="text-body text-muted-foreground">Loopback only.</p>
        ) : (
          <ul className="flex flex-col gap-1.5" aria-label="Devices inside it">
            {d.devices.map((dev) => (
              <li
                key={dev.name}
                className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-body"
              >
                <span className="font-id">{dev.name}</span>
                <span className="flex min-w-0 flex-wrap gap-x-2">
                  {dev.addresses.length ? (
                    dev.addresses.map((a) => <Cidr key={a} cidr={a} />)
                  ) : (
                    <span className="text-muted-foreground">no address</span>
                  )}
                </span>
                <span className="ml-auto text-hint text-muted-foreground">
                  {dev.state} · MTU {dev.mtu}
                </span>
              </li>
            ))}
          </ul>
        )}
      </GroupSection>

      <GroupSection title="Resolver">
        {d.dnsRead.state !== "ok" || !d.dns ? (
          <ReadingWords reading={d.dnsRead} />
        ) : (
          <DetailList stackOnNarrow>
            <Detail label="Name servers">
              <span className="font-id">
                {d.dns.nameservers.join(", ") || "none — lookups fail"}
              </span>
            </Detail>
            {d.dns.search.length > 0 && <Detail label="Search">{d.dns.search.join(", ")}</Detail>}
            {d.dns.options.length > 0 && (
              <Detail label="Options">
                <span className="font-id">{d.dns.options.join(" ")}</span>
              </Detail>
            )}
          </DetailList>
        )}
      </GroupSection>

      <GroupSection title="Listening">
        {d.listenersRead.state !== "ok" ? (
          <ReadingWords reading={d.listenersRead} />
        ) : d.listeners.length === 0 ? (
          <p className="text-body text-muted-foreground">Nothing listens inside it.</p>
        ) : (
          <ul className="flex flex-wrap gap-1.5" aria-label="Listening sockets">
            {d.listeners.map((l) => (
              <li key={`${l.protocol}-${l.address}-${l.port}`}>
                <Tag mono>
                  {l.protocol} {l.address.includes(":") ? `[${l.address}]` : l.address}:{l.port}
                </Tag>
              </li>
            ))}
          </ul>
        )}
      </GroupSection>
    </div>
  )
}

function NamespaceRoutes({
  detail: d,
  kind,
  name,
}: {
  detail: NetworkNamespaceDetail
  kind: Kind
  name: string
}) {
  const phone = useBelow("sm")
  return (
    <div className="flex min-w-0 flex-col gap-4">
      {d.routesRead.state !== "ok" && (
        <p>
          <ReadingWords reading={d.routesRead} />
        </p>
      )}
      {d.routes.length === 0 ? (
        d.routesRead.state === "ok" && <EmptyNote>No route of its own.</EmptyNote>
      ) : (
        <Panel framed>
          <PanelBody flush>
            <Table aria-label="Namespace routes">
              <TableHeader>
                <TableRow>
                  <TableHead>Destination</TableHead>
                  <TableHead>Via</TableHead>
                  <TableHead>Device</TableHead>
                  {!phone && <TableHead>Table</TableHead>}
                </TableRow>
              </TableHeader>
              <TableBody>
                {d.routes.map((r, i) => (
                  <TableRow key={`${r.family}-${r.destination}-${r.table ?? ""}-${i}`}>
                    <TableCell className="font-id">
                      {r.type && r.type !== "unicast" ? `${r.type} ` : ""}
                      {r.destination}
                      {phone && (
                        <span className="block text-hint text-muted-foreground">
                          table {r.table ?? "main"}
                        </span>
                      )}
                    </TableCell>
                    <TableCell className="font-id">{r.gateway ?? "—"}</TableCell>
                    <TableCell className="font-id">{r.device ?? "—"}</TableCell>
                    {!phone && <TableCell>{r.table ?? "main"}</TableCell>}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </PanelBody>
        </Panel>
      )}
      <RouteQuestion kind={kind} name={name} />
    </div>
  )
}

/**
 * How this namespace's kernel would route to an address — asked, not sent:
 * the same lookup the Routing page makes of the host, inside the namespace.
 */
function RouteQuestion({ kind, name }: { kind: Kind; name: string }) {
  const [address, setAddress] = useState("")
  const [answer, setAnswer] = useState<{ path?: NetworkPath; error?: string }>()
  const [busy, setBusy] = useState(false)
  return (
    <form
      className="flex max-w-xl flex-col gap-3 pt-2"
      onSubmit={async (event) => {
        event.preventDefault()
        if (!address.trim() || busy) return
        setBusy(true)
        try {
          const path = await get<NetworkPath>(
            `/network/namespaces/${encodeURIComponent(name)}/lookup`,
            { kind, target: address.trim() },
          )
          setAnswer({ path })
        } catch (err) {
          setAnswer({ error: errorMessage(err) })
        } finally {
          setBusy(false)
        }
      }}
    >
      <FieldRow>
        <Field
          label="Route to"
          htmlFor={`${name}-lookup`}
          info="A literal address; the kernel is asked, nothing is sent."
        >
          <Input
            id={`${name}-lookup`}
            value={address}
            placeholder="1.1.1.1 or 2606:4700:4700::1111"
            onChange={(event) => setAddress(event.target.value)}
            className="font-id"
          />
        </Field>
      </FieldRow>
      <Button
        type="submit"
        size="sm"
        variant="outline"
        className="self-start"
        disabled={!address.trim() || busy}
        pending={busy}
      >
        Ask
      </Button>
      {answer?.error && (
        <p role="alert" className="text-body text-destructive">
          {answer.error}
        </p>
      )}
      {answer?.path && (
        <p className="text-body" aria-label="Route answer">
          {answer.path.local ? (
            "Delivered inside the namespace."
          ) : (
            <>
              Leaves through <span className="font-id">{answer.path.device}</span>
              {answer.path.gateway && (
                <>
                  {" "}
                  via <span className="font-id">{answer.path.gateway}</span>
                </>
              )}
              {answer.path.source && (
                <>
                  , from <span className="font-id">{answer.path.source}</span>
                </>
              )}
              .
            </>
          )}
        </p>
      )}
    </form>
  )
}
