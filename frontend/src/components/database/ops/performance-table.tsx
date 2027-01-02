"use client"

import { useMemo } from "react"
import Link from "@/components/link"
import { useParams } from "next/navigation"
import { Fact } from "@/components/fact-line"
import { CodeBracket, GridSquare } from "@/components/icons"
import { cn } from "@/lib/utils"
import { bytes, compactCount, relativeTime, sharePercent, timestamp } from "@/lib/format"
import { usePoll } from "@/hooks/use-poll"
import { IdentityHeader } from "@/components/identity-header"
import { Detail, DetailList } from "@/components/detail-list"
import { TABLE_FACTS } from "@/components/database/ops/fact-columns"
import { PageViewsWaiting } from "@/components/page-views"
import { Panel, PanelBody, PanelHeader } from "@/components/panel"
import { SplitBar } from "@/components/rank-list"
import { EmptyNote, EmptyState, ErrorState } from "@/components/state"
import { LoadingRows } from "@/components/loading"
import { Status } from "@/components/status-dot"
import { Button } from "@/components/ui/button"
import { TextShimmer } from "@/components/ui/text-shimmer"
import { Tile } from "@/components/tile"
import { VerbMenu, type Verb } from "@/components/verbs"
import { KindGlyph, rowObjectKind } from "@/components/database/data/kinds"
import { EngineMark } from "@/components/database/kit"
import { parseTableSegment } from "@/components/database/ops/performance-address"
import { STORAGE_LIMIT, readTableStats } from "@/components/database/ops/performance-api"
import {
  DetailFrame,
  DetailGate,
  DetailTabs,
  useDetailTab,
  type DetailView,
} from "@/components/database/ops/performance-detail"
import { TABLE_PARTS, tableStatsKey } from "@/components/database/ops/performance-lists"
import {
  MaintenanceList,
  MaintenanceUnread,
  useMaintenance,
} from "@/components/database/ops/performance-maintenance"
import { NoFigure, ObjectName } from "@/components/database/ops/performance-parts"
import {
  compressionRatio,
  counted,
  deadShare,
  lastRun,
  needsVacuum,
  neverAnalysed,
  qualified,
  seqShare,
  tableColumns,
  type TableColumn,
} from "@/components/database/ops/performance-storage"
import { Fig } from "@/components/database/ops/performance-words"
import type { DbTableStat } from "@/components/database/ops/performance-types"
import { useDatabase } from "@/components/database/shell/database-context"
import { capitalize } from "@/components/database/kit/figures"

type Tab = "figures" | "maintenance"

/**
 * One table, as a place of its own: `/databases/<id>/performance/tables/<schema>.<name>`.
 *
 * It was a sheet over the Tables view: every figure the engine keeps about
 * it, the ways into its rows and its definition, and its maintenance — each
 * action with the engine's own sentence about what it does and what it
 * locks. Back returns to the same schema when it still exists.
 */
export function TablePage() {
  const { engine } = useDatabase()
  const params = useParams<{ name: string }>()
  const named = parseTableSegment(params.name ?? "")
  return (
    <DetailGate has={engine.kind === "sql" && engine.can("tableStats")} thing="a table's figures">
      <Table key={params.name} named={named} />
    </DetailGate>
  )
}

function Table({ named }: { named: { schema: string; name: string } | null }) {
  const { id, conn, engine, href, goto, param } = useDatabase()
  const stats = usePoll((signal) => readTableStats(id, signal), 60_000, [id], {
    key: tableStatsKey(id),
    retainOnChange: true,
  })
  const maintenance = useMaintenance(stats)
  const all = stats.data?.tables
  const every = useMemo(() => tableColumns(all ?? []), [all])
  const table = named
    ? all?.find((entry) => entry.schema === named.schema && entry.table === named.name)
    : undefined
  const schemas = useMemo(() => new Set((all ?? []).map((entry) => entry.schema)), [all])
  // Return to the same schema when the server still has it.
  const asked = param("scope")
  const scope = asked && schemas.has(asked) ? asked : ""
  const whole = useMemo(
    () => (all ?? []).reduce((sum, entry) => sum + Math.max(entry.totalBytes, 0), 0),
    [all],
  )

  const verbs = table ? maintenance.forTarget({ schema: table.schema, table: table.table }) : []
  const housekept = every.has("vacuum") || every.has("analyze")
  const maintained = verbs.length > 0
  const views = useMemo<DetailView<Tab>[]>(
    () => [
      { key: "figures", label: "Figures" },
      ...(housekept || maintained ? [{ key: "maintenance" as const, label: "Maintenance" }] : []),
    ],
    [housekept, maintained],
  )
  const [tab, setTab] = useDetailTab(views)
  const current = named ? qualified(named.schema, named.name) : null
  const objects = engine.nouns.objects
  const back = {
    href: href("performance", { view: "tables", scope: scope || null }),
    label: capitalize(objects),
  }
  const head = {
    title: `${conn.name} · ${current ?? engine.nouns.object}`,
    back,
    noun: engine.nouns.object,
  }
  if (!table) {
    return (
      <DetailFrame
        head={head}
        identity={
          named && !stats.data && !stats.error ? (
            // The loaded line's form, with the room its command and its menu take
            // on a phone: a long name steps down beside them, and steps down before
            // they are known too, so nothing under it moves when it is read.
            <IdentityHeader
              loading
              logo={<TableTile />}
              title={<ObjectName plain schema={named.schema || undefined} name={named.name} />}
              state={<TextShimmer className="text-xs">Reading its figures…</TextShimmer>}
              command
              menu={<span aria-hidden className="size-[32px] sm:hidden" />}
            />
          ) : undefined
        }
      >
        {/* A refusal or a dropped table must not take Stop away from a running command. */}
        {maintenance.dialogs}
        {named && !stats.data && !stats.error ? (
          // The table's figures decide whether Maintenance exists at all.
          <PageViewsWaiting className="min-h-0 flex-1">
            <LoadingRows />
          </PageViewsWaiting>
        ) : stats.error && !stats.data ? (
          <ErrorState what={`the ${objects}`} error={stats.error} onRetry={stats.refresh} />
        ) : stats.data && !stats.data.supported ? (
          <EmptyState
            mark={<EngineMark engine={engine} size="md" />}
            title={`The ${engine.nouns.object} statistics cannot be read`}
            description={stats.data.reason}
          />
        ) : (
          <EmptyState
            mark={<EngineMark engine={engine} size="md" />}
            title={
              named
                ? `This database holds no ${engine.nouns.object} named ${qualified(named.schema, named.name)}`
                : `That is not a ${engine.nouns.object}'s address`
            }
            description={
              stats.data?.truncated
                ? `It may have been dropped or renamed, or be smaller than the ${STORAGE_LIMIT} largest this page reads.`
                : "It may have been dropped or renamed since the link was made."
            }
            action={
              <Button size="sm" variant="outline" asChild>
                <Link href={back.href}>Back to {back.label.toLowerCase()}</Link>
              </Button>
            }
          />
        )}
      </DetailFrame>
    )
  }

  const due = needsVacuum(table)
  const unanalysed = neverAnalysed(table, every)
  const vacuumed = lastRun(table.lastVacuum, table.lastAutovacuum)
  const menu: Verb[] = [
    ...(engine.has("schema")
      ? [
          {
            key: "schema",
            label: "Open in Schema",
            icon: CodeBracket,
            run: () => goto("schema", { schema: table.schema, table: table.table }),
          },
        ]
      : []),
    ...maintenance.verbsFor({ schema: table.schema, table: table.table }),
  ]

  return (
    <DetailFrame
      head={head}
      identity={
        <IdentityHeader
          label={`About ${qualified(table.schema, table.table)}`}
          className="animate-rise"
          logo={<TableTile kind={table.kind} />}
          title={<ObjectName plain schema={table.schema || undefined} name={table.table} />}
          state={
            due ? (
              <Status tone="warning" label="a vacuum is due" />
            ) : unanalysed ? (
              <Status tone="warning" label="never analysed" />
            ) : (
              <span className="text-xs">&nbsp;</span>
            )
          }
          facts={
            <>
              <Fact>
                <Fig>{bytes(table.totalBytes)}</Fig>
                {whole > 0 && ` · ${sharePercent(table.totalBytes / whole)} of the database`}
              </Fact>
              <Fact className="numeric">
                {table.rows < 0
                  ? "rows not counted"
                  : `${compactCount(table.rows, { exactBelow: 10_000 })} rows`}
              </Fact>
              {table.engine && <Fact className="font-id">{table.engine}</Fact>}
              {table.kind && table.kind !== "table" && <Fact>{table.kind}</Fact>}
              {every.has("vacuum") && (
                <Fact title={vacuumed ? timestamp(vacuumed.at) : undefined}>
                  {vacuumed ? `vacuumed ${relativeTime(vacuumed.at)}` : "never vacuumed"}
                </Fact>
              )}
            </>
          }
          command={
            <Button size="sm" asChild>
              <Link
                href={href("data", { schema: table.schema, table: table.table })}
                aria-label={`Open in Data: ${qualified(table.schema, table.table)}`}
                title={`Open in Data: ${qualified(table.schema, table.table)}`}
              >
                <GridSquare />
                <span>
                  <span className="max-sm:sr-only">Open in </span>Data
                </span>
              </Link>
            </Button>
          }
          menu={
            menu.length > 0 && (
              <VerbMenu verbs={menu} label={`More for ${qualified(table.schema, table.table)}`} />
            )
          }
        />
      }
    >
      {maintenance.dialogs}

      <DetailTabs
        label={`Views of ${qualified(table.schema, table.table)}`}
        views={views}
        tab={tab}
        onTab={setTab}
      >
        {tab === "figures" ? (
          <Figures table={table} columns={every} />
        ) : (
          <div className="space-y-8">
            <MaintenanceUnread maintenance={maintenance} />
            {housekept && <Housekeeping table={table} columns={every} />}
            {verbs.length > 0 && (
              <Panel aria-label="Maintenance">
                <PanelHeader title="Run" />
                <PanelBody flush>
                  <MaintenanceList
                    verbs={verbs}
                    maintenance={maintenance}
                    on={qualified(table.schema, table.table)}
                  />
                </PanelBody>
              </Panel>
            )}
            {!housekept && verbs.length === 0 && (
              <EmptyNote>This engine offers no maintenance for it.</EmptyNote>
            )}
          </div>
        )}
      </DetailTabs>
    </DetailFrame>
  )
}

/** A table's mark: what kind of thing it is, in its hue, on the identity line's tile. */
function TableTile({ kind }: { kind?: string }) {
  return (
    <Tile aria-hidden>
      <KindGlyph kind={rowObjectKind(kind)} className="size-5" />
    </Tile>
  )
}

const figure = (value: number | undefined) =>
  counted(value) === undefined ? <NoFigure /> : (value as number).toLocaleString()

/**
 * What the engine keeps about the table: what its bytes are, as one strip
 * and the figures under it, its rows, and how it is read. A figure the engine
 * does not keep is left out, never drawn as a zero.
 */
function Figures({ table, columns }: { table: DbTableStat; columns: ReadonlySet<TableColumn> }) {
  const parts = TABLE_PARTS.map((part) => ({ ...part, bytes: Math.max(table[part.key], 0) }))
  const ratio = compressionRatio(table)
  const dead = counted(table.deadRows)
  const deadOf = deadShare(table)
  const seq = seqShare(table)
  const rowsKept = columns.has("dead") || counted(table.inserts) !== undefined
  return (
    <div className="grid gap-x-10 gap-y-8 lg:grid-cols-2 [&>*]:min-w-0" data-slot="table-figures">
      <Panel aria-label="Size" className="lg:col-span-2">
        <PanelHeader
          title="Size"
          actions={<span className="numeric text-hint">{bytes(table.totalBytes)}</span>}
        />
        <PanelBody className="space-y-3">
          <SplitBar
            label={parts.map((part) => `${part.label} ${bytes(part.bytes)}`).join(", ")}
            parts={parts.map((part) => ({ key: part.key, count: part.bytes, color: part.color }))}
          />
          <p className="flex min-w-0 flex-wrap items-center gap-x-6 gap-y-1 text-body">
            {parts
              .filter((part) => part.key !== "toastBytes" || part.bytes > 0)
              .map((part) => (
                <span key={part.key} className="flex items-center gap-2">
                  <span
                    aria-hidden
                    className="size-2 rounded-full"
                    style={{ background: part.color }}
                  />
                  <span className="text-muted-foreground">{part.label}</span>
                  <span className="numeric font-medium">{bytes(part.bytes)}</span>
                </span>
              ))}
          </p>
          {(counted(table.bloatBytes) !== undefined ||
            ratio !== undefined ||
            table.parts !== undefined) && (
            <DetailList className={TABLE_FACTS}>
              {counted(table.bloatBytes) !== undefined && (
                <Detail label="Unused, estimated">{bytes(table.bloatBytes)}</Detail>
              )}
              {ratio !== undefined && (
                <Detail label="Before compression">
                  {bytes(table.uncompressedBytes ?? 0)} · {ratio.toFixed(1)}× smaller on disk
                </Detail>
              )}
              {table.parts !== undefined && (
                <Detail label="Parts">{table.parts.toLocaleString()}</Detail>
              )}
            </DetailList>
          )}
        </PanelBody>
      </Panel>

      {rowsKept && (
        <Panel aria-label="Rows">
          <PanelHeader
            title="Rows"
            actions={
              <span className="numeric text-hint">
                {table.rows < 0 ? "not counted" : table.rows.toLocaleString()}
              </span>
            }
          />
          <PanelBody>
            <DetailList className={TABLE_FACTS}>
              {columns.has("dead") && (
                <Detail label="Dead">
                  {dead === undefined ? (
                    <NoFigure />
                  ) : (
                    <span className={cn("numeric", needsVacuum(table) && "text-warning")}>
                      {dead.toLocaleString()}
                      {dead > 0 && deadOf !== undefined && (
                        <span className="text-muted-foreground"> · {sharePercent(deadOf)}</span>
                      )}
                    </span>
                  )}
                </Detail>
              )}
              {counted(table.modsSinceAnalyze) !== undefined && (
                <Detail label="Changed since analysed">{figure(table.modsSinceAnalyze)}</Detail>
              )}
              {counted(table.inserts) !== undefined && (
                <Detail label="Inserted">{figure(table.inserts)}</Detail>
              )}
              {counted(table.updates) !== undefined && (
                <Detail label="Updated">{figure(table.updates)}</Detail>
              )}
              {counted(table.deletes) !== undefined && (
                <Detail label="Deleted">{figure(table.deletes)}</Detail>
              )}
            </DetailList>
          </PanelBody>
        </Panel>
      )}

      {columns.has("scans") && (
        <Panel aria-label="How it is read">
          <PanelHeader
            title="How it is read"
            actions={
              seq !== undefined && (
                <span className="numeric text-hint">{sharePercent(seq)} sequential</span>
              )
            }
          />
          <PanelBody>
            <DetailList className={TABLE_FACTS}>
              <Detail label="Sequential scans">
                {figure(table.seqScans)}
                {counted(table.seqRowsRead) !== undefined && (
                  <span className="text-muted-foreground">
                    {" "}
                    · {compactCount(table.seqRowsRead, { exactBelow: 10_000 })} rows read
                  </span>
                )}
              </Detail>
              <Detail label="Index scans">
                {figure(table.indexScans)}
                {counted(table.indexRowsRead) !== undefined && (
                  <span className="text-muted-foreground">
                    {" "}
                    · {compactCount(table.indexRowsRead, { exactBelow: 10_000 })} rows read
                  </span>
                )}
              </Detail>
            </DetailList>
          </PanelBody>
        </Panel>
      )}
    </div>
  )
}

/** When the table was last vacuumed and analysed, by hand and by the engine itself. */
function Housekeeping({
  table,
  columns,
}: {
  table: DbTableStat
  columns: ReadonlySet<TableColumn>
}) {
  const when = (at: string | undefined) =>
    at ? (
      <span title={timestamp(at)}>{relativeTime(at)}</span>
    ) : (
      <span className="text-muted-foreground">never</span>
    )
  return (
    <Panel aria-label="Housekeeping">
      <PanelHeader title="Housekeeping" />
      <PanelBody>
        <DetailList className={TABLE_FACTS}>
          {columns.has("vacuum") && (
            <>
              <Detail label="Vacuumed by hand">{when(table.lastVacuum)}</Detail>
              <Detail label="Vacuumed by the engine">{when(table.lastAutovacuum)}</Detail>
            </>
          )}
          {columns.has("analyze") && (
            <>
              <Detail label="Analysed by hand">{when(table.lastAnalyze)}</Detail>
              <Detail label="Analysed by the engine">{when(table.lastAutoanalyze)}</Detail>
            </>
          )}
        </DetailList>
      </PanelBody>
    </Panel>
  )
}
