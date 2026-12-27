"use client"

import { PageViewsWaiting } from "@/components/page-views"
import { useMemo } from "react"
import Link from "next/link"
import { useParams } from "next/navigation"
import { ArrowUpRight, Router } from "@/components/icons"
import { get } from "@/lib/api"
import { timestamp } from "@/lib/format"
import type { PortsFirewall, SeenListener } from "@/lib/types"
import { useAuth } from "@/hooks/use-auth"
import { usePoll } from "@/hooks/use-poll"
import { useConfirm } from "@/components/confirm-dialog"
import { DetailPage, useDetailTab } from "@/components/detail-page"
import { Fact } from "@/components/fact-line"
import { IdentityHeader, IdentityVerbs } from "@/components/identity-header"
import { EmptyState, ErrorState } from "@/components/state"
import { LoadingRows } from "@/components/loading"
import { ViewTabList } from "@/components/tabs"
import { Tag } from "@/components/tag"
import { VerbMenu, type Verb } from "@/components/verbs"
import { Button } from "@/components/ui/button"
import { Tabs, TabsContent } from "@/components/ui/tabs"
import { TextShimmer } from "@/components/ui/text-shimmer"
import { processHref } from "@/components/procs/process-facts"
import {
  findPort,
  foldDualStack,
  ownerLabel,
  ownerLinks,
  ownerTitle,
  parsePortKey,
  socketClients,
  socketPids,
  type Socket,
} from "@/components/proxy/ports"
import { firstSeen, isNew } from "@/components/proxy/ports-history"
import { NewMark, PortChanges } from "@/components/proxy/port-changes"
import { addressLine, ProcessMark, ReachWord } from "@/components/proxy/port-marks"
import { ProxyWords, proxyWords } from "@/components/proxy/ports-proxy"
import { PortClients, PortOwner, PortReach } from "@/components/proxy/port-views"
import { socketMenuLabel, useSocketVerbs } from "@/components/proxy/port-verbs"
import { useProxy } from "@/components/proxy/proxy-context"
import type { Reading } from "@/components/proxy/freshness"
import { decodeSegment } from "@/lib/route-params"

const TABS = ["reach", "owner", "clients", "history"] as const
type Tab = (typeof TABS)[number]

const BACK = { href: "/proxy/ports", label: "Ports" }

/**
 * One listening port, as a place of its own (`/proxy/ports/tcp-443`).
 *
 * It was a side sheet over the list until 0.8.7: the owner, the reach, the
 * firewall, the clients, the proof from outside and the identify form in a
 * sheet's width, over a list nobody could read behind it, and no history at
 * all. So a port is a destination on the detail frame every item page shares
 * (`DetailPage`): the way back, the identity line — the
 * owner as its product, the port and who holds it, where it answers as the
 * state, the socket's verbs at its end (`IdentityVerbs`) — and its views as
 * the view list under it: Reach (where it answers and why; the path to it
 * was a wiring picture until 0.9.22, #721), Owner, Clients, History.
 *
 * A port that stops listening keeps its page: it says so, and its history
 * says when.
 */
export function PortPage() {
  const params = useParams<{ port: string }>()
  const key = useMemo(() => parsePortKey(decodeSegment(params.port)), [params.port])
  const [tab, setTab] = useDetailTab(TABS, { remember: "proxy.port.tab" })

  // The section's own read of the list, which the list page draws from too.
  const shared = useProxy().reads.ports
  const reading = shared.data as Reading<SeenListener[]> | undefined
  const all = useMemo(() => foldDualStack(reading?.value ?? []), [reading])
  const socket = key ? findPort(all, key) : undefined
  const error = reading ? undefined : shared.error
  const loading = !reading && !error

  return (
    <PortMain
      key={key ? `${key.protocol}-${key.port}-${key.address ?? ""}` : "none"}
      portKey={key}
      socket={socket}
      loading={loading}
      error={error}
      listedAt={reading?.at ?? 0}
      onRetry={shared.refresh}
      tab={tab}
      setTab={setTab}
    />
  )
}

/**
 * The socket's verbs on its identity line, by the one rule (`IdentityVerbs`):
 * the first inline verb (the owner's page, or the process) as the command and
 * the rest behind `⋯`, named for the endpoint as a row's menu is. A socket
 * with no inline verb (a reader's) keeps only the menu.
 */
function lineVerbs(socket: Socket, verbs: Verb[]) {
  const name = socketMenuLabel(socket).replace(/^Actions for /, "")
  if (!verbs.some((verb) => verb.inline))
    return {
      command: undefined,
      menu: verbs.length > 0 && <VerbMenu verbs={verbs} label={`More actions for ${name}`} />,
    }
  return IdentityVerbs({ verbs, name })
}

function PortMain({
  portKey,
  socket,
  loading,
  error,
  listedAt,
  onRetry,
  tab,
  setTab,
}: {
  portKey: ReturnType<typeof parsePortKey>
  socket: Socket | undefined
  loading: boolean
  error: Error | undefined
  listedAt: number
  onRetry: () => void
  tab: Tab
  setTab: (tab: string) => void
}) {
  const { can } = useAuth()
  const admin = can("system.admin")
  const { confirm, dialog } = useConfirm()
  const proxy = useProxy()
  const firewall = usePoll(
    (signal) => get<PortsFirewall>("/ports/firewall", undefined, signal),
    15_000,
    [],
    { enabled: admin },
  )
  const verbsFor = useSocketVerbs({
    firewall: firewall.data,
    confirm,
    onDone: proxy.reads.ports.refresh,
  })
  const name = portKey ? `${portKey.port}/${portKey.protocol}` : "Port"

  const frame = (title: string, identity: React.ReactNode, body: React.ReactNode) => (
    <DetailPage
      name="Port"
      stateKey="proxy.port.page"
      refresh={onRetry}
      back={BACK}
      title={title}
      identity={identity}
    >
      {body}
      {dialog}
    </DetailPage>
  )

  if (!portKey) {
    return frame(
      "Port",
      undefined,
      <EmptyState
        icon={Router}
        title="That is not a port"
        description="A port's page is named by its protocol and number, such as tcp-443."
        action={
          <Button size="sm" variant="outline" asChild>
            <Link href="/proxy/ports">All ports</Link>
          </Button>
        }
      />,
    )
  }

  if (!socket) {
    // While the list is read the line keeps a place for its state and its
    // verbs, as the loaded line has them, so it is as tall as that line.
    return frame(
      name,
      <IdentityHeader
        loading={loading}
        className="border-b-0 pb-0"
        fallback={Router}
        title={<PortTitle port={portKey.port} protocol={portKey.protocol} />}
        state={
          loading ? (
            true
          ) : error ? (
            <span className="text-xs text-destructive">not read</span>
          ) : (
            <span className="text-xs font-medium">not listening</span>
          )
        }
        command={loading ? true : undefined}
        menu={loading ? false : undefined}
        facts={
          loading ? (
            <TextShimmer>Reading the sockets…</TextShimmer>
          ) : error ? (
            <Fact>couldn&apos;t read the sockets</Fact>
          ) : (
            <Fact mono={Boolean(portKey.address)}>{portKey.address ?? "any address"}</Fact>
          )
        }
      />,
      loading ? (
        <PageViewsWaiting>
          <LoadingRows />
        </PageViewsWaiting>
      ) : error ? (
        <ErrorState error={error} onRetry={onRetry} />
      ) : (
        <>
          <EmptyState
            icon={Router}
            title="Nothing listens there now"
            description={`No socket in the last listing is ${portKey.protocol.toUpperCase()} port ${portKey.port}${portKey.address ? ` on ${portKey.address}` : ""}. Its changes are below.`}
            action={
              <Button size="sm" variant="outline" asChild>
                <Link href="/proxy/ports">All ports</Link>
              </Button>
            }
          />
          <PortChanges port={portKey} />
        </>
      ),
    )
  }

  const clients = socketClients(socket)
  const views: { key: Tab; label: string; count?: number }[] = [
    { key: "reach", label: "Reach" },
    { key: "owner", label: "Owner" },
    { key: "clients", label: "Clients", count: clients?.count },
    { key: "history", label: "History" },
  ]

  return frame(
    `${name} ${ownerTitle(socket)}`,
    <PortIdentity socket={socket} listedAt={listedAt} {...lineVerbs(socket, verbsFor(socket))} />,
    <Tabs pageViews value={tab} onValueChange={setTab}>
      <ViewTabList label={`Views of port ${socket.port}`} value={tab} views={views} />

      <TabsContent value="reach" className="space-y-8">
        {tab === "reach" && <PortReach socket={socket} admin={admin} />}
      </TabsContent>
      <TabsContent value="owner">{tab === "owner" && <PortOwner socket={socket} />}</TabsContent>
      <TabsContent value="clients">
        {tab === "clients" && <PortClients socket={socket} />}
      </TabsContent>
      <TabsContent value="history">
        {tab === "history" && <PortChanges port={socket} />}
      </TabsContent>
    </Tabs>,
  )
}

function PortTitle({ port, protocol }: { port: number; protocol: string }) {
  return (
    <span className="inline-flex min-w-0 items-baseline gap-2 @max-3xs/identity:flex-wrap @max-3xs/identity:gap-x-1 @max-3xs/identity:gap-y-0 @max-3xs/identity:whitespace-nowrap">
      <span className="numeric font-mono">{port}</span>
      <span className="text-body font-normal text-muted-foreground uppercase">{protocol}</span>
    </span>
  )
}

/**
 * The line the page opens on: the owner as its product, the port and who
 * holds it with where it answers beside it, coloured as the list colours it,
 * the socket's verbs at the end, then the facts a port is opened to check —
 * where it is bound, the account and process, how the owner runs (a link to
 * its page), what the proxy does with it and when it was first seen.
 */
function PortIdentity({
  socket,
  listedAt,
  command,
  menu,
}: {
  socket: Socket
  listedAt: number
  command?: React.ReactNode
  menu?: React.ReactNode
}) {
  const pids = socketPids(socket)
  const label = ownerLabel(socket)
  const link = ownerLinks(socket)[0]
  const proxy = proxyWords(socket)
  const seen = firstSeen(socket)
  return (
    <IdentityHeader
      // Docker and PM2 use an image for the command. Leave room for the
      // endpoint and the menu when the words no longer fit beside them.
      className="border-b-0 pb-0 @max-3xs/identity:[&_button:has(>img)]:w-(--control-h) @max-3xs/identity:[&_button:has(>img)]:gap-0 @max-3xs/identity:[&_button:has(>img)]:px-0 @max-3xs/identity:[&_button:has(>img)]:[font-size:0] @max-3xs/identity:[&_button>img]:size-[18px]"
      logo={<ProcessMark listener={socket} className="size-10 rounded-lg [&_img]:size-6" />}
      title={
        <span className="inline-flex min-w-0 items-baseline gap-2 @max-3xs/identity:max-w-full @max-3xs/identity:flex-wrap @max-3xs/identity:gap-y-0">
          <PortTitle port={socket.port} protocol={socket.protocol} />
          <span className="truncate">{ownerTitle(socket)}</span>
          {socket.self && <Tag>This dashboard</Tag>}
          <NewMark socket={socket} now={listedAt} />
        </span>
      }
      state={<ReachWord socket={socket} className="max-w-full" />}
      command={command}
      menu={menu}
      facts={
        <>
          <Fact mono>{addressLine(socket)}</Fact>
          {socket.source !== "docker-nat" && <Fact mono>{socket.user || "unknown user"}</Fact>}
          {socket.source !== "docker-nat" && pids.length > 0 && (
            <Fact className="numeric">
              {pids.length > 1 ? "PIDs " : "PID "}
              {pids.map((pid, i) => (
                <span key={pid}>
                  {i > 0 && ", "}
                  <Link
                    href={processHref(pid)}
                    className="rounded-sm text-foreground focus-ring hover:underline"
                  >
                    {pid}
                  </Link>
                </span>
              ))}
            </Fact>
          )}
          {label && (
            <Fact>
              {link ? (
                <Link
                  href={link.href}
                  className="inline-flex min-w-0 items-center gap-1 rounded-sm text-foreground focus-ring hover:underline"
                >
                  <span className="truncate">{label}</span>
                  <ArrowUpRight aria-hidden className="size-3 shrink-0" />
                </Link>
              ) : (
                label
              )}
            </Fact>
          )}
          {proxy && (
            <Fact>
              <ProxyWords socket={socket} />
            </Fact>
          )}
          {seen && (
            <Fact title={timestamp(seen)}>
              {isNew(socket, listedAt) ? "first seen today" : `listening since ${timestamp(seen)}`}
            </Fact>
          )}
        </>
      }
    />
  )
}
