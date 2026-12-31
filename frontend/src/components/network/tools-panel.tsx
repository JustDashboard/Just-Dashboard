"use client"

import { useState } from "react"
import Link from "@/components/link"
import { useSearchParams } from "next/navigation"
import { ListUnordered, Wrench } from "@/components/icons"
import { cn } from "@/lib/utils"
import { PageContext } from "@/components/page"
import { SearchInput } from "@/components/search-input"
import { Pane, PaneHeader } from "@/components/panel"
import { PaneBar, paneShown, type PaneStop } from "@/components/phone-panes"
import { rowChosen } from "@/components/row-list"
import { WireHost } from "@/components/wire/wire"
import { Button } from "@/components/ui/button"
import { useAuth } from "@/hooks/use-auth"
import { useViewTab } from "@/hooks/use-view-tab"
import { PATH_HINT, PathTool } from "./tools/path-tool"
import { SUBNET_HINT, SubnetTool } from "./tools/subnet-panel"
import { TOOL_GROUPS } from "./tools/tool-defs"
import { hasToolInputs, PATH_TOOL, selectToolHref } from "./tools/tool-links"
import { GROUP_HUE, ToolMark } from "./tools/tool-marks"
import { ToolPanel } from "./tools/tool-panel"

const probes = TOOL_GROUPS.flatMap((group) => group.tools)

/**
 * The rail: every probe in its group, with Connection path among the
 * Reachability tools, after the route lookup it extends. It is not a probe
 * (`POST /network/investigate` rather than `/network/probe`), so it has a
 * pane of its own rather than a definition in `TOOL_GROUPS`.
 */
type RailEntry = { key: string; label: string; hint: string }
const RAIL = TOOL_GROUPS.map((group, index) => ({
  title: group.title,
  hue: GROUP_HUE[index],
  tools: group.tools.flatMap((tool): RailEntry[] =>
    tool.key === "route"
      ? [tool, { key: PATH_TOOL, label: "Connection path", hint: PATH_HINT }]
      : [tool],
  ),
}))
const DIAGNOSTICS = RAIL.reduce((sum, group) => sum + group.tools.length, 0)
const KNOWN = new Set([...RAIL.flatMap((group) => group.tools.map((tool) => tool.key)), "subnet"])

/** A phone's two panes: the tool in use, and the catalogue to pick another. */
type ToolsPane = "tool" | "catalogue"
const TOOLS_STOPS: PaneStop<ToolsPane>[] = [
  { key: "tool", label: "Tool", icon: <Wrench /> },
  { key: "catalogue", label: "Every tool", icon: <ListUnordered /> },
]

/**
 * The diagnostics workbench, drawn as the Git workspace is: one frame held to
 * the window, a strip across its top saying where every probe is sent from
 * with Saved runs as a quiet link at its end, the rail of tools and the
 * chosen tool's pane beside it. Each tool is scanned by its mark, in its
 * group's hue. Hidden tools stay mounted so their drafts, results and
 * requests in flight survive a switch.
 */
export function ToolsPanel() {
  const { can } = useAuth()
  const admin = can("system.admin")
  // Search can open a tool from inside the catalogue, even the current
  // tool. Only the catalogue carries a tab, so Back can return to it.
  const [pane, setPane] = useViewTab(TOOLS_STOPS)
  const params = new URLSearchParams(useSearchParams())
  // Connection path seeds its draft from the query. Opening the catalogue
  // must leave a destination the reader has since edited alone.
  params.delete("tab")
  const requested = params.get("tool")
  const active = !admin ? "subnet" : requested && KNOWN.has(requested) ? requested : "dns"
  const arrival = requested === active && hasToolInputs(params, active) ? params : undefined
  const prefill = arrival && {
    target: arrival.get("target") ?? undefined,
    record: arrival.get("record") ?? undefined,
  }
  const [query, setQuery] = useState("")
  const needle = query.trim().toLowerCase()
  const groups = RAIL.map((group) => ({
    ...group,
    tools: (admin ? group.tools : []).filter((tool) =>
      `${tool.label} ${tool.hint}`.toLowerCase().includes(needle),
    ),
  }))
  const subnetShown = `subnet calculator ${SUBNET_HINT}`.toLowerCase().includes(needle)
  const choose = (key: string) => {
    // A tool is a view of this workbench. Back still returns to the page
    // that sent the reader here, without walking every tool they opened.
    const url = new URL(window.location.href)
    url.searchParams.delete("tab")
    window.history.replaceState(null, "", selectToolHref(url, key))
  }

  return (
    <>
      <PageContext title="Tools" />
      {/* One working surface: the strip, then the rail and the pane with a
          hairline between them. Below `md` it shows one pane at a time, with
          the switcher under the strip. */}
      <div
        data-slot="security-tools"
        className="@container/tools flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-card"
      >
        <PaneHeader className="h-auto min-h-12 gap-3 px-3 py-1.5 @max-3xs/tools:grid @max-3xs/tools:compact-toolbar @max-3xs/tools:grid-cols-start-main-end @max-3xs/tools:gap-x-2 @max-3xs/tools:gap-y-0">
          <WireHost size="sm" className="@max-3xs/tools:[&>span]:size-9" />
          <div className="min-w-0 flex-1 @max-3xs/tools:contents">
            <p className="truncate text-body font-semibold">Tools</p>
            {/* Where every probe is sent from is what its answer can and
                cannot say: an open port seen from here is not one the
                internet can reach. */}
            <p className="truncate text-micro text-muted-foreground @max-3xs/tools:col-span-full @max-3xs/tools:row-start-2 @max-3xs/tools:text-balance @max-3xs/tools:whitespace-normal">
              {active === "subnet"
                ? "calculated in this browser"
                : `sent from this server · ${DIAGNOSTICS} diagnostics`}
            </p>
          </div>
          {admin && (
            <Button asChild size="xs" variant="ghost" className="text-muted-foreground">
              <Link href="/network/runs">Saved runs</Link>
            </Button>
          )}
          {/* A phone has this as a stop on the switcher, and a reader has one
              tool. */}
          {admin && (
            <Button
              size="xs"
              variant="ghost"
              className="text-muted-foreground max-md:hidden"
              onClick={() => {
                setQuery("")
                document.querySelector<HTMLInputElement>('[aria-label="Filter tools"]')?.focus()
              }}
            >
              Every tool
            </Button>
          )}
        </PaneHeader>
        {/* Why a reader's rail holds one tool, inside the frame so the
            workbench still has the whole window. */}
        {!admin && (
          <p className="shrink-0 px-3 py-2 text-hint text-muted-foreground">
            <span className="font-medium text-foreground">
              Server diagnostics need an administrator
            </span>
          </p>
        )}
        {/* At md the catalogue already leaves the switcher. Keep it beside
            the tool there too, or it takes the entire pane after rotation. */}
        <div className="flex min-h-0 min-w-0 flex-1 flex-col md:grid md:grid-cols-[14rem_minmax(0,1fr)] lg:grid-cols-[17rem_minmax(0,1fr)]">
          <Pane
            flush
            className={cn(
              "border-hairline max-md:flex-1 md:border-r",
              paneShown(pane === "catalogue", "md"),
            )}
          >
            <div className={cn("shrink-0 p-3 pb-1", !admin && "hidden")}>
              <SearchInput
                dense
                aria-label="Filter tools"
                placeholder="Find a diagnostic"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                containerClassName="sm:w-full"
              />
            </div>
            <nav aria-label="Diagnostics" className="min-h-0 space-y-4 overflow-y-auto p-3 pt-2">
              {groups.map(
                (group) =>
                  group.tools.length > 0 && (
                    <div
                      key={group.title}
                      role="group"
                      aria-label={group.title}
                      className="space-y-1.5"
                    >
                      <div className="flex items-center justify-between px-1">
                        <p className="eyebrow">{group.title}</p>
                        <span className="numeric text-micro text-muted-foreground">
                          {group.tools.length}
                        </span>
                      </div>
                      <div className="space-y-1">
                        {group.tools.map((tool) => (
                          <RailRow
                            key={tool.key}
                            tool={tool.key}
                            label={tool.label}
                            hue={group.hue}
                            selected={active === tool.key}
                            onChoose={() => choose(tool.key)}
                          />
                        ))}
                      </div>
                    </div>
                  ),
              )}
              {subnetShown && (
                <div role="group" aria-label="Address planning" className="space-y-1.5">
                  <p className="eyebrow px-1">Address planning</p>
                  <RailRow
                    tool="subnet"
                    label="Subnet calculator"
                    selected={active === "subnet"}
                    onChoose={() => choose("subnet")}
                  />
                </div>
              )}
              {groups.every((group) => group.tools.length === 0) && !subnetShown && (
                <p className="p-2 text-body text-muted-foreground">No matching diagnostics.</p>
              )}
            </nav>
          </Pane>
          <Pane flush className={cn("min-h-0 flex-1", paneShown(pane === "tool", "md"))}>
            <div className="min-h-0 flex-1 overflow-y-auto p-5 sm:p-6 @max-3xs/tools:p-2.5">
              {admin &&
                probes.map((tool) => (
                  <div key={tool.key} data-tool={tool.key} hidden={active !== tool.key}>
                    <ToolPanel
                      def={tool}
                      hue={RAIL.find((g) => g.tools.some((t) => t.key === tool.key))?.hue}
                      prefill={active === tool.key ? prefill : undefined}
                      active={active === tool.key}
                    />
                  </div>
                ))}
              {admin && (
                <div data-tool={PATH_TOOL} hidden={active !== PATH_TOOL}>
                  <PathTool
                    arrival={active === PATH_TOOL ? arrival : undefined}
                    active={active === PATH_TOOL}
                    hue={RAIL[0].hue}
                  />
                </div>
              )}
              <div data-tool="subnet" hidden={active !== "subnet"}>
                <SubnetTool />
              </div>
            </div>
          </Pane>
        </div>
        <PaneBar label="Tools" until="md" stops={TOOLS_STOPS} active={pane} onPick={setPane} />
      </div>
    </>
  )
}

/** One tool in the rail: its mark in its group's hue, and its name, which is the button's. */
function RailRow({
  tool,
  label,
  hue,
  selected,
  onChoose,
}: {
  tool: string
  label: string
  hue?: string
  selected: boolean
  onChoose: () => void
}) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      onClick={onChoose}
      className={cn(
        "flex w-full min-w-0 items-center gap-2.5 rounded-lg px-2 py-1.5 text-left focus-ring-inset transition-colors hover:bg-row-hover pointer-coarse:min-h-11",
        selected && rowChosen,
      )}
    >
      <ToolMark tool={tool} hue={hue} />
      <span className="truncate text-body font-medium">{label}</span>
    </button>
  )
}
