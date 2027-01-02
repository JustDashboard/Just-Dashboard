"use client"

import { useCallback, useRef, useState } from "react"
import { post } from "@/lib/api"
import { notify } from "@/lib/toast"
import type { WGEndpointEvidence, WGInterface } from "@/lib/types"
import { ChoiceCard, ChoiceGrid } from "@/components/choice-card"
import { Disclosure, Field, FieldRow, FormNote } from "@/components/form"
import { Modal } from "@/components/modal"
import { useDraftClose } from "../use-draft-close"
import { ProductGlyph } from "@/components/product-logo"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Switch } from "@/components/ui/switch"
import { portProblem } from "../tools/tool-input"
import { wireGuardIPv6Payload, wireGuardIPv6Problem } from "./ipv6-input"
import { mtuProblem, networkList, resolversProblem } from "./record-logic"
import { IPAMReservationPicker } from "@/components/network/ipam-reservation-picker"
import type { IPAMReservation } from "@/lib/network/ipam"

/** What a client is told to resolve names with: a public resolver, or one that also blocks ads. */
const RESOLVERS = [
  {
    id: "cloudflare",
    name: "Cloudflare",
    product: "cloudflare",
    servers: ["1.1.1.1", "1.0.0.1"],
    hint: "fast, no filtering",
  },
  {
    id: "quad9",
    name: "Quad9",
    product: "quad9",
    servers: ["9.9.9.9", "149.112.112.112"],
    hint: "blocks known malware",
  },
  {
    id: "adguard",
    name: "AdGuard DNS",
    product: "adguard",
    servers: ["94.140.14.14", "94.140.15.15"],
    hint: "blocks ads and trackers",
  },
  {
    id: "mullvad",
    name: "Mullvad",
    product: "mullvad",
    servers: ["194.242.2.3"],
    hint: "blocks ads, no logs",
  },
]

/**
 * A WireGuard server in one step. Everything has a default the server
 * picks — the first free name and port, a /24 that collides with nothing
 * here, this server's public address as the endpoint — so the one decision
 * left is whether its clients' internet goes out through here, and which
 * resolver they are told to use. What a field takes when it is left empty
 * is behind its ⓘ rather than under it: the form read as a page of captions. The server opens the port in the firewall
 * when the firewall would otherwise refuse it, and says so either way.
 */
export function WireGuardSetup({
  onCreated,
  initialReservationId,
  onCancel,
}: {
  onCreated: (tunnel: WGInterface) => void
  initialReservationId?: string
  /** The first tunnel is set up inline. Later ones open in a dialog. */
  onCancel?: () => void
}) {
  const nameField = useRef<HTMLInputElement>(null)
  const [name, setName] = useState("")
  const [endpoint, setEndpoint] = useState("")
  const [port, setPort] = useState("")
  const [subnet, setSubnet] = useState("")
  const [resolver, setResolver] = useState("cloudflare")
  const [exitNode, setExitNode] = useState(true)
  const [ipv6, setIPv6] = useState(false)
  const [subnet6, setSubnet6] = useState("")
  const [exit6, setExit6] = useState(false)
  const [mtu, setMtu] = useState("")
  const [customDNS, setCustomDNS] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const [reservations, setReservations] = useState<IPAMReservation[]>([])
  // A consumed or detached link must not initialize this retained draft again.
  const [detachedSeeds, setDetachedSeeds] = useState<string[]>([])
  const activeSeed =
    initialReservationId && !detachedSeeds.includes(initialReservationId)
      ? initialReservationId
      : ""
  const detachSeed = useCallback(() => {
    if (initialReservationId)
      setDetachedSeeds((ids) =>
        ids.includes(initialReservationId) ? ids : [...ids, initialReservationId],
      )
  }, [initialReservationId])
  const [ipamUnavailable, setIPAMUnavailable] = useState(Boolean(initialReservationId))
  const [ipamRefreshKey, setIPAMRefreshKey] = useState(0)
  const selectReservation = useCallback(
    (row: IPAMReservation | undefined, family: "inet" | "inet6") => {
      detachSeed()
      setReservations((rows) => [
        ...rows.filter(
          (existing) => existing.family !== family && (!row || existing.resource === row.resource),
        ),
        ...(row ? [row] : []),
      ])
      if (!row) return
      if (name !== row.resource) {
        setSubnet("")
        setSubnet6("")
        setIPv6(false)
        setExit6(false)
      }
      setName(row.resource)
      if (family === "inet") setSubnet(row.prefix)
      else {
        setIPv6(true)
        setSubnet6(row.prefix)
        setExit6(false)
      }
    },
    [name, detachSeed],
  )
  const portError = port ? portProblem(port) : undefined
  const ipv6Error = ipv6 ? wireGuardIPv6Problem(subnet6) : undefined
  const mtuError = mtuProblem(mtu)
  const dnsError = resolversProblem(customDNS)
  const custom = networkList(customDNS)

  const submit = async () => {
    if (busy || portError || ipv6Error || mtuError || dnsError || activeSeed || ipamUnavailable)
      return
    setBusy(true)
    setError(undefined)
    try {
      const made = await post<{
        interface: WGInterface
        warnings: string[]
        firewall: { opened: boolean; reason?: string }
        endpointEvidence?: WGEndpointEvidence
      }>("/network/vpn/wireguard", {
        name: name.trim() || undefined,
        endpoint: endpoint.trim() || undefined,
        port: port ? Number(port.trim()) : undefined,
        subnet: subnet.trim() || undefined,
        dns: custom.length ? custom : RESOLVERS.find((r) => r.id === resolver)?.servers,
        mtu: mtu.trim() ? Number(mtu.trim()) : undefined,
        exitNode,
        ipv6: wireGuardIPv6Payload(ipv6, subnet6, exitNode && exit6),
        ...(reservations.length ? { ipamReservationIds: reservations.map((row) => row.id) } : {}),
      })
      notify.success(
        `${made.interface.name} ${made.interface.up ? "is up" : "is configured"} on udp ${made.interface.listenPort}`,
        {
          description: [
            made.firewall.opened ? "The firewall now admits its port." : made.firewall.reason,
            made.endpointEvidence?.explanation,
          ]
            .filter(Boolean)
            .join(" "),
        },
      )
      for (const w of made.warnings) notify.warning(w)
      onCreated(made.interface)
    } catch (err) {
      if (reservations.length) setIPAMRefreshKey((value) => value + 1)
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const { dismiss, dialog } = useDraftClose({
    name: name.trim() || "this WireGuard tunnel",
    dirty: Boolean(
      name ||
      endpoint ||
      port ||
      subnet ||
      resolver !== "cloudflare" ||
      !exitNode ||
      ipv6 ||
      mtu ||
      customDNS,
    ),
    busy,
    close: () => onCancel?.(),
  })
  const action = (
    <Button
      onClick={submit}
      className="h-auto min-h-(--control-h) max-w-full whitespace-normal"
      pending={busy}
      disabled={
        Boolean(portError || ipv6Error || mtuError || dnsError || activeSeed) || ipamUnavailable
      }
    >
      Set up WireGuard
    </Button>
  )
  const fields = (
    <div className="flex min-w-0 flex-col gap-5">
      <IPAMReservationPicker
        open
        owner="wireguard_server"
        selected={reservations}
        onSelect={selectReservation}
        onUnavailable={setIPAMUnavailable}
        initialId={activeSeed}
        disabled={busy}
        refreshKey={ipamRefreshKey}
      />
      <Field
        label="Tunnel name"
        htmlFor="wg-name"
        info="The first available native name when empty; a selected plan requires its exact name."
      >
        <Input
          id="wg-name"
          ref={nameField}
          value={name}
          onChange={(event) => {
            detachSeed()
            setName(event.target.value)
            setReservations([])
          }}
          className="font-mono"
          placeholder="wg0"
        />
      </Field>
      <ChoiceGrid columns={2}>
        <ChoiceCard
          verb="A VPN to browse through"
          selected={exitNode}
          onClick={() => setExitNode(true)}
          title="A VPN to browse through"
          description="Phones and laptops send all their traffic out through this server"
        />
        <ChoiceCard
          verb="A private network"
          selected={!exitNode}
          onClick={() => setExitNode(false)}
          title="A private network"
          description="Devices and sites reach this server and each other, nothing more"
        />
      </ChoiceGrid>
      <div>
        <p className="mb-2 text-body font-medium">Names are resolved with</p>
        <ChoiceGrid columns={2}>
          {RESOLVERS.map((r) => (
            <ChoiceCard
              key={r.id}
              verb={`Resolve with ${r.name}`}
              selected={resolver === r.id}
              onClick={() => setResolver(r.id)}
              logo={<ProductGlyph id={r.product} />}
              title={r.name}
              description={r.hint}
            />
          ))}
        </ChoiceGrid>
      </div>
      <FieldRow>
        <Field
          label="Endpoint"
          htmlFor="wg-endpoint"
          info="Where clients dial; this server's public address when empty. Public endpoint and provider reachability need testing from another network: a generated configuration does not establish them."
        >
          <Input
            id="wg-endpoint"
            value={endpoint}
            placeholder="vpn.example.com"
            onChange={(event) => setEndpoint(event.target.value)}
            className="font-mono"
          />
        </Field>
        <Field
          label="Port"
          htmlFor="wg-port"
          info="UDP; the first free from 51820 when empty"
          error={portError}
        >
          <Input
            id="wg-port"
            inputMode="numeric"
            value={port}
            aria-invalid={Boolean(portError)}
            placeholder="51820"
            onChange={(event) => setPort(event.target.value)}
          />
        </Field>
      </FieldRow>
      <FieldRow>
        <Field label="Tunnel network" htmlFor="wg-subnet" info="A /24 nothing here uses when empty">
          <Input
            id="wg-subnet"
            value={subnet}
            placeholder="10.8.0.0/24"
            onChange={(event) => {
              detachSeed()
              setSubnet(event.target.value)
              setReservations((rows) => rows.filter((row) => row.family !== "inet"))
            }}
            className="font-mono"
          />
        </Field>
        <Field
          label="IPv6 addressing"
          info="Opt in for new peers. Existing IPv4 client profiles stay unchanged."
        >
          <label className="flex h-9 items-center gap-2 text-body">
            <Switch
              checked={ipv6}
              onCheckedChange={(value) => {
                setIPv6(value)
                if (!value) {
                  detachSeed()
                  setReservations((rows) => rows.filter((row) => row.family !== "inet6"))
                }
              }}
              aria-label="IPv6 addressing"
            />
            {ipv6 ? "Dual stack" : "IPv4 only"}
          </label>
        </Field>
      </FieldRow>
      {ipv6 && (
        <FieldRow>
          <Field
            label="IPv6 tunnel network"
            htmlFor="wg-subnet6"
            info="A random unique-local /64 when empty; host and peer overlaps are refused"
            error={ipv6Error}
          >
            <Input
              id="wg-subnet6"
              value={subnet6}
              placeholder="fd42:8::/64"
              onChange={(event) => {
                detachSeed()
                setSubnet6(event.target.value)
                setReservations((rows) => rows.filter((row) => row.family !== "inet6"))
              }}
              aria-invalid={Boolean(ipv6Error)}
              className="font-mono"
            />
          </Field>
          <Field
            label="IPv6 exit"
            info="NAT66 through the IPv6 uplink; requires both forwarding switches and verified rules"
          >
            <label className="flex h-9 items-center gap-2 text-body">
              <Switch
                checked={exitNode && exit6}
                onCheckedChange={setExit6}
                disabled={!exitNode}
                aria-label="IPv6 exit"
              />
              {exitNode && exit6 ? "On" : "Off"}
            </label>
          </Field>
        </FieldRow>
      )}
      <Disclosure
        summary="Advanced"
        facts={[mtu.trim() && `MTU ${mtu.trim()}`, custom.length > 0 && "own resolvers"]
          .filter(Boolean)
          .join(" · ")}
      >
        <FieldRow>
          <Field
            label="MTU"
            htmlFor="wg-mtu"
            info="1420 when empty, which fits WireGuard over IPv6 on a 1500-byte link"
            error={mtuError}
          >
            <Input
              id="wg-mtu"
              inputMode="numeric"
              value={mtu}
              placeholder="1420"
              aria-invalid={Boolean(mtuError)}
              onChange={(event) => setMtu(event.target.value)}
            />
          </Field>
          <Field
            label="Own resolvers"
            htmlFor="wg-dns"
            info="Addresses clients are told to resolve with, in place of the choice above"
            error={dnsError}
          >
            <Input
              id="wg-dns"
              value={customDNS}
              placeholder="10.0.4.53, fd00::53"
              aria-invalid={Boolean(dnsError)}
              onChange={(event) => setCustomDNS(event.target.value)}
              className="font-mono"
            />
          </Field>
        </FieldRow>
      </Disclosure>
      {error && (
        <p role="alert" className="animate-rise text-body text-destructive">
          {error}
        </p>
      )}
      {!onCancel && <div className="flex justify-end">{action}</div>}
    </div>
  )
  if (!onCancel) return fields
  return (
    <Modal
      open
      onOpenChange={(open) => !open && dismiss()}
      initialFocus={nameField}
      title="Create WireGuard tunnel"
      description="WireGuard validates and creates its native tunnel. Selected shared plans recheck current ownership and overlap."
      size="lg"
      footer={
        <>
          <FormNote className="mr-auto @max-md/overlay:basis-full">
            Opens the UDP port in the firewall if needed.
          </FormNote>
          <Button variant="outline" onClick={dismiss} disabled={busy}>
            Cancel
          </Button>
          {action}
        </>
      }
    >
      {fields}
      {dialog}
    </Modal>
  )
}
