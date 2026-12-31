"use client"

import { InOut } from "@/components/in-out"
import { useState } from "react"
import { External } from "@/components/icons"
import type { TailscalePeer } from "@/lib/types"
import { cn } from "@/lib/utils"
import { useColumnWidth } from "@/hooks/use-column-width"
import { BREAKPOINTS } from "@/lib/breakpoints"
import { ChoiceList, ChoiceRow } from "@/components/choice-row"
import { SearchInput } from "@/components/search-input"
import { Panel, PanelBody, PanelHeader } from "@/components/panel"
import { ProductLogo, ProductLogos } from "@/components/product-logo"
import { EmptyNote, EmptyState } from "@/components/state"
import { Status } from "@/components/status-dot"
import { ChipCount, ChipStrip, FilterChip } from "@/components/chips"
import { Tag } from "@/components/tag"
import { Button } from "@/components/ui/button"
import {
  filterMachines,
  machineReach,
  machineState,
  osProduct,
  type MachineFilter,
} from "./tunnel-reading"

/** All cards in a list share one measurement, including Headscale's nodes. */
export function useMachineLayout() {
  const [ref, width] = useColumnWidth<HTMLElement>()
  return { ref, wide: width >= BREAKPOINTS.md }
}

/** A search is worth its row once the list is longer than a screen of cards. */
const SEARCH_FROM = 9

/**
 * One machine as a card of one height: its mark, its name over a mono line,
 * its readings in columns that line up down the list, and its state last.
 * It has no page to open, so it is the card without the pointer and the
 * control (`ChoiceRow disabled`), not a row dressed as a link.
 *
 * On a narrow screen the readings take a second line of the card, on every
 * card alike, where a table scrolled sideways for them.
 */
export function MachineRow({
  wide,
  logo,
  name,
  tags,
  line,
  readings,
  narrow,
  state,
}: {
  wide: boolean
  logo: React.ReactNode
  name: string
  tags?: React.ReactNode
  line: React.ReactNode
  /** The columns between the name and the state, each of a fixed width. */
  readings: { key: string; className: string; node: React.ReactNode }[]
  /** The second line of a narrow card, where the columns side by side would be cut short. */
  narrow?: React.ReactNode
  state: React.ReactNode
}) {
  return (
    <ChoiceRow
      disabled
      verb={name}
      leading={logo}
      title={
        <span className="flex min-w-0 items-center gap-2">
          <span className="truncate">{name}</span>
          {tags}
        </span>
      }
      description={line}
      trailing={
        <>
          {wide &&
            readings.map((reading) => (
              <span
                key={reading.key}
                className={cn("min-w-0 shrink-0 truncate text-xs", reading.className)}
              >
                {reading.node}
              </span>
            ))}
          <span className={cn("flex shrink-0", wide && "w-36")}>{state}</span>
        </>
      }
    >
      {!wide && (
        // One line box whatever is on it: a mono address beside the UI face
        // made its card a pixel taller than a card that says "not reached".
        <p className="flex h-4 min-w-0 items-center gap-x-3 overflow-hidden text-xs leading-4">
          {narrow ??
            readings.map((reading) => (
              <span key={reading.key} className="min-w-0 truncate">
                {reading.node}
              </span>
            ))}
        </p>
      )}
    </ChoiceRow>
  )
}

/**
 * Every other machine on the tailnet, with how this server reaches it. The
 * list's count and its chips say what the page's "4 / 6" tile said; a tailnet
 * longer than a screen gets a search.
 */
export function TailnetMachines({
  machines,
  controlServer,
}: {
  machines: TailscalePeer[]
  controlServer: "tailscale" | "self-hosted"
}) {
  const { ref, wide } = useMachineLayout()
  const [filter, setFilter] = useState<MachineFilter>("all")
  const [query, setQuery] = useState("")
  const online = machines.filter((m) => m.online).length
  const shown = filterMachines(machines, filter, query)
  const chips: { key: MachineFilter; label: string; count: number }[] = [
    { key: "all", label: "All", count: machines.length },
    { key: "online", label: "Online", count: online },
    { key: "offline", label: "Offline", count: machines.length - online },
  ]
  return (
    <Panel ref={ref} plain>
      <PanelHeader
        title="Machines"
        actions={
          <span className="numeric text-hint text-muted-foreground">
            {shown.length === machines.length
              ? machines.length
              : `${shown.length} of ${machines.length}`}
          </span>
        }
      />
      <PanelBody className="flex flex-col gap-3">
        {machines.length === 0 ? (
          <EmptyState
            title="No other machine on this tailnet"
            mark={<ProductLogos ids={["apple", "windows", "linux"]} />}
            description="A machine appears here once Tailscale is signed in on it with the same account."
            action={
              controlServer === "tailscale" ? (
                <Button size="sm" variant="outline" asChild>
                  <a href="https://tailscale.com/download" target="_blank" rel="noreferrer">
                    <External className="size-4" />
                    tailscale.com/download
                  </a>
                </Button>
              ) : undefined
            }
          />
        ) : (
          <>
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              {machines.length >= SEARCH_FROM && (
                <SearchInput
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder="Name, address or account"
                  aria-label="Search the machines"
                />
              )}
              <ChipStrip aria-label="Machines shown">
                {chips
                  .filter((chip) => chip.key === "all" || chip.count > 0)
                  .map((chip) => (
                    <FilterChip
                      key={chip.key}
                      selected={filter === chip.key}
                      onClick={() => setFilter(chip.key)}
                    >
                      {chip.label}
                      <ChipCount>{chip.count}</ChipCount>
                    </FilterChip>
                  ))}
              </ChipStrip>
            </div>
            {shown.length === 0 ? (
              <EmptyNote>No machine matches.</EmptyNote>
            ) : (
              <ChoiceList aria-label="Tailnet machines">
                {shown.map((machine) => (
                  <Machine key={machine.id} machine={machine} wide={wide} />
                ))}
              </ChoiceList>
            )}
          </>
        )}
      </PanelBody>
    </Panel>
  )
}

function Machine({ machine: p, wide }: { machine: TailscalePeer; wide: boolean }) {
  const state = machineState(p)
  const reach = machineReach(p)
  const moved = p.rxBytes > 0 || p.txBytes > 0
  return (
    <MachineRow
      wide={wide}
      logo={<ProductLogo id={osProduct(p.os)} size="sm" />}
      name={p.hostName}
      tags={
        <>
          {p.exitNodeOption && <Tag>exit node</Tag>}
          {p.exitNode && <Tag tone="warning">in use</Tag>}
        </>
      }
      line={
        <>
          <span className="font-mono">{p.tailscaleIps[0] ?? "no address"}</span>
          {" · "}
          {p.userLoginName ?? p.os}
          {p.primaryRoutes?.length ? (
            <>
              {" · routes "}
              <span className="font-mono">{p.primaryRoutes.join(", ")}</span>
            </>
          ) : null}
        </>
      }
      readings={[
        {
          key: "reached",
          className: "w-48",
          node: (
            <span className={cn(!p.direct && "text-muted-foreground")}>
              {reach.word}
              {reach.detail && (
                <span className="font-mono text-muted-foreground"> {reach.detail}</span>
              )}
            </span>
          ),
        },
        {
          key: "moved",
          className: "w-40",
          node: moved ? (
            <InOut rx={p.rxBytes} tx={p.txBytes} unit="bytes" className="text-body" />
          ) : (
            <span className="text-muted-foreground">nothing moved</span>
          ),
        },
      ]}
      state={<Status tone={state.tone} label={state.label} live={state.live} />}
    />
  )
}
