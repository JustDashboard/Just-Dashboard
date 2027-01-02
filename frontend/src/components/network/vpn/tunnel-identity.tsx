"use client"

import { useState } from "react"
import Link from "@/components/link"
import { useRouter } from "next/navigation"
import {
  ClockRewind,
  Location,
  LockClosed,
  Play,
  Plus,
  StopCircle,
  Trash,
} from "@/components/icons"
import { del, post } from "@/lib/api"
import { bytes } from "@/lib/format"
import { holdNavigation } from "@/lib/link-guard"
import { notify } from "@/lib/toast"
import { cn } from "@/lib/utils"
import type { WGInterface } from "@/lib/types"
import { useAuth } from "@/hooks/use-auth"
import { useConfirm } from "@/components/confirm-dialog"
import { IdentityHeader } from "@/components/identity-header"
import { Fact } from "@/components/fact-line"
import { Status } from "@/components/status-dot"
import { Button } from "@/components/ui/button"
import { VerbMenu, type Verb } from "@/components/verbs"
import { findingsWord, tunnelHref, tunnelMoved, tunnelState } from "./tunnel-reading"

/**
 * What can be done to a tunnel, with its confirmations: bring it up, take it
 * down, remove it, and turn each family's exit on or off. One copy, for the
 * VPN page's line and the tunnel's own page.
 */
export function useTunnelControl(tunnel: WGInterface, onChanged: () => void) {
  const { confirm, dialog } = useConfirm({ refresh: onChanged })
  const [busy, setBusy] = useState(false)
  const base = `/network/vpn/wireguard/${encodeURIComponent(tunnel.name)}`
  const act = async (run: () => Promise<unknown>, label: string) => {
    setBusy(true)
    try {
      await run()
      notify.success(label)
      onChanged()
    } catch (err) {
      notify.error(`${tunnel.name} was not changed`, err)
    } finally {
      setBusy(false)
    }
  }
  const up = () => void act(() => post(`${base}/up`), `${tunnel.name} is up`)
  const down = () =>
    confirm({
      title: `Take ${tunnel.name} down`,
      confirmLabel: "Take down",
      description: <p>Every device and site on it is disconnected until it is brought up again.</p>,
      action: async () => {
        await post(`${base}/down`)
        notify.success(`${tunnel.name} is down`)
        onChanged()
      },
    })
  const remove = () =>
    confirm({
      title: `Remove ${tunnel.name}`,
      confirmLabel: "Remove",
      description: (
        <p>
          The tunnel stops, its peers are cut off and it is not started at boot. Its file is moved
          aside rather than deleted, so its key is not lost if this was a mistake.
        </p>
      ),
      action: async () => {
        const result = await del<{ firewall: { removed: boolean; reason?: string } }>(base)
        notify.success(`${tunnel.name} removed`, {
          description: result.firewall?.removed
            ? "Its dashboard-created firewall opening was removed."
            : result.firewall?.reason,
        })
        onChanged()
      },
    })
  const setExit = (on: boolean) => {
    if (on)
      return void act(() => post(`${base}/exit`, { on }), `${tunnel.name} has IPv4 exit rules`)
    confirm({
      title: `Stop using ${tunnel.name} as an exit node`,
      confirmLabel: "Turn off",
      description: (
        <p>
          Clients using this tunnel for internet access lose that access until they change their
          configuration or this exit is enabled again.
        </p>
      ),
      action: async () => {
        await post(`${base}/exit`, { on: false })
        notify.success(`${tunnel.name} is a private network only`)
        onChanged()
      },
    })
  }
  const setIPv6Exit = (on: boolean) => {
    if (on)
      return void act(
        () => post(`${base}/exit`, { on: true, ipv6: true }),
        `${tunnel.name} has IPv4 and IPv6 exit rules`,
      )
    confirm({
      title: `Turn off ${tunnel.name}'s IPv6 exit`,
      confirmLabel: "Turn off IPv6",
      description: "Full-tunnel clients lose IPv6 internet access. IPv4 exit remains configured.",
      action: async () => {
        await post(`${base}/exit`, { on: true, ipv6: false })
        onChanged()
      },
    })
  }
  return { busy, up, down, remove, setExit, setIPv6Exit, dialog }
}

export type TunnelControl = ReturnType<typeof useTunnelControl>

/**
 * An identity line that opens a section of the VPN page rather than a page:
 * its name is a section head's size, because the page's own name is above it.
 * The size is given as the line's own step rather than laid over it, because
 * the line measures the name at that step to decide what a phone's row holds:
 * measured at the page's size, a name that had room gave its row's state to
 * the facts, and the facts then had none.
 */
export const SECTION_IDENTITY = cn(
  "[--text-page--line-height:var(--text-title--line-height)] [--text-page:var(--text-title)]",
  "[--text-name--line-height:var(--text-title--line-height)] [--text-name:var(--text-title)]",
  "[&_.text-page]:font-semibold",
)

/**
 * The line a tunnel opens on, laid out as a project's header: WireGuard's
 * mark, the tunnel's name with who is online after it, then its network, its
 * port and what it has moved. Adding a device is the one command; joining a
 * site, its history, taking it down and removing it are in the menu. A tunnel
 * written by hand says so and offers nothing that would change it.
 *
 * Taking a tunnel down and removing it are destructive routes, so an account
 * without that capability is not shown them; adding a peer is refused to a
 * session opened through Just Hub, which is not offered it (`onAdd`).
 */
export function TunnelIdentity({
  tunnel,
  control,
  onAdd,
  onCreate,
  linked,
  className,
}: {
  tunnel: WGInterface
  control: TunnelControl
  /** Undefined for a session the server refuses a new peer: nothing offers one. */
  onAdd?: (kind: "device" | "site") => void
  /** Offered in the menu on the VPN page, where another tunnel would appear. */
  onCreate?: () => void
  /** The name leads to the tunnel's own page, and the menu to its history. */
  linked?: boolean
  className?: string
}) {
  const router = useRouter()
  const { can } = useAuth()
  const destructive = can("destructive")
  const state = tunnelState(tunnel)
  const findings = tunnel.alerts?.length ?? 0
  const moved = tunnelMoved(tunnel)

  const verbs: Verb[] = []
  if (tunnel.managed && onAdd)
    verbs.push({ key: "site", label: "Join a site", icon: Location, run: () => onAdd("site") })
  if (linked)
    verbs.push({
      key: "history",
      label: "History",
      icon: ClockRewind,
      run: () => {
        const href = tunnelHref(tunnel.name, "history")
        if (!holdNavigation(href)) router.push(href)
      },
    })
  if (tunnel.managed) {
    if (!tunnel.up)
      verbs.push({
        key: "up",
        label: "Bring up",
        icon: Play,
        run: control.up,
        disabled: control.busy,
      })
    else if (destructive)
      verbs.push({
        key: "down",
        label: "Take down",
        icon: StopCircle,
        run: control.down,
        disabled: control.busy,
      })
  }
  if (onCreate)
    verbs.push({ key: "create", label: "Create another tunnel", icon: Plus, run: onCreate })
  if (tunnel.managed && destructive)
    verbs.push({ key: "remove", label: "Remove", icon: Trash, run: control.remove, danger: true })

  return (
    <IdentityHeader
      label={`About ${tunnel.name}`}
      slot="tunnel-identity"
      mark="wireguard"
      fallback={LockClosed}
      className={className}
      title={
        linked ? (
          <Link
            href={tunnelHref(tunnel.name)}
            className="truncate rounded-sm font-id focus-ring hover:underline"
          >
            {tunnel.name}
          </Link>
        ) : (
          <span className="truncate font-id">{tunnel.name}</span>
        )
      }
      state={
        <>
          <Status tone={state.tone} label={state.label} live={state.live} />
          {findings > 0 && <Status tone="warning" label={findingsWord(findings)} />}
        </>
      }
      facts={
        <>
          <Fact mono className="truncate">
            {tunnel.subnet || tunnel.addresses[0] || "no network"}
          </Fact>
          <Fact>UDP {tunnel.listenPort || "—"}</Fact>
          {moved > 0 && <Fact className="numeric">moved {bytes(moved)}</Fact>}
          {!tunnel.managed && <Fact>written by hand, read and never changed here</Fact>}
        </>
      }
      command={
        tunnel.managed && onAdd ? (
          <Button size="sm" onClick={() => onAdd("device")} disabled={control.busy}>
            <Plus aria-hidden className="size-3.5" />
            Add a device
          </Button>
        ) : undefined
      }
      menu={verbs.length > 0 && <VerbMenu verbs={verbs} label={`${tunnel.name} actions`} />}
    />
  )
}

/** The line's place while the tunnels are read: WireGuard's mark and bones in the line's boxes. */
export function IdentitySkeleton({ mark, className }: { mark: string; className?: string }) {
  // `menu={false}`: the tunnel's verbs land at the line's foot on a phone, and
  // their place is kept while it is read.
  return (
    <IdentityHeader
      loading
      mark={mark}
      fallback={LockClosed}
      state
      menu={false}
      className={className}
    />
  )
}
