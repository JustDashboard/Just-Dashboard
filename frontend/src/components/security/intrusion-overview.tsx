"use client"

import { Bug } from "@/components/icons"
import { cn } from "@/lib/utils"
import type { BlocksView } from "@/lib/types"
import type { useConfirm } from "@/components/confirm-dialog"
import type { Finding, FindingAction } from "@/components/finding-list"
import { NeedsAttention } from "@/components/security/attention"
import { Panel } from "@/components/panel"
import { ProductLogo } from "@/components/product-logo"
import { Section } from "@/components/section"
import { Status } from "@/components/status-dot"
import { Button } from "@/components/ui/button"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { BlocksPanel } from "@/components/security/blocks-panel"
import {
  ENGINE_READS,
  installed,
  type EngineId,
  type EngineStanding,
  type IntrusionFinding,
} from "@/components/security/intrusion-model"

/**
 * The Intrusion page's first view: what is wrong and what fixes it, the three
 * engines in a table, and every address anything refuses.
 *
 * It stands where the picture stood (internet, this server, a tile per
 * engine, two of them "not installed" placeholders), which drew what the
 * table says and asked the reader to read it off a diagram. The findings come
 * first and are only ever things to do; the engines table is three rows
 * whatever is installed, each opening its view or, for an engine that is not
 * on this host, its way to install it; and the merged list is the table the
 * page is opened for.
 */
export function IntrusionOverview({
  findings,
  remedy,
  engines,
  onOpen,
  blocks,
  client,
  admin,
  destroy,
  confirm,
  onChanged,
}: {
  findings: IntrusionFinding[]
  /** What a finding's button does, or nothing where this account may not. */
  remedy: (finding: IntrusionFinding) => FindingAction | undefined
  engines: EngineStanding[]
  onOpen: (engine: EngineId) => void
  blocks: { data?: BlocksView; error?: Error; loading: boolean; refresh: () => void }
  client?: string
  admin: boolean
  destroy: boolean
  confirm: ReturnType<typeof useConfirm>["confirm"]
  onChanged: () => void
}) {
  const listed: Finding[] = findings.map((finding) => ({
    id: finding.id,
    level: finding.level,
    title: finding.title,
    detail: finding.detail,
    action: remedy(finding),
  }))
  return (
    <>
      <NeedsAttention findings={listed} />
      <EnginesTable engines={engines} onOpen={onOpen} />
      <BlocksPanel
        data={blocks.data}
        error={blocks.error}
        loading={blocks.loading}
        onRetry={blocks.refresh}
        client={client}
        admin={admin}
        destroy={destroy}
        confirm={confirm}
        onChanged={onChanged}
      />
    </>
  )
}

/**
 * The three engines, one row each and one height whatever each is doing:
 * what it reads, its state in a word, what it holds now. A row opens the
 * engine's view; an engine that is not installed says so and offers to
 * install it, which opens the same view on its install step.
 */
function EnginesTable({
  engines,
  onOpen,
}: {
  engines: EngineStanding[]
  onOpen: (engine: EngineId) => void
}) {
  return (
    <Section title="Engines">
      <Panel framed>
        <Table aria-label="Engines">
          <TableHeader>
            <TableRow>
              <TableHead className="pl-5">Engine</TableHead>
              <TableHead className="max-sm:hidden">Reads</TableHead>
              {/* On a phone the table is two columns sized by their words: a
                  state landing ("reading" to "not installed" with Install)
                  moved the column. It keeps the widest state's width there. */}
              <TableHead className="max-sm:w-48">State</TableHead>
              <TableHead className="pr-5 max-md:hidden">Holds</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {engines.map((engine) => {
              const absent = installed(engine) === false
              const open = engine.kind !== "closed"
              return (
                <TableRow
                  key={engine.id}
                  data-slot="engine-row"
                  data-engine={engine.id}
                  className={cn(open && "cursor-pointer")}
                  onClick={open ? () => onOpen(engine.id) : undefined}
                >
                  <TableCell className="py-2 pl-5">
                    <span className="flex min-w-0 items-center gap-3">
                      <ProductLogo
                        id={engine.id === "suricata" ? undefined : engine.id}
                        fallback={Bug}
                        className="size-6 rounded-md [&_img]:size-4 [&>svg]:size-3.5"
                      />
                      {open ? (
                        <button
                          type="button"
                          className="truncate rounded-sm font-medium focus-ring"
                          onClick={(event) => {
                            event.stopPropagation()
                            onOpen(engine.id)
                          }}
                        >
                          {engine.name}
                        </button>
                      ) : (
                        <span className="truncate font-medium">{engine.name}</span>
                      )}
                    </span>
                  </TableCell>
                  <TableCell className="py-2 whitespace-nowrap text-muted-foreground max-sm:hidden">
                    {ENGINE_READS[engine.id]}
                  </TableCell>
                  <TableCell className="py-2 whitespace-nowrap">
                    {absent && engine.kind === "absent" ? (
                      <span className="flex items-center gap-3">
                        <Status tone="unknown" label="not installed" />
                        <Button
                          size="xs"
                          variant="outline"
                          onClick={(event) => {
                            event.stopPropagation()
                            onOpen(engine.id)
                          }}
                        >
                          Install
                        </Button>
                      </span>
                    ) : (
                      <Status tone={engine.tone} label={engine.word} />
                    )}
                  </TableCell>
                  <TableCell className="numeric w-full max-w-0 py-2 pr-5 text-muted-foreground max-md:hidden">
                    <span className="block truncate">{engine.count ?? "—"}</span>
                  </TableCell>
                </TableRow>
              )
            })}
          </TableBody>
        </Table>
      </Panel>
    </Section>
  )
}
