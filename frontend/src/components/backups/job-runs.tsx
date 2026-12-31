"use client"

import { useState } from "react"
import { bytes, calendarDate, clockMinute, plural } from "@/lib/format"
import type { BackupArchiveEncryption, BackupManifest, BackupRun } from "@/lib/types"
import { useBelow } from "@/lib/breakpoints"
import { cn } from "@/lib/utils"
import { useNow } from "@/hooks/use-now"
import {
  ChevronLeft,
  ChevronRight,
  FolderOpen,
  LockClosed,
  Logs,
  Stopwatch,
} from "@/components/icons"
import { FilterChip } from "@/components/chips"
import { CopyAction } from "@/components/copy"
import { Detail, DetailList } from "@/components/detail-list"
import { IconAction } from "@/components/icon-action"
import { Segment } from "@/components/deploy/run-pipeline"
import { Well } from "@/components/panel"
import { ProductLogo } from "@/components/product-logo"
import { ReadingMark } from "@/components/reading-line"
import { SearchInput } from "@/components/search-input"
import { Status } from "@/components/status-dot"
import { Tag } from "@/components/tag"
import { TranscriptRow } from "@/components/transcript-line"
import { TextShimmer } from "@/components/ui/text-shimmer"
import { PickSurface } from "@/components/pick-surface"
import { engineProduct } from "@/components/backups/marks"
import { backupLines, runPage, runTime } from "@/components/backups/run-model"
import { useLogSize } from "@/components/logs/use-log-size"
import { MonoValue } from "@/components/wire/mono-value"

/**
 * Deploy's path, with a segment per recorded attempt. Backups have no step
 * events or percentage to interpolate. Each segment opens its own output.
 * The selected run determines the page, including on Back and direct links.
 */
export function RunHistory({
  runs,
  selectedId,
  phone,
  onSelect,
}: {
  runs: BackupRun[]
  selectedId: number | undefined
  phone: boolean
  onSelect: (id: number) => void
}) {
  // Leave room for the run number beside its status when the sidebar is open.
  const compact = useBelow("xl")
  // Large text needs the same room on any screen: five cards at double size
  // read "Ru…" and "Dec 30, 2026 …".
  const { width, measure: ruler } = useLogSize()
  const few = compact || (width > 0 && width < 56)
  const { start, visible, newer, older } = runPage(runs, selectedId, few ? 3 : 5)
  const failed = runs.filter((run) => run.status === "failed").length
  return (
    <section className="relative min-w-0 space-y-3">
      {ruler}
      <header className="flex min-h-6 items-center justify-between gap-2">
        <h2 className="text-title font-semibold">Runs</h2>
        <div className="flex items-center gap-2 text-hint text-muted-foreground">
          <span className="numeric">
            {plural(runs.length, "run")}
            {failed > 0 && (
              <>
                {" "}
                · <span className="text-destructive">{failed} failed</span>
              </>
            )}
          </span>
          {!phone && (newer || older) && (
            <div className="flex items-center gap-1">
              <IconAction
                size="icon-xs"
                label="Newer runs"
                disabled={!newer}
                onClick={() => onSelect(newer.id)}
              >
                <ChevronLeft />
              </IconAction>
              <span className="numeric">
                {start + 1}–{start + visible.length}
              </span>
              <IconAction
                size="icon-xs"
                label="Older runs"
                disabled={!older}
                onClick={() => onSelect(older.id)}
              >
                <ChevronRight />
              </IconAction>
            </div>
          )}
        </div>
      </header>
      <ol
        aria-label="Runs"
        className={cn(
          "grid min-w-0 gap-2 lg:gap-3",
          !(newer || older)
            ? "lg:auto-cols-fr lg:grid-flow-col"
            : few
              ? "lg:grid-cols-3"
              : "lg:grid-cols-5",
        )}
      >
        {(phone ? runs : visible).map((run) => {
          const selected = !phone && run.id === selectedId
          const encrypted = Boolean(run.manifest?.encryption)
          const when = `${calendarDate(run.startedAt)} ${clockMinute(run.startedAt)}`
          return (
            <li key={run.id} className="min-w-0">
              <PickSurface chosen={selected}>
                <div className="min-w-0 space-y-1 px-3 py-2.5">
                  <div className="mb-2 hidden lg:block">
                    <Segment state={run.status === "success" ? "passed" : run.status} />
                  </div>
                  <div aria-hidden className="flex min-w-0 items-center justify-between gap-1">
                    <span className="numeric min-w-0 truncate text-body font-medium">
                      Run {run.id}
                    </span>
                    <Status
                      state={run.status}
                      tone={run.status === "failed" ? "danger" : undefined}
                    />
                  </div>
                  <time
                    aria-hidden
                    className="numeric block truncate text-hint text-muted-foreground"
                    dateTime={run.startedAt}
                  >
                    {when}
                  </time>
                  <div className="numeric flex min-w-0 justify-between gap-1 text-hint text-muted-foreground">
                    <span className="truncate">
                      {run.imported ? "imported" : run.trigger.replaceAll("_", " ")}
                      {!run.imported && run.duration && ` · ${run.duration}`}
                    </span>
                    <span className="flex shrink-0 items-center gap-1">
                      {encrypted && <LockClosed aria-hidden className="size-3 shrink-0" />}
                      <span data-slot="run-size">{run.sizeBytes ? bytes(run.sizeBytes) : "—"}</span>
                    </span>
                  </div>
                </div>
                <button
                  type="button"
                  data-workspace-item={`run:${run.id}`}
                  data-workspace-name={`Run ${run.id}`}
                  aria-current={selected || undefined}
                  aria-label={`Run ${run.id}, ${run.status}, ${when}${encrypted ? ", encrypted" : ""}`}
                  onClick={() => onSelect(run.id)}
                  className="absolute inset-0 cursor-pointer rounded-choice focus-ring-inset"
                />
              </PickSurface>
            </li>
          )
        })}
      </ol>
    </section>
  )
}

export function RunClock({ run }: { run: BackupRun }) {
  const active = run.status === "running"
  const now = useNow(1000, active)
  const elapsed = runTime(run, now)
  if (!elapsed) return null
  return (
    <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
      <Stopwatch aria-hidden className="size-3.5" />
      {active ? "Running for" : "Took"}
      <span className="numeric font-medium text-foreground">{elapsed}</span>
    </span>
  )
}

/** The build console's transcript in an output well that grows with the page. */
export function RunLog({ log, running }: { log: string; running: boolean }) {
  const [filter, setFilter] = useState("")
  const [errorsOnly, setErrorsOnly] = useState(false)
  const lines = backupLines(log)
  const errors = lines.filter((line) => line.kind === "error")
  const searchable = lines.length > 8
  const narrowed = searchable && errorsOnly && errors.length > 0 ? errors : lines
  const needle = searchable ? filter.trim().toLowerCase() : ""
  const visible = needle
    ? narrowed.filter((line) => line.text.toLowerCase().includes(needle))
    : narrowed
  if (lines.length === 0) {
    if (!running) return <p className="text-hint text-muted-foreground">No output recorded.</p>
    return (
      <div className="min-w-0 space-y-4">
        <Segment state="running" />
        <div className="flex items-center gap-3">
          <ReadingMark glyph={Logs} />
          <div className="min-w-0">
            <TextShimmer className="text-body font-medium">Waiting for backup output…</TextShimmer>
            <p className="text-hint text-muted-foreground">
              The log appears here when the backup finishes.
            </p>
          </div>
        </div>
      </div>
    )
  }
  return (
    <figure className="min-w-0 space-y-3">
      <figcaption className="flex min-h-8 min-w-0 flex-wrap items-center gap-2 text-hint text-muted-foreground">
        <span className="text-title font-semibold text-foreground">Backup log</span>
        <span className="numeric">
          {visible.length !== lines.length ? `${visible.length} of ` : ""}
          {plural(lines.length, "line")}
        </span>
        {searchable && errors.length > 0 && (
          <FilterChip selected={errorsOnly} onClick={() => setErrorsOnly(!errorsOnly)}>
            <span className="text-destructive">{plural(errors.length, "error")}</span>
          </FilterChip>
        )}
        {searchable && (
          <SearchInput
            dense
            clearable
            stopEscape
            data-workspace-search
            aria-label="Filter backup log"
            placeholder="Filter log"
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
            containerClassName="max-sm:order-last sm:ml-auto sm:w-52"
          />
        )}
        <CopyAction
          text={log}
          label="Copy backup log"
          className={cn("max-sm:ml-auto", !searchable && "ml-auto")}
        />
      </figcaption>
      {visible.length ? (
        <Well className="px-0 py-2">
          <ol className="leading-6">
            {visible.map((line) => (
              <TranscriptRow
                key={line.number}
                line={line}
                needle={needle}
                wrap
                gutter={String(lines.length).length}
              />
            ))}
          </ol>
        </Well>
      ) : (
        <p className="text-hint text-muted-foreground">No matching lines.</p>
      )}
    </figure>
  )
}

/**
 * What a run's archive holds, from its manifest: each directory and where it
 * sits in the archive, each database as its engine with the dump's method and
 * size, and the containers it paused. A run written before manifests existed
 * has none, and says nothing rather than guess.
 */
export function RunContents({ manifest }: { manifest: BackupManifest }) {
  const sources = manifest.sources ?? []
  const dumps = manifest.databaseDumps ?? []
  const paused = manifest.pausedContainers ?? []
  if (sources.length + dumps.length + paused.length === 0) return null
  return (
    <section aria-label="What the archive holds" className="min-w-0 space-y-2">
      <p className="eyebrow">In the archive</p>
      <ul className="min-w-0 divide-y divide-hairline">
        {dumps.map((dump) => (
          <li key={dump.archivePath} className="flex min-w-0 items-center gap-3 py-2">
            <ProductLogo id={engineProduct(dump.driver)} size="sm" />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-body font-medium">
                {dump.name}
                <span className="font-normal text-muted-foreground"> · {dump.database}</span>
              </span>
              <MonoValue
                value={dump.archivePath}
                className="block text-hint text-muted-foreground"
              />
            </span>
            <Tag>{dump.method}</Tag>
            <span className="numeric w-16 shrink-0 text-right text-hint text-muted-foreground">
              {bytes(dump.bytes)}
            </span>
          </li>
        ))}
        {sources.map((source) => (
          <li key={source.archivePath} className="flex min-w-0 items-center gap-3 py-2">
            <ProductLogo size="sm" fallback={FolderOpen} />
            <span className="min-w-0 flex-1">
              <MonoValue value={source.path} className="block text-body" />
              <MonoValue
                value={source.archivePath}
                className="block text-hint text-muted-foreground"
              />
            </span>
          </li>
        ))}
      </ul>
      {paused.length > 0 && (
        <p className="text-hint text-muted-foreground">
          Paused while it archived: <span className="text-foreground">{paused.join(", ")}</span>
        </p>
      )}
    </section>
  )
}

/**
 * How a run's archive was sealed, from its manifest: the key by its public
 * half — the line an exported key file prints as "public key", so the file
 * that opens it can be found — and the digest of the archive inside, which is
 * what a copy decrypted away from the dashboard is checked against.
 */
export function RunEncryption({ encryption }: { encryption: BackupArchiveEncryption }) {
  return (
    <section aria-label="Encryption" className="min-w-0 space-y-2">
      <p className="eyebrow">Encryption</p>
      <p className="text-body">
        Sealed with this server&apos;s backup key before it left the server. Restores, checks and
        downloads here decrypt it; anywhere else, the exported key and{" "}
        <code className="font-mono text-xs">age --decrypt</code> open it.
      </p>
      <DetailList>
        <Detail label="Public key" mono>
          {encryption.recipient}
        </Detail>
        <Detail label="Archive inside" mono className="wrap-anywhere">
          {encryption.plaintextDigest} ·{" "}
          <span className="numeric">{bytes(encryption.plaintextBytes)}</span>
        </Detail>
      </DetailList>
    </section>
  )
}
