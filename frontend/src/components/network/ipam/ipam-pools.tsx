"use client"

import { Explain } from "@/components/explain"
import { Fact, FactLine } from "@/components/fact-line"
import { Bridge, Globe, Hash, Layers, Plus, Trash, type Icon } from "@/components/icons"

import { Panel, PanelBody, PanelHeader } from "@/components/panel"
import { ProductGlyph, ProductLogos } from "@/components/product-logo"
import { RowList } from "@/components/row-list"
import { EmptyState } from "@/components/state"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { VerbMenu } from "@/components/verbs"
import { cn } from "@/lib/utils"
import type { IPAMPool, IPAMUtilization, IPAMView } from "@/lib/network/ipam"
import {
  exact,
  ownerProduct,
  poolOwners,
  poolCoverageUnknown,
} from "@/components/network/ipam/reading"

const OWNER_GLYPH: Record<string, Icon> = {
  interface: Bridge,
  namespace: Layers,
  provider: Globe,
}
const OWNER_WORD: Record<string, string> = {
  docker: "Docker",
  wireguard: "WireGuard",
  tailscale: "Tailscale",
  interface: "an interface",
  namespace: "a namespace",
  provider: "the provider",
  route: "a route",
}

// At the row's own width the estimate and its counts move beneath the
// prefix together, and on the narrowest phone each of the two wraps. A missing
// reading and the loading rows keep the same room.
const POOL_HEIGHT = "min-h-37 @2xs/pools:min-h-29 @2xl/pools:min-h-17"

/** Pool readings are compared down the list. Only the menu is a control. */
export function IPAMPools({
  view,
  loading,
  canCreate,
  canRetire,
  busy,
  children,
  onCreate,
  onRetire,
}: {
  view?: IPAMView
  loading: boolean
  canCreate: boolean
  canRetire: boolean
  busy: boolean
  /** The prefix preview, between the title and the pool readings. */
  children?: React.ReactNode
  onCreate: () => void
  onRetire: (pool: IPAMPool) => void
}) {
  const pools = view?.pools ?? []
  const active = pools.filter((pool) => !pool.retiredAt).length
  return (
    <Panel aria-label="Pools">
      <PanelHeader
        title="Pools"
        count={
          pools.length > 0
            ? `${active} active${pools.length > active ? ` · ${pools.length - active} retired` : ""}`
            : undefined
        }
        actions={
          <Explain label="How the blocks are counted">
            Counts are exact. A block both planned and observed is counted once as unavailable. Free
            blocks are free within readable evidence; coverage gaps can hide additional allocations.
          </Explain>
        }
      />
      <PanelBody flush className="space-y-3">
        {children}
        {!loading && pools.length === 0 ? (
          <EmptyState
            mark={<ProductLogos ids={["docker", "wireguard", "tailscale"]} />}
            title="No pools yet"
            description="A pool is a network set aside for planning, with blocks reserved from it for Docker networks, WireGuard tunnels and the rest."
            action={
              canCreate && (
                <Button size="sm" onClick={onCreate}>
                  <Plus className="size-3.5" />
                  New pool
                </Button>
              )
            }
          />
        ) : (
          <Panel framed>
            <RowList aria-label="Address pools" className="@container/pools grid auto-rows-fr">
              {loading
                ? [0, 1].map((i) => (
                    <li key={i} aria-hidden className={cn(POOL_HEIGHT, "px-5")}>
                      <div className="flex h-full flex-col justify-center gap-2">
                        <Skeleton className="h-3.5 w-36" />
                        <Skeleton className="h-3 w-52 max-w-full" />
                      </div>
                    </li>
                  ))
                : pools.map((pool) => (
                    <li key={pool.id} className={cn(POOL_HEIGHT, "px-5")}>
                      <PoolReading
                        pool={pool}
                        view={view!}
                        canRetire={canRetire}
                        busy={busy}
                        onRetire={onRetire}
                      />
                    </li>
                  ))}
            </RowList>
          </Panel>
        )}
      </PanelBody>
    </Panel>
  )
}

/** The estimate has a line of its own so its warning cannot be clipped by the counts. */
function PoolReading({
  pool,
  view,
  canRetire,
  busy,
  onRetire,
}: {
  pool: IPAMPool
  view: IPAMView
  canRetire: boolean
  busy: boolean
  onRetire: (pool: IPAMPool) => void
}) {
  const use = view.utilization.find((item) => item.poolId === pool.id)
  const owners = poolOwners(pool, view)
  const unknown = poolCoverageUnknown(view, pool.id)
  const blocks = (value: string) => (
    <>
      {exact(value)}
      <span className="@max-4xl/pools:hidden">
        {BigInt(value) === BigInt(1) ? " block" : " blocks"}
      </span>
    </>
  )
  return (
    <section
      data-slot="pool"
      aria-label={`${pool.name}, ${pool.prefix}`}
      className="grid h-full min-w-0 grid-cols-[minmax(0,1fr)_auto] content-center items-center gap-x-3 gap-y-2 py-2.5 @2xl/pools:grid-cols-[minmax(0,1fr)_minmax(0,2fr)_8rem]"
    >
      <h3 className="min-w-0 text-body font-medium wrap-anywhere">
        {pool.name}
        <span className="block font-id text-hint font-normal text-muted-foreground">
          {pool.prefix} → /{pool.allocationBits}
        </span>
      </h3>
      <div className="col-start-2 row-start-1 flex min-w-0 items-center justify-end gap-2 text-hint text-muted-foreground @2xl/pools:col-start-3">
        {use && owners.length > 0 && <Owners owners={owners} />}
        {pool.retiredAt && <span>Retired</span>}
        {canRetire && !pool.retiredAt && (
          <VerbMenu
            label={`Actions for ${pool.name}`}
            verbs={[
              {
                key: "retire",
                label: "Retire",
                icon: Trash,
                danger: true,
                disabled: busy,
                run: () => onRetire(pool),
              },
            ]}
          />
        )}
      </div>
      <div className="numeric col-span-full min-w-0 text-hint text-muted-foreground @2xl/pools:col-span-1 @2xl/pools:col-start-2 @2xl/pools:row-start-1">
        {use ? (
          <>
            {!pool.retiredAt && <PoolEstimate use={use} unknown={unknown} />}
            <FactLine className="wrap-anywhere">
              <Fact title="Held by reservations">{blocks(use.reservedBlocks)} planned</Fact>
              <Fact title="Seen on native owners">{blocks(use.observedBlocks)} observed</Fact>
              <Fact title="Planned and observed, a block both hold counted once">
                {exact(use.unavailableBlocks)} unavailable
              </Fact>
            </FactLine>
          </>
        ) : (
          <span>Blocks unknown</span>
        )}
      </div>
    </section>
  )
}

/** The reservation reviews the same figures as the pool, including any gap. */
export function PoolEstimate({ use, unknown }: { use: IPAMUtilization; unknown: boolean }) {
  return (
    <p className="numeric flex min-h-5 min-w-0 flex-wrap items-center gap-x-2 text-hint text-muted-foreground">
      {unknown && <span className="font-medium text-warning">Coverage unknown</span>}
      <span className="min-w-0 wrap-anywhere">
        <span className="font-medium text-foreground">{exact(use.candidateBlocks)}</span>
        <span> of {exact(use.totalBlocks)}</span> free
      </span>
    </p>
  )
}

/** Who holds space in a pool, as their own marks. */
function Owners({ owners }: { owners: string[] }) {
  const words = owners.map((owner) => OWNER_WORD[owner] ?? owner.replaceAll("_", " "))
  return (
    <span
      role="img"
      aria-label={`Held by ${words.join(", ")}`}
      title={`Held by ${words.join(", ")}`}
      className="flex max-w-20 min-w-0 flex-wrap items-center justify-end gap-1.5"
    >
      {owners.map((owner) => {
        const product = ownerProduct(owner)
        const Glyph = OWNER_GLYPH[owner] ?? Hash
        return product ? (
          <ProductGlyph key={owner} id={product} />
        ) : (
          <Glyph key={owner} aria-hidden className="size-3.5" />
        )
      })}
    </span>
  )
}
