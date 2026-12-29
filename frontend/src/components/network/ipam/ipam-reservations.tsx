"use client"

import { Explain } from "@/components/explain"
import { useRouter } from "next/navigation"
import { ArrowRight, Bridge, Copy, Globe, Layers, Trash, type Icon } from "@/components/icons"
import { ChoiceList, ChoiceListSkeleton, ChoiceRow } from "@/components/choice-row"

import { Panel, PanelBody, PanelHeader } from "@/components/panel"
import { ProductLogo } from "@/components/product-logo"
import { Status, type DotTone } from "@/components/status-dot"
import { EmptyNote } from "@/components/state"
import { Skeleton } from "@/components/ui/skeleton"
import { VerbActions, type Verb } from "@/components/verbs"
import { copyText } from "@/lib/clipboard"
import {
  ownerLabel,
  reservationLink,
  reservationState,
  type IPAMCoverage,
  type IPAMOwner,
  type IPAMReservation,
} from "@/lib/network/ipam"
import { useNetworkColumns } from "@/components/network/use-network-columns"

const OWNER_PRODUCT: Partial<Record<IPAMOwner, string>> = {
  docker_network: "docker",
  wireguard_server: "wireguard",
}
const OWNER_GLYPH: Record<IPAMOwner, Icon> = {
  docker_network: Layers,
  wireguard_server: Layers,
  interface_address: Bridge,
  namespace_address: Layers,
  provider_range: Globe,
}
/** A plan nobody answered for yet is not green: only an owner's recorded answer is. */
const STATE_TONE: Record<IPAMReservation["state"], DotTone> = {
  reserved: "notice",
  handing_off: "warning",
  observed: "running",
  review_required: "warning",
  released: "stopped",
}

/**
 * The reservations, a card each: the block, who it is for, and how its
 * hand-off to that owner stands. A plan for a Docker network or a WireGuard
 * tunnel that is still only reserved opens its owner's own creation form with
 * the block filled in; the rest are read here.
 */
export function IPAMReservations({
  reservations,
  loading,
  canRelease,
  busy,
  onRelease,
}: {
  reservations: IPAMReservation[]
  loading: boolean
  canRelease: boolean
  busy: boolean
  onRelease: (row: IPAMReservation) => void
}) {
  const router = useRouter()
  // The owner and the hand-off each get the width of a phone card below
  // the prefix. Its explanation and menu keep separate control targets.
  const { ref, wide } = useNetworkColumns("sm")
  const held = reservations.filter((row) => row.state !== "released").length
  return (
    <Panel aria-label="Reservations">
      <PanelHeader
        title="Reservations"
        actions={
          reservations.length > 0 && (
            <span className="numeric text-hint text-muted-foreground">
              {held} held
              {reservations.length > held && ` · ${reservations.length - held} released`}
            </span>
          )
        }
      />
      <PanelBody flush>
        {loading ? (
          <ChoiceListSkeleton rows={2} lines={2} band={2} />
        ) : reservations.length === 0 ? (
          <EmptyNote>No planning reservations.</EmptyNote>
        ) : (
          <ChoiceList
            ref={ref}
            aria-label="Planning reservations"
            className={!wide ? "grid auto-rows-fr gap-2 space-y-0 [&>li]:grid" : undefined}
          >
            {reservations.map((row) => {
              const link = reservationLink(row)
              const creates = row.owner === "docker_network" ? "Docker" : "WireGuard"
              const owner = (
                <span className="wrap-anywhere">
                  <span className="font-mono">{row.resource}</span> · {ownerLabel[row.owner]}
                </span>
              )
              const help = (
                <Explain layout="control" label={`About the plan for ${row.resource}`}>
                  {row.detail || "No native configuration has been applied by this reservation."}
                  {row.nativeId && (
                    <span className="mt-1 block font-mono break-all">
                      Observed owner ID: {row.nativeId}
                    </span>
                  )}
                </Explain>
              )
              const verbs: Verb[] = []
              if (link)
                verbs.push({
                  key: "open",
                  label: `Open ${creates} creation`,
                  icon: ArrowRight,
                  run: () => router.push(link),
                })
              if (row.nativeId)
                verbs.push({
                  key: "copy",
                  label: "Copy owner ID",
                  icon: Copy,
                  run: () => void copyText(row.nativeId!, "Owner ID copied"),
                })
              if (canRelease && row.state !== "released")
                verbs.push({
                  key: "release",
                  label: "Release plan",
                  icon: Trash,
                  danger: true,
                  disabled: busy || row.state === "handing_off",
                  run: () => onRelease(row),
                })
              return (
                <ChoiceRow
                  key={row.id}
                  className={!wide ? "h-full" : undefined}
                  leading={
                    <ProductLogo
                      id={OWNER_PRODUCT[row.owner]}
                      fallback={OWNER_GLYPH[row.owner]}
                      className="size-9 rounded-lg max-sm:size-8 [&_img]:size-5 [&_svg]:size-4"
                    />
                  }
                  title={
                    <span className="font-mono wrap-anywhere @max-xl/choice:text-hint">
                      {row.prefix}
                    </span>
                  }
                  wrapTitle
                  verb={link ? `Open ${creates} creation for ${row.resource}` : row.prefix}
                  href={link}
                  disabled={!link}
                  description={wide ? owner : undefined}
                  trailing={
                    wide && (
                      <span className="flex items-center gap-2">
                        <Status tone={STATE_TONE[row.state]} label={reservationState[row.state]} />
                        {help}
                      </span>
                    )
                  }
                  actions={
                    verbs.length > 0 && (
                      <VerbActions dim verbs={verbs} menuLabel={`Actions for ${row.resource}`} />
                    )
                  }
                >
                  {!wide && (
                    <div className="flex min-w-0 flex-col gap-2 text-hint text-muted-foreground">
                      {owner}
                      <span className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                        <Status
                          tone={STATE_TONE[row.state]}
                          label={reservationState[row.state]}
                          className="min-w-0 whitespace-normal"
                        />
                        {help}
                      </span>
                    </div>
                  )}
                </ChoiceRow>
              )
            })}
          </ChoiceList>
        )}
      </PanelBody>
    </Panel>
  )
}

const COVERAGE_TONE: Record<IPAMCoverage["state"], DotTone> = {
  observed: "running",
  unknown: "unknown",
  unreadable: "warning",
}

/**
 * What the planner could and could not read: every source it asked, the
 * state it came back in and the reason, a line each. A source that is
 * "unknown" or "unreadable" is why a free block is only free within readable
 * evidence. It was a framed table, which for the one or two sources a host
 * has was a frame around a single row; what the planner cannot vouch for is
 * behind the tip on the head.
 */
export function IPAMCoverageTable({
  coverage,
  limitations,
  loading,
}: {
  coverage: IPAMCoverage[]
  limitations: string[]
  loading: boolean
}) {
  const gaps = coverage.filter((row) => row.state !== "observed").length
  if (!loading && coverage.length === 0 && limitations.length === 0) return null
  return (
    <Panel aria-label="Coverage">
      <PanelHeader
        title="Coverage"
        count={
          loading || coverage.length === 0
            ? undefined
            : gaps === 0
              ? "every source read"
              : `${gaps} ${gaps === 1 ? "gap" : "gaps"}`
        }
        actions={
          limitations.length > 0 && (
            <Explain label="What the plan cannot vouch for">
              {limitations.map((detail, i) => (
                <p key={i}>{detail}</p>
              ))}
            </Explain>
          )
        }
      />
      <PanelBody flush>
        {loading ? (
          <div aria-hidden className="divide-y divide-hairline">
            {[0, 1].map((i) => (
              <div key={i} className="flex min-h-20 items-center gap-6 sm:min-h-10">
                <Skeleton className="h-3.5 w-28" />
                <Skeleton className="h-3.5 w-20" />
                <Skeleton className="h-3.5 w-64 max-sm:hidden" />
              </div>
            ))}
          </div>
        ) : coverage.length === 0 ? (
          <EmptyNote>No sources reported.</EmptyNote>
        ) : (
          <ul aria-label="Sources" className="@container/sources divide-y divide-hairline">
            {coverage.map((row, i) => (
              <li
                key={i}
                className="grid min-h-20 min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1 py-2 text-body @xl/sources:min-h-10 @xl/sources:grid-cols-[8rem_7rem_minmax(0,1fr)]"
              >
                <span className="font-mono wrap-anywhere">{row.source}</span>
                <Status tone={COVERAGE_TONE[row.state]} label={row.state} className="shrink-0" />
                <span className="min-w-0 wrap-anywhere text-muted-foreground @max-xl/sources:col-span-full @max-xl/sources:text-hint">
                  {row.detail}
                </span>
              </li>
            ))}
          </ul>
        )}
      </PanelBody>
    </Panel>
  )
}
