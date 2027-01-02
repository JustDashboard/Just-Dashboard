"use client"

import { useState } from "react"
import { ApiError, del, post, put } from "@/lib/api"
import type { CurrentRow } from "@/lib/current-row"
import { bytes, compactCount } from "@/lib/format"
import { notify } from "@/lib/toast"
import type { EntryFlow, GatewayNAT, NetworkLink } from "@/lib/types"
import { cn } from "@/lib/utils"
import { Linked } from "@/components/icons"
import {
  ChoiceCard,
  ChoiceField,
  ChoiceCardHint,
  ChoiceCardTitle,
  ChoiceGrid,
} from "@/components/choice-card"
import { useConfirm } from "@/components/confirm-dialog"
import { ChoiceList, ChoiceRow } from "@/components/choice-row"
import { Field, FieldRow } from "@/components/form"
import { ProductLogo } from "@/components/product-logo"
import {
  GatewayAddress,
  GatewayDevice,
  GatewayEditor,
  GatewayEffect,
} from "@/components/network/gateway/editor"
import { Status } from "@/components/status-dot"
import { Input } from "@/components/ui/input"
import { Switch } from "@/components/ui/switch"
import { Cidr, cidrText } from "@/components/address"
import { flowOf } from "@/components/network/gateway/evidence"
import {
  EntryEvidence,
  ForwardingOff,
  forwardingFamily,
} from "@/components/network/gateway/notices"
import { STATE_COLUMN } from "@/components/network/gateway/forwards"
import { ImpactList, useGatewayPreview } from "@/components/network/gateway/impacts"
import {
  checkGatewayEntry,
  natMode,
  natRequest,
  natWord,
  ownerOf,
  splitList,
  translationEffect,
  type NATMode,
  type NATRequest,
} from "@/components/network/gateway/reading"
import { useAuth } from "@/hooks/use-auth"
import { useNetworkColumns } from "@/components/network/use-network-columns"

/**
 * Every NAT entry as a lit card: the network and where it leaves over how,
 * then its state as a dot and a word, what it carried, and a switch. One the
 * VPN page made is the VPN page's to change (the server answers `not_managed`
 * for it), so its row names the product that keeps it, leads to the VPN page
 * and has no switch to offer. The state word is the forwards' (`entryState`),
 * with this entry's evidence behind it.
 */
export function NATList({
  entries,
  flows,
  writable = true,
  current,
  onOpen,
  onChanged,
}: {
  entries: GatewayNAT[]
  /** Each enabled entry's flow as modelled, from the gateway's read. */
  flows?: EntryFlow[]
  writable?: boolean
  /** The entry as the server has it now: a switch saves the whole of it. */
  current: CurrentRow<GatewayNAT>
  onOpen: (entry: GatewayNAT) => void
  onChanged: () => void
}) {
  const { confirm, dialog } = useConfirm({ refresh: onChanged })
  const { can } = useAuth()
  const { ref, wide } = useNetworkColumns("md")
  const [busy, setBusy] = useState<number>()
  // The source as the row shows it, a host route without its /32.
  const label = (n: GatewayNAT) => `${cidrText(n.source)} out through ${n.interface}`
  const toggle = (n: GatewayNAT, enabled: boolean) => {
    if (!enabled) {
      confirm({
        title: `Switch off ${n.name}`,
        confirmLabel: "Switch off",
        description: (
          <p>
            Traffic from {n.source} stops being translated on its way out through {n.interface}, so
            it no longer reaches the internet through this server. The entry is kept.
          </p>
        ),
        action: async () => {
          await put(`/network/gateway/nat/${n.id}`, natRequest(await current(n), false))
          notify.success(`${n.name} is off`)
          onChanged()
        },
      })
      return
    }
    setBusy(n.id)
    current(n)
      .then((now) => put(`/network/gateway/nat/${n.id}`, natRequest(now, true)))
      .then(() => {
        notify.success(`${n.name} is on`)
        onChanged()
      })
      .catch((err) => notify.error(`${n.name} was not changed`, err))
      .finally(() => setBusy(undefined))
  }
  return (
    <>
      <ChoiceList ref={ref}>
        {entries.map((n, index) => {
          const owner = n.owner ? ownerOf(n.owner) : undefined
          const movable =
            !owner && writable && can("system.admin") && (!n.enabled || can("destructive"))
          const flow = flowOf(flows, "nat", n.id)
          // An entry another feature keeps may carry no reading of its own
          // rules: it says only whether it is in force, as it always did.
          const state =
            owner && !n.readiness && !flow ? (
              // In the box the pressable word takes, so the row is its height.
              <span className="-mx-1 inline-flex min-w-0 items-center px-1 py-0.5">
                <Status
                  tone={n.enabled ? "running" : "stopped"}
                  label={n.enabled ? "In force" : "Off"}
                />
              </span>
            ) : (
              <EntryEvidence
                name={label(n)}
                enabled={n.enabled}
                readiness={n.readiness}
                flow={flow}
              />
            )
          const carried = {
            packets: compactCount(n.packets + (n.inPackets ?? 0)),
            bytes: bytes(n.bytes + (n.inBytes ?? 0)),
          }
          return (
            <ChoiceRow
              key={n.id}
              index={index}
              leading={
                owner?.product === "wireguard" || owner?.product === "tailscale" ? (
                  <ProductLogo id={owner.product} size="sm" />
                ) : (
                  <ProductLogo size="sm" fallback={Linked} />
                )
              }
              title={
                <span className={n.enabled ? undefined : "text-muted-foreground"}>
                  <Cidr cidr={n.source} /> <span className="text-muted-foreground">→</span>{" "}
                  <span className="font-id">{n.interface}</span>
                </span>
              }
              // The name holds the row's own words, source → device, as its
              // reader sees them (WCAG 2.5.3); who made it is the line under.
              verb={
                owner
                  ? `Open ${cidrText(n.source)} → ${n.interface} on the VPN page`
                  : `Edit ${cidrText(n.source)} → ${n.interface}`
              }
              href={owner ? "/network/vpn" : undefined}
              description={
                owner
                  ? `${n.name} · made by ${owner.name}${owner.device ? ` ${owner.device}` : ""} · changed on the VPN page`
                  : `${n.name} · ${natWord(n)}`
              }
              trailing={
                <span className="flex items-center gap-4">
                  {wide && <span className={cn("flex min-w-0", STATE_COLUMN)}>{state}</span>}
                  {wide && (
                    <span className="numeric grid w-24 text-right text-micro text-muted-foreground">
                      <span>{carried.packets} packets</span>
                      <span>{carried.bytes}</span>
                    </span>
                  )}
                  {movable ? (
                    <Switch
                      checked={n.enabled}
                      disabled={busy === n.id}
                      onCheckedChange={(next) => toggle(n, next)}
                      aria-label={`${label(n)} in force`}
                    />
                  ) : (
                    // The switch's place, so the columns before it line up
                    // with the rows that have one.
                    wide && writable && can("system.admin") && <span aria-hidden className="w-10" />
                  )}
                </span>
              }
              onSelect={owner ? undefined : () => onOpen(n)}
            >
              {!wide && (
                <span className="flex min-w-0 items-center justify-between gap-3 pl-11 @max-3xs/choice:flex-wrap @max-3xs/choice:gap-1 @max-3xs/choice:pl-0">
                  {state}
                  <span className="numeric max-w-full shrink-0 font-id text-micro text-muted-foreground">
                    {carried.packets} packets · {carried.bytes}
                  </span>
                </span>
              )}
            </ChoiceRow>
          )
        })}
      </ChoiceList>
      {dialog}
    </>
  )
}

const MODES: { value: NATMode; title: string; hint: string }[] = [
  {
    value: "masquerade",
    title: "The device's own address",
    hint: "Masquerade: follows the address if the provider changes it.",
  },
  {
    value: "snat",
    title: "A fixed address",
    hint: "One of the device's addresses, always the same.",
  },
  {
    value: "one-to-one",
    title: "One-to-one",
    hint: "A public address of its own, both ways: arrivals for it reach the private host.",
  },
  {
    value: "nptv6",
    title: "IPv6 prefix",
    hint: "A private IPv6 network mapped to a public one of the same length, both ways.",
  },
]

/**
 * The editor for one NAT entry: a network, the device its traffic leaves
 * through, and whether it leaves as that device's own address (masquerade,
 * which follows the address when a provider changes it) or as a fixed one.
 * Like a forward's, a refusal is drawn in the form, and "forwarding is off"
 * carries its own fix.
 */
export function NATSheet({
  entry,
  current,
  links,
  writable,
  onOpenChange,
  onSaved,
}: {
  entry?: GatewayNAT
  current: CurrentRow<GatewayNAT>
  links: NetworkLink[]
  writable: boolean
  onOpenChange: (open: boolean) => void
  onSaved: () => void
}) {
  const { confirm, dialog } = useConfirm()
  const uplink = links.find((l) => l.uplink)?.name
  const [name, setName] = useState(entry?.name ?? "")
  const [source, setSource] = useState(entry?.source ?? "")
  const [device, setDevice] = useState(entry?.interface ?? uplink ?? "")
  const [mode, setMode] = useState<NATMode>(entry ? natMode(entry) : "masquerade")
  const [toAddress, setToAddress] = useState(entry?.toAddress ?? "")
  const [translated, setTranslated] = useState(entry?.translated ?? "")
  const [destinations, setDestinations] = useState(entry?.destinations?.join(", ") ?? "")
  const [busy, setBusy] = useState(false)

  const mapped = mode === "one-to-one" || mode === "nptv6"
  const body: NATRequest = {
    name: name.trim(),
    source: source.trim(),
    interface: device,
    toAddress: mode === "snat" ? toAddress.trim() : "",
    mode,
    translated: mapped ? translated.trim() : "",
    destinations: mapped ? [] : splitList(destinations),
  }
  const ready =
    name.trim() &&
    source.trim() &&
    device &&
    (mode === "snat" ? toAddress.trim() : mapped ? translated.trim() : true)
  const review = useGatewayPreview(
    ready && writable ? { kind: "nat", id: entry?.id ?? 0, nat: body } : undefined,
  )
  const error = review.saveError
  const family = forwardingFamily(error, review.preview)
  const canSave = review.canSave && !family
  const submit = async () => {
    if (!canSave || busy) return
    setBusy(true)
    review.setSaveError(undefined)
    try {
      if (entry) {
        checkGatewayEntry(entry, await current(entry), natRequest)
        await put(`/network/gateway/nat/${entry.id}`, body)
      } else await post("/network/gateway/nat", body)
      notify.success(entry ? "NAT entry saved" : "NAT entry made", {
        description: "It is made again at every boot.",
      })
      onOpenChange(false)
      onSaved()
    } catch (err) {
      review.setSaveError(err)
    } finally {
      setBusy(false)
    }
  }
  const remove = () => {
    if (!entry) return
    confirm({
      title: `Remove ${entry.name}`,
      confirmLabel: "Remove",
      description: (
        <p>
          Traffic from {entry.source} stops being translated on its way out through{" "}
          {entry.interface} and the entry is forgotten.
        </p>
      ),
      action: async () => {
        checkGatewayEntry(entry, await current(entry), natRequest)
        await del(`/network/gateway/nat/${entry.id}`)
        notify.success("NAT entry removed")
        onOpenChange(false)
        onSaved()
      },
    })
  }

  const message = error instanceof Error ? error.message : undefined
  const refused = (field: string) =>
    error instanceof ApiError && error.field === field ? error.message : undefined
  return (
    <>
      <GatewayEditor
        id="nat-form"
        size="sm"
        title={entry ? entry.name : "Share a network out"}
        description="Let a private network reach beyond this server through one of its devices"
        verb={entry ? "Save entry" : "Share network"}
        entry={entry}
        remove={remove}
        writable={writable}
        canSave={canSave}
        busy={busy}
        onClose={() => onOpenChange(false)}
        onSubmit={submit}
      >
        <Field
          label="Name"
          htmlFor="nat-name"
          hint="What it is for: Lab network, Office VLAN"
          error={refused("name")}
        >
          <Input
            id="nat-name"
            value={name}
            placeholder="Lab network"
            onChange={(event) => setName(event.target.value)}
            autoComplete="off"
          />
        </Field>
        <FieldRow>
          <GatewayAddress
            label="Network"
            id="nat-source"
            hint="The private network, in CIDR form"
            error={refused("source")}
            value={source}
            placeholder="10.20.0.0/24"
            onChange={setSource}
          />
          <GatewayDevice
            label="Leaves through"
            id="nat-device"
            error={refused("interface")}
            links={links}
            value={device}
            onChange={setDevice}
          />
        </FieldRow>

        <ChoiceField label="It goes out as">
          <ChoiceGrid
            columns="fill"
            className="grid-cols-[repeat(auto-fit,minmax(min(11rem,100%),1fr))]"
          >
            {MODES.map((m) => (
              <ChoiceCard
                key={m.value}
                selected={mode === m.value}
                onClick={() => setMode(m.value)}
              >
                <ChoiceCardTitle>{m.title}</ChoiceCardTitle>
                <ChoiceCardHint>{m.hint}</ChoiceCardHint>
              </ChoiceCard>
            ))}
          </ChoiceGrid>
        </ChoiceField>
        {mode === "snat" && (
          <GatewayAddress
            label="Address"
            id="nat-to"
            hint="An address this server owns on that device"
            error={refused("toAddress")}
            value={toAddress}
            placeholder="203.0.113.20"
            onChange={setToAddress}
          />
        )}
        {mapped && (
          <GatewayAddress
            label={mode === "nptv6" ? "Public IPv6 network" : "Public address or network"}
            id="nat-translated"
            hint={
              mode === "nptv6"
                ? "The same length as the private network, routed to this server by the provider"
                : "The same size as the network above; one address must be on that device"
            }
            error={refused("translated")}
            value={translated}
            placeholder={mode === "nptv6" ? "2001:db8:3::/48" : "203.0.113.25"}
            onChange={setTranslated}
          />
        )}
        {!mapped && (
          <GatewayAddress
            label="Only to these destinations"
            id="nat-destinations"
            hint="Optional, comma-separated. Empty translates traffic to everywhere."
            error={refused("destinations")}
            value={destinations}
            placeholder="192.0.2.0/24"
            onChange={setDestinations}
          />
        )}

        {ready && (
          <GatewayEffect
            current={entry && translationEffect(natRequest(entry))}
            draft={translationEffect(body)}
          />
        )}
        <ImpactList {...review} />

        {family ? (
          <ForwardingOff
            family={family}
            message={message}
            disabled={busy}
            onTurnedOn={review.retry}
          />
        ) : (
          message &&
          !(error instanceof ApiError && error.field) && (
            <p role="alert" className="animate-rise text-body text-destructive">
              {message}
            </p>
          )
        )}
      </GatewayEditor>
      {dialog}
    </>
  )
}
