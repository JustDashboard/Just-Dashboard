"use client"

import { Explain } from "@/components/explain"
import { Bridge, Globe, Hash, Layers, Plus, Trash, type Icon } from "@/components/icons"

import { Panel, PanelBody, PanelHeader } from "@/components/panel"
import { ProductGlyph, ProductLogos } from "@/components/product-logo"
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

/**
 * The pools, a card each: how many blocks are free of how many, then the
 * blocks the planner holds, the blocks native owners were seen holding and
 * the two joined, with who holds space in it as logos. A table of six exact
 * counts stood here, and the reader turned them into "how full is it" by
 * hand; the card leads with that answer, and the counts are still the exact
 * ones the server returned.
 */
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
  /** The prefix preview, between the title and the bands. */
  children?: React.ReactNode
  onCreate: () => void
  onRetire: (pool: IPAMPool) => void
}) {
  const pools = view?.pools ?? []
  const active = pools.filter((pool) => !pool.retiredAt).length
  return (
    <Panel plain aria-label="Pools">
      <PanelHeader
        title="Pools"
        count={
          pools.length > 0
            ? `${active}${pools.length > active ? ` · ${pools.length - active} retired` : ""}`
            : undefined
        }
        actions={
          <span className="flex items-center gap-3">
            <Explain label="How the blocks are counted" layout="control">
              Counts are exact. A block both planned and observed is counted once as unavailable.
              Free blocks are free within readable evidence; coverage gaps can hide additional
              allocations.
            </Explain>
            {canCreate && (loading || pools.length > 0) && (
              <Button size="sm" variant="outline" onClick={onCreate}>
                <Plus className="size-3.5" />
                New pool
              </Button>
            )}
          </span>
        }
      />
      <PanelBody className="space-y-5">
        {children}
        {loading ? (
          <div aria-hidden className="grid gap-4 lg:grid-cols-2">
            {[0, 1].map((i) => (
              <Skeleton key={i} className="h-25.5 rounded-xl" />
            ))}
          </div>
        ) : pools.length === 0 ? (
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
          <ul
            aria-label="Address pools"
            // A grid only from two pools up: one pool at half width left the
            // other half empty.
            className={cn("grid gap-4", pools.length > 1 && "lg:grid-cols-2")}
          >
            {pools.map((pool) => (
              <li key={pool.id} className="min-w-0 rounded-xl border px-4 py-3">
                <PoolCard
                  pool={pool}
                  view={view!}
                  canRetire={canRetire}
                  busy={busy}
                  onRetire={onRetire}
                />
              </li>
            ))}
          </ul>
        )}
      </PanelBody>
    </Panel>
  )
}

/** The estimate has a line of its own so its warning cannot be clipped by the counts. */
function PoolCard({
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
      <span className="max-sm:hidden">{BigInt(value) === BigInt(1) ? " block" : " blocks"}</span>
    </>
  )
  return (
    <section
      data-slot="pool"
      aria-label={`${pool.name}, ${pool.prefix}`}
      className="min-h-19 min-w-0 space-y-1"
    >
      <div className="flex h-7 min-w-0 items-center gap-3">
        <h3 className="flex min-w-0 flex-1 items-baseline gap-2 text-body font-medium">
          <span className="truncate">{pool.name}</span>
          <span className="truncate font-mono text-hint font-normal text-muted-foreground">
            {pool.prefix} → /{pool.allocationBits}
          </span>
        </h3>
        <span className="flex shrink-0 items-center gap-2 text-hint text-muted-foreground">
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
        </span>
      </div>
      {use && !pool.retiredAt && <PoolEstimate use={use} unknown={unknown} />}
      <p className="numeric flex h-5 min-w-0 items-center gap-3 text-hint text-muted-foreground">
        {use ? (
          <>
            <span className="min-w-0 truncate">
              <span title="Held by reservations">{blocks(use.reservedBlocks)} planned</span>
              {" · "}
              <span title="Seen on native owners">{blocks(use.observedBlocks)} observed</span>
              {" · "}
              <span title="Planned and observed, a block both hold counted once">
                {exact(use.unavailableBlocks)} unavailable
              </span>
            </span>
            {owners.length > 0 && <Owners owners={owners} />}
          </>
        ) : (
          <span>Blocks unknown</span>
        )}
      </p>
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
      className="flex shrink-0 items-center gap-1.5"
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
