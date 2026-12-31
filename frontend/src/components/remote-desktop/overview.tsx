"use client"

import Link from "@/components/link"
import { useMemo, useState } from "react"
import { Modal } from "@/components/modal"
import { useConfirm } from "@/components/confirm-dialog"
import { ChoiceList, ChoiceListSkeleton } from "@/components/choice-row"
import { Plus, RefreshClockwise, TerminalWindow } from "@/components/icons"
import { IdentityHeader } from "@/components/identity-header"
import { Fact, facts } from "@/components/fact-line"
import { Bone } from "@/components/bone"
import { MissingThing } from "@/components/missing-thing"
import { Page, PageContext } from "@/components/page"
import { Panel, PanelBody, PanelHeader } from "@/components/panel"
import {
  ProductGlyph,
  ProductLogo,
  ProductLogos,
  productsByFrequency,
} from "@/components/product-logo"
import { Stale } from "@/components/stale"
import { Status } from "@/components/status-dot"
import { EmptyState, ErrorState } from "@/components/state"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { VerbMenu } from "@/components/verbs"
import { useAuth } from "@/hooks/use-auth"
import { useNow } from "@/hooks/use-now"
import { ApiError, del, put } from "@/lib/api"
import { currentRow, editCurrent } from "@/lib/current-row"
import { plural } from "@/lib/format"
import {
  candidates,
  osLabel,
  osProduct,
  overviewVerdict,
  peerName,
  peerOS,
  REMOTE_DESKTOP_HREF,
  tailnetState,
  type RdComputer,
  type RdComputerView,
  type RdOverview,
  type RdPeer,
} from "@/lib/remote-desktop"
import { notify } from "@/lib/toast"
import { cn } from "@/lib/utils"
import { ComputerRow } from "@/components/remote-desktop/computer-card"
import {
  ComputerFields,
  draftOf,
  inputOf,
  type ComputerDraft,
} from "@/components/remote-desktop/computer-form"
import { agoWord } from "@/components/remote-desktop/computer-reading"
import { EngineNotice, EngineSetup } from "@/components/remote-desktop/engine"
import { ComputerMark } from "@/components/remote-desktop/marks"
import { RemoteDesktopNeedsAdmin } from "@/components/remote-desktop/needs-admin"
import { useRemoteDesktop } from "@/components/remote-desktop/use-remote-desktop"

const NEW_HREF = `${REMOTE_DESKTOP_HREF}/new`

/**
 * Remote Desktop: the operator's own computers, opened from the browser.
 *
 * A reading page (§15) that opens on what the reader came for, which of
 * their computers can be opened now. The identity line says it once: the
 * computers' systems as its mark, the verdict beside the name, the tailnet
 * the sessions travel and when the last one ended, Add a computer as its one
 * command and the rest in the menu after it. Then the computers as cards you
 * open, and beside them, from `2xl`, the tailnet's desktops that are not added
 * yet; on a narrower screen they follow the computers.
 *
 * It opened on a picture of how a session travels (this browser, guacd on
 * this server, each computer wired by whether it answers) until 11 Dec 2026,
 * when the operator asked for the page without it: everything it drew is a
 * card's word, the identity line's facts, or the version beside the name.
 *
 * The line and the cards' place are drawn while the page loads, so nothing
 * moves when the read lands. A server that has never had the engine opens on
 * the one thing to do: the install, with its output under it.
 */
export function RemoteDesktopOverview() {
  const { can } = useAuth()
  const admin = can("system.admin")
  const overview = useRemoteDesktop(10_000, admin)
  const { data, error, refresh } = overview
  const current = currentRow(overview, (answer) => answer.computers)
  // The cards say minutes at the finest, so a minute's clock keeps them true.
  const now = useNow(60_000)
  const { confirm, dialog } = useConfirm()
  const [editing, setEditing] = useState<RdComputer | null>(null)
  const offered = useMemo(() => (data ? candidates(data.tailnet, data.computers) : []), [data])

  // Every route here is the administrator's: an account without it is told
  // so, rather than shown the server's refusal as an error.
  if (!admin || (error instanceof ApiError && error.status === 403 && !data)) {
    return <RemoteDesktopNeedsAdmin />
  }

  const empty = Boolean(data && data.computers.length === 0)
  // Until the engine runs, starting it is the page's command and adding a computer goes grey.
  const stopped = Boolean(data && data.engine.state !== "running")
  const identity = (
    <IdentityHeader
      className="animate-rise"
      logo={data ? <Marks overview={data} /> : <Skeleton className="size-10 rounded-lg" />}
      fallback={TerminalWindow}
      title={
        <span className="min-w-0 truncate">
          Remote Desktop
          {/* A phone has room for the name alone. */}
          {data && data.engine.version && (
            <span className="font-id text-body leading-none font-normal text-muted-foreground max-sm:hidden">
              {" "}
              guacd {data.engine.version}
            </span>
          )}
        </span>
      }
      state={data ? <Verdict overview={data} /> : null}
      // The placeholder is a fact too, so it waits in the line the facts land in.
      facts={
        data ? (
          overviewFacts(data, now)
        ) : (
          <Fact>
            <Bone className="w-72 max-w-full" />
          </Fact>
        )
      }
      // An empty list carries Add a computer in its empty state; while loading
      // the header keeps the command in its loaded position.
      command={
        !empty && (
          <Button size="sm" variant={stopped ? "outline" : "default"} asChild>
            <Link href={NEW_HREF} aria-label="Add a computer">
              <Plus className="size-4" />
              <span className="max-sm:hidden">Add a computer</span>
              <span className="sm:hidden">Add</span>
            </Link>
          </Button>
        )
      }
      menu={
        <VerbMenu
          verbs={[
            {
              key: "check",
              label: "Check every computer again",
              icon: RefreshClockwise,
              run: refresh,
            },
          ]}
        />
      }
    />
  )

  if (!data) {
    return (
      <Page rise>
        <PageContext title="Remote Desktop" />
        {error ? (
          <ErrorState error={error} onRetry={refresh} />
        ) : (
          <>
            {identity}
            <div role="status" aria-label="Loading Remote Desktop">
              <Panel>
                <PanelHeader title="Computers" count={<Bone className="w-20" />} />
                <PanelBody flush>
                  <ChoiceListSkeleton rows={2} lines={2} />
                </PanelBody>
              </Panel>
            </div>
          </>
        )}
      </Page>
    )
  }

  if (data.engine.state === "missing" && data.computers.length === 0) {
    return (
      <Page rise>
        <PageContext title="Remote Desktop" />
        <EngineSetup onReady={refresh} />
      </Page>
    )
  }

  const remove = (computer: RdComputerView) =>
    confirm({
      title: `Remove ${computer.name}`,
      description:
        "The dashboard forgets this computer, its saved sign-in, its Stream pairing and the files its sessions left here. Nothing changes on the computer itself.",
      subject: {
        mark: <ComputerMark os={computer.os} size="sm" />,
        name: computer.name,
        facts: `${osLabel(computer.os)} · ${computer.host}:${computer.port}`,
      },
      confirmLabel: "Remove",
      action: async () => {
        await del(`/remote-desktop/computers/${computer.id}`)
        refresh()
      },
    })

  const tailnet = tailnetState(data.tailnet)
  // The tailnet's column is drawn only when it has something to say: the
  // desktops not added yet, or that this server cannot reach any.
  const aside = tailnet !== "on" || offered.length > 0

  return (
    <Page rise>
      <PageContext title="Remote Desktop" />

      {identity}

      {data.engine.state !== "running" && <EngineNotice engine={data.engine} onReady={refresh} />}

      <div
        className={cn(
          "grid min-w-0 items-start gap-x-10 gap-y-8",
          // Beside the computers only where a card still has room for its
          // ways in, its address and what is missing: below 2xl a column
          // there cut the Mac's "no account saved" off its line.
          aside && "2xl:grid-cols-[minmax(0,1fr)_22rem]",
        )}
      >
        <Panel aria-label="Computers">
          <PanelHeader
            title="Computers"
            count={
              // A read that failed after the first keeps the cards it drew,
              // said here: a "Ready" from before the failure is not a reading.
              // How many are ready is the verdict's, beside the page's name.
              error ? (
                <Stale error={error} />
              ) : data.computers.length > 0 ? (
                <span className="numeric">{plural(data.computers.length, "computer")}</span>
              ) : undefined
            }
          />
          <PanelBody flush>
            {data.computers.length > 0 ? (
              <ChoiceList aria-label="Computers">
                {data.computers.map((computer, index) => (
                  <ComputerRow
                    key={computer.id}
                    computer={computer}
                    index={index}
                    now={now}
                    onEdit={() => void editCurrent(current, computer, setEditing)}
                    onRemove={() => remove(computer)}
                  />
                ))}
              </ChoiceList>
            ) : (
              <EmptyState
                className="pt-3"
                mark={<ProductLogos ids={["windows", "apple", "linux"]} size="md" />}
                title="No computers yet"
                description="Add a PC or a Mac and the dashboard walks you through turning on its remote desktop, then opens its screen here."
                action={
                  <Button size="sm" variant={stopped ? "outline" : "default"} asChild>
                    <Link href={NEW_HREF}>
                      <Plus className="size-4" />
                      Add a computer
                    </Link>
                  </Button>
                }
              />
            )}
          </PanelBody>
        </Panel>

        {aside && <OnTheTailnet state={tailnet} offered={offered} now={now} />}
      </div>

      <EditComputer
        computer={editing}
        layouts={data.layouts}
        onClose={() => setEditing(null)}
        onSaved={() => {
          setEditing(null)
          refresh()
        }}
      />
      {dialog}
    </Page>
  )
}

/** The computers' systems, commonest first, as the identity line's mark. */
function Marks({ overview }: { overview: RdOverview }) {
  const ids = productsByFrequency(overview.computers.map((computer) => osProduct(computer.os)))
  if (ids.length === 0) ids.push("guacamole")
  return (
    <span className="flex h-10 shrink-0 items-center">
      {/* On a phone the page's name takes the room of the second mark: with
          both it was too long for its size, and shrank as the computers
          landed. */}
      <span className="contents sm:hidden">
        <ProductLogo id={ids[0]} size="md" />
      </span>
      <span className="contents max-sm:hidden">
        <ProductLogos ids={ids} size="md" />
      </span>
    </span>
  )
}

/**
 * The overview's facts as `Fact`s, called for rather than rendered, so the
 * header's line sees each one. A tailnet that cannot carry a session leads,
 * since it is what stops every computer; then the tailnet they are reached
 * over and when the last session ended. How many are ready is the verdict's,
 * beside the name, and how many there are the Computers head's.
 */
function overviewFacts(overview: RdOverview, now: number) {
  const { sessions } = overview
  const tailnet = tailnetState(overview.tailnet)
  const last = sessions.find((session) => session.endedAt > 0)
  const warning =
    tailnet === "on" ? undefined : (
      <Link
        key="tailnet"
        href="/network/vpn"
        className="rounded-sm font-medium text-warning focus-ring hover:underline"
      >
        {tailnet === "off" ? "this server is off the tailnet" : "this server is not on Tailscale"}
      </Link>
    )
  return facts([
    warning,
    tailnet === "on" && (
      <Link
        key="tailnet"
        href="/network/vpn"
        className="inline-flex items-center gap-1.5 rounded-sm align-top focus-ring transition-colors hover:text-foreground hover:underline"
      >
        <ProductGlyph id="tailscale" className="size-3.5" />
        over Tailscale
      </Link>
    ),
    last && (
      <span key="last" className="numeric">
        last session {agoWord(last.endedAt, now)}
      </span>
    ),
  ])
}

function Verdict({ overview }: { overview: RdOverview }) {
  const verdict = overviewVerdict(overview)
  if (!verdict) return null
  return (
    <Status
      tone={
        verdict.tone === "success" ? "running" : verdict.tone === "warning" ? "warning" : "unknown"
      }
      live={"live" in verdict}
      label={verdict.label}
    />
  )
}

/**
 * The tailnet's desktops the dashboard does not know yet, each one press
 * from the add flow with its address, system and name already filled in.
 * They are rows with an Add button rather than cards, so they are not read
 * as computers already added. A server off the tailnet, or not on it, says
 * so here instead, with the way to fix it.
 */
function OnTheTailnet({
  state,
  offered,
  now,
}: {
  state: "on" | "off" | "absent"
  offered: RdPeer[]
  now: number
}) {
  if (state !== "on") {
    const off = state === "off"
    return (
      <Panel aria-label="On your tailnet">
        <PanelHeader title="On your tailnet" />
        <MissingThing
          thing="tailscale"
          size="block"
          reason={off ? "tailscale-stopped" : "tailscale-absent"}
          title={off ? "This server is off the tailnet" : "This server is not on Tailscale"}
          step={
            <Button size="sm" variant="outline" asChild>
              <Link href="/network/vpn">{off ? "Open Tailscale" : "Set up Tailscale"}</Link>
            </Button>
          }
        >
          {off
            ? "Tailscale is installed and not connected, so no computer on the tailnet can be reached from here."
            : "Remote Desktop reaches your computers over Tailscale, so no screen is ever opened to the internet."}
        </MissingThing>
      </Panel>
    )
  }
  return (
    <Panel aria-label="On your tailnet">
      <PanelHeader title="On your tailnet" count={`${offered.length} not added`} />
      <ul aria-label="Desktops on the tailnet" className="@container/peers flex min-w-0 flex-col">
        {offered.map((peer, index) => {
          const os = peerOS(peer.os)!
          return (
            <li key={peer.id} className={index > 0 ? "border-t border-hairline" : undefined}>
              <div className="flex min-h-14 min-w-0 items-center gap-3 py-2 @max-3xs/peers:flex-wrap @max-3xs/peers:gap-2 @max-3xs/peers:[--spacing:4px]">
                <span role="img" aria-label={osLabel(os)} title={osLabel(os)}>
                  <ComputerMark
                    os={os}
                    size="sm"
                    reach={{
                      kind: peer.online ? "open" : "offline",
                      tone: peer.online ? "success" : "neutral",
                      label: peer.online ? "Online" : "Offline",
                    }}
                  />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-body font-medium @max-3xs/peers:wrap-anywhere @max-3xs/peers:whitespace-normal">
                    {peerName(peer)}
                  </p>
                  <p className="truncate text-hint text-muted-foreground @max-3xs/peers:wrap-anywhere @max-3xs/peers:whitespace-normal">
                    <span className="font-id">{peer.address}</span> ·{" "}
                    {peer.online
                      ? peer.direct
                        ? "online, direct"
                        : "online"
                      : peer.lastSeen
                        ? `seen ${agoWord(peer.lastSeen, now)}`
                        : "offline"}
                  </p>
                </div>
                <Button
                  size="sm"
                  variant="outline"
                  asChild
                  className="@max-3xs/peers:min-h-11 @max-3xs/peers:basis-full"
                >
                  <Link
                    href={`${NEW_HREF}?peer=${encodeURIComponent(peer.id)}`}
                    aria-label={`Add ${peerName(peer)}`}
                  >
                    <Plus className="size-3.5" />
                    Add
                  </Link>
                </Button>
              </div>
            </li>
          )
        })}
      </ul>
    </Panel>
  )
}

function EditComputer({
  computer,
  layouts,
  onClose,
  onSaved,
}: {
  computer: RdComputer | null
  layouts: string[]
  onClose: () => void
  onSaved: () => void
}) {
  const [draft, setDraft] = useState<ComputerDraft | null>(null)
  const [saving, setSaving] = useState(false)
  const [held, setHeld] = useState<string | null>(null)
  // A different computer opened in the dialog starts from its own fields.
  if (computer && held !== computer.id) {
    setHeld(computer.id)
    setDraft(draftOf(computer))
  }
  // The backend refuses an empty name or address; the button says so first.
  const complete = Boolean(draft && draft.name.trim() && draft.host.trim())
  const save = async () => {
    if (!computer || !draft || !complete) return
    setSaving(true)
    try {
      await put(`/remote-desktop/computers/${computer.id}`, inputOf(draft, true))
      notify.success(`Saved ${draft.name.trim()}`)
      setHeld(null)
      onSaved()
    } catch (err) {
      notify.error("Could not save the computer", err)
    } finally {
      setSaving(false)
    }
  }
  return (
    <Modal
      open={computer !== null}
      onOpenChange={(open) => {
        if (!open) {
          setHeld(null)
          onClose()
        }
      }}
      title={computer ? `Edit ${computer.name}` : "Edit"}
      size="sm"
      footer={
        <Button pending={saving} disabled={!complete} onClick={() => void save()}>
          Save
        </Button>
      }
    >
      {draft && computer && (
        <ComputerFields
          id="edit-computer"
          draft={draft}
          onChange={(next) => setDraft((current) => (current ? { ...current, ...next } : current))}
          layouts={layouts}
          editing
          saved={computer.hasPassword}
        />
      )}
    </Modal>
  )
}
