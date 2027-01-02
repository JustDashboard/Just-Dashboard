"use client"

import { useCallback, useState } from "react"
import { useRouter } from "next/navigation"
import { get, post } from "@/lib/api"
import { notify } from "@/lib/toast"
import type { NetworkOverview, WGInterface, WGPeer, WGPeerCreated } from "@/lib/types"
import { usePoll } from "@/hooks/use-poll"
import { Modal } from "@/components/modal"
import { Field, FieldRow, FormNote } from "@/components/form"
import { Notice } from "@/components/state"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Switch } from "@/components/ui/switch"
import { useHubSession } from "@/components/network/hub-session"
import { ClientConfig } from "@/components/network/vpn/client-config"
import { peerHref } from "@/components/network/vpn/tunnel-reading"
import { useDraftClose } from "../use-draft-close"

const list = (raw: string) =>
  raw
    .split(/[\s,]+/)
    .map((s) => s.trim())
    .filter(Boolean)

/**
 * A new peer on a tunnel: a device (a phone or a laptop dialling in) or a
 * site (another server or an office whose network the tunnel joins). The
 * server makes the keys, picks the next address, writes the peer into the
 * tunnel's file and syncs it live; the answer is the client's configuration
 * and its QR code, shown in place of the form so the phone can be pointed at
 * it before the dialog closes.
 */
export function AddPeer({
  tunnel,
  kind,
  open,
  onOpenChange,
  onAdded,
  localNetworks,
}: {
  tunnel: WGInterface
  kind: "device" | "site"
  open: boolean
  onOpenChange: (open: boolean) => void
  onAdded: () => void
  /** Networks on this server a peer may be offered: Docker's, the dashboard's bridges. */
  localNetworks: string[]
}) {
  const [name, setName] = useState("")
  const [fullTunnel, setFullTunnel] = useState(tunnel.exitNode)
  const [share, setShare] = useState("")
  const [remote, setRemote] = useState("")
  const [endpoint, setEndpoint] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const [made, setMade] = useState<WGPeerCreated>()

  const { dismiss, dialog } = useDraftClose({
    name: `${name.trim() || `this ${kind}`} on ${tunnel.name}`,
    dirty: Boolean(name || share || remote || endpoint || fullTunnel !== tunnel.exitNode),
    busy,
    close: () => onOpenChange(false),
  })
  const networks = [tunnel.subnet, tunnel.families?.ipv6.subnet].filter(Boolean).join(", ")
  const ready = name.trim() && (kind === "device" || list(remote).length > 0)
  const submit = async () => {
    setBusy(true)
    setError(undefined)
    try {
      const created = await post<WGPeerCreated>(
        `/network/vpn/wireguard/${encodeURIComponent(tunnel.name)}/peers`,
        {
          name: name.trim(),
          kind,
          fullTunnel: kind === "device" ? fullTunnel : undefined,
          shareNetworks: list(share),
          remoteNetworks: kind === "site" ? list(remote) : undefined,
          endpoint: kind === "site" && endpoint.trim() ? endpoint.trim() : undefined,
        },
      )
      setMade(created)
      for (const w of created.warnings) notify.warning(w)
      onAdded()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal
      open={open}
      onOpenChange={(next) => !next && (made ? onOpenChange(false) : dismiss())}
      size="lg"
      title={
        made
          ? `${made.peer.name} is on ${tunnel.name}`
          : kind === "device"
            ? "Add a device"
            : "Join a site"
      }
      description={
        kind === "device"
          ? "A phone or laptop that dials into this tunnel"
          : "Another network joined through this tunnel"
      }
      footer={
        made ? (
          <Button onClick={() => onOpenChange(false)}>Done</Button>
        ) : (
          <>
            <Button variant="outline" onClick={dismiss} disabled={busy}>
              Cancel
            </Button>
            <Button onClick={submit} disabled={!ready || busy} pending={busy}>
              {kind === "device" ? "Add device" : "Join site"}
            </Button>
          </>
        )
      }
    >
      {made ? (
        <div className="flex flex-col gap-4">
          <ClientConfig name={made.peer.name} config={made.config} qr={made.qr} />
          {!made.reloaded && (
            <Notice title="Not live yet">
              The tunnel is down, so the peer is in its file and joins when the tunnel comes up.
            </Notice>
          )}
          <p className="text-hint text-muted-foreground">
            The configuration is kept sealed; open the peer again to show this code, or forget it
            once the device has it.
          </p>
        </div>
      ) : (
        <div className="flex flex-col gap-5">
          <FormNote className="wrap-anywhere">
            Tunnel <span className="font-mono text-foreground">{tunnel.name}</span>
            {networks && <span className="font-mono"> · {networks}</span>}
          </FormNote>
          <Field
            label="Name"
            htmlFor="peer-name"
            hint={
              kind === "device"
                ? "Whose it is: Ana's phone, the office laptop"
                : "The site: Office, Backup server"
            }
          >
            <Input
              id="peer-name"
              value={name}
              placeholder={kind === "device" ? "Ana's phone" : "Office"}
              onChange={(event) => setName(event.target.value)}
            />
          </Field>
          {kind === "device" ? (
            <Field
              label="Send its internet traffic here"
              hint={
                tunnel.exitNode
                  ? tunnel.families?.ipv6.exit.configured
                    ? "IPv4 and IPv6 default routes use this server while the tunnel is up. Local routes can remain native; a Linux kill-switch file is offered once it is added."
                    : "IPv4 internet goes through this server. IPv6 is captured by the tunnel and has no exit until IPv6 egress is enabled."
                  : "Needs the tunnel to be an exit node; without it only this server's networks are reached."
              }
            >
              <label className="flex h-9 items-center gap-2 text-body">
                <Switch
                  checked={fullTunnel}
                  onCheckedChange={setFullTunnel}
                  aria-label="Full tunnel"
                />
                {fullTunnel ? "Full tunnel" : "Only this server's networks"}
              </label>
            </Field>
          ) : (
            <FieldRow>
              <Field
                label="Its networks"
                htmlFor="peer-remote"
                hint="The site's own networks, routed into the tunnel"
              >
                <Input
                  id="peer-remote"
                  value={remote}
                  placeholder="192.168.1.0/24"
                  onChange={(event) => setRemote(event.target.value)}
                  className="font-mono"
                />
              </Field>
              <Field
                label="Its address"
                htmlFor="peer-endpoint"
                hint="Optional: where this server dials it, host:port"
              >
                <Input
                  id="peer-endpoint"
                  value={endpoint}
                  placeholder="office.example.net:51820"
                  onChange={(event) => setEndpoint(event.target.value)}
                  className="font-mono"
                />
              </Field>
            </FieldRow>
          )}
          <Field
            label="Networks it may reach here"
            htmlFor="peer-share"
            hint={
              localNetworks.length
                ? `Besides the tunnel's own: ${localNetworks.slice(0, 4).join(", ")}${localNetworks.length > 4 ? "…" : ""}`
                : "Besides the tunnel's own, comma separated"
            }
          >
            <Input
              id="peer-share"
              value={share}
              placeholder={localNetworks[0] ?? "10.0.4.0/24"}
              onChange={(event) => setShare(event.target.value)}
              className="font-mono"
            />
          </Field>
          {error && (
            <p role="alert" className="animate-rise text-body text-destructive">
              {error}
            </p>
          )}
        </div>
      )}
      {dialog}
    </Modal>
  )
}

/** A network address from an interface address: 192.168.50.1/24 is 192.168.50.0/24. */
function network(cidr: string) {
  const [address, bits] = cidr.split("/")
  const n = Number(bits)
  const parts = address.split(".").map(Number)
  if (parts.length !== 4 || !Number.isInteger(n)) return cidr
  const value = parts.reduce((v, p) => (v << 8) | p, 0) >>> 0
  const masked = n === 0 ? 0 : (value & (~0 << (32 - n))) >>> 0
  return `${[24, 16, 8, 0].map((s) => (masked >>> s) & 255).join(".")}/${n}`
}

/**
 * What a tunnel's peers open, held once for a page that draws one tunnel or
 * several: the dialog that adds a device or a site, and the page of the peer
 * that was pressed (`peer-page`), which was a sheet over the picture until
 * 0.9.22. The networks a new peer may be offered are read here too: Docker's,
 * and the bridges made on this server.
 */
export function usePeers(tunnels: WGInterface[], onChanged: () => void) {
  const router = useRouter()
  const overview = usePoll<NetworkOverview>(
    (signal) => get("/network/overview", undefined, signal),
    60_000,
  )
  const [adding, setAdding] = useState<{ tunnel: string; kind: "device" | "site" }>()
  // A session opened through Just Hub is refused a new peer: none is offered.
  const hub = useHubSession()
  const offer = useCallback(
    (tunnel: string, kind: "device" | "site") => setAdding({ tunnel, kind }),
    [],
  )
  const open = useCallback(
    (tunnel: string, peer: WGPeer) => router.push(peerHref(tunnel, peer)),
    [router],
  )
  const localNetworks = [
    ...(overview.data?.dockerNetworks.flatMap((n) => n.subnets) ?? []),
    ...(overview.data?.links
      .filter((l) => l.managed && l.role === "bridge")
      .flatMap((l) => l.addresses.map((a) => network(a.cidr))) ?? []),
  ]
  const addingTunnel = tunnels.find((t) => t.name === adding?.tunnel)
  const sheets = addingTunnel && adding && (
    <AddPeer
      tunnel={addingTunnel}
      kind={adding.kind}
      open
      onOpenChange={(next) => !next && setAdding(undefined)}
      onAdded={onChanged}
      localNetworks={localNetworks}
    />
  )
  return { add: hub ? undefined : offer, open, sheets }
}
