"use client"

import { useAuth } from "@/hooks/use-auth"
import { useLayoutEffect, useMemo, useRef, useState } from "react"
import { IconAction } from "@/components/icon-action"
import { Plus, Trash } from "@/components/icons"
import { ApiError, get, post, put, refusedIndex } from "@/lib/api"
import { plural } from "@/lib/format"
import type {
  HostNameResolution,
  HostRecordIssue,
  HostRecords,
  HostRecordsPreview,
  HostResolutionEvidence,
} from "@/lib/types"
import { cn } from "@/lib/utils"
import { Panel, PanelBody } from "@/components/panel"
import { SettingForm, SettingSection, settingStatus } from "@/components/settings/setting-card"
import { Notice } from "@/components/state"
import { Status } from "@/components/status-dot"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { issueMatters, issuesByRecord } from "@/components/network/dns/resolvers"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"

type Row = { key: number; address: string; names: string }

const words = (text: string) => text.split(/[\s,]+/).filter(Boolean)
const rowsOf = (records: HostRecords["managed"]): Row[] =>
  records.map((r, key) => ({ key, address: r.address, names: r.names.join(" ") }))
const same = (a: Row[], b: Row[]) =>
  a.length === b.length &&
  a.every(
    (r, i) =>
      r.address.trim() === b[i].address.trim() &&
      words(r.names).join(" ") === words(b[i].names).join(" "),
  )

/**
 * The host's own records: the block of `/etc/hosts` the dashboard owns, as a
 * list of address and names written back whole, and everything else in the
 * file under it as a table that is only read. The server edits the file as
 * bytes around its marker comments, so what is not here is carried across
 * untouched; a file whose markers cannot be trusted is shown read-only with
 * the reason.
 *
 * It is one form of the settings column and draws no Save of its own: it
 * stands on the page's save bar beside the resolver. A row with nothing in it
 * is dropped on save rather than refused — it is the one just added and not
 * used — while a row with half of itself is the mistake to catch: the field
 * that is missing says so beside it.
 */
export function HostRecordsEditor({
  records,
  onSaved,
}: {
  records: HostRecords
  onSaved: () => void
}) {
  const { can } = useAuth()
  const saved = rowsOf(records.managed)
  const [edits, setEdits] = useState<{ rows: Row[]; next: number; saved: Row[] }>()
  const [busy, setBusy] = useState(false)
  const [refusal, setRefusal] = useState<{ row?: number; message: string }>()
  const [review, setReview] = useState<{ body: string; file: string; value: HostRecordsPreview }>()
  const request = useRef(0)
  const [evidence, setEvidence] = useState<HostResolutionEvidence>()
  const [checking, setChecking] = useState(false)
  const [evidenceError, setEvidenceError] = useState<string>()
  const rows = edits?.rows ?? saved
  const next = edits?.next ?? saved.length
  // A half-written row is a mistake; an empty one is the one just added.
  const used = rows.filter((r) => r.address.trim() || r.names.trim())
  // Broken markers put every line in "other". That empty managed list is
  // not evidence that a draft removing the last record has been saved.
  const dirty = edits !== undefined && !same(used, records.problem ? edits.saved : saved)
  const locked = !can("system.admin") || Boolean(records.problem)

  const update = (nextRows: Row[], nextKey = next) => {
    setEdits({ rows: nextRows, next: nextKey, saved })
    setRefusal(undefined)
    setReview(undefined)
  }
  const change = (key: number, patch: Partial<Row>) =>
    update(rows.map((r) => (r.key === key ? { ...r, ...patch } : r)))

  const incomplete = (r: Row) => !r.address.trim() || words(r.names).length === 0
  const firstBad = used.find(incomplete)

  const payload = used.map((r) => ({ address: r.address.trim(), names: words(r.names) }))
  // Row keys survive edits. Only the exact request and the same reading of
  // the rest of the file can reuse a preview, even across a poll.
  const body = JSON.stringify(payload)
  const file = useMemo(() => JSON.stringify(records), [records])
  const preview =
    !locked && review?.body === body && review.file === file ? review.value : undefined
  if (review && !preview) setReview(undefined)
  // Retire outstanding requests on edit, discard, loss of access or unmount.
  // Even typing the old name back cannot revive an earlier request.
  useLayoutEffect(
    () => () => {
      request.current++
    },
    [edits, file, locked],
  )

  const refuseAt = (err: unknown) => {
    const index = refusedIndex(err instanceof ApiError ? err.field : undefined, "records")
    setRefusal({
      row: index === undefined ? undefined : used[index]?.key,
      message: err instanceof Error ? err.message : String(err),
    })
  }

  const checkResolution = async () => {
    setChecking(true)
    setEvidenceError(undefined)
    try {
      setEvidence(await get<HostResolutionEvidence>("/network/dns/hosts/resolution"))
    } catch (err) {
      setEvidenceError(err instanceof Error ? err.message : String(err))
    } finally {
      setChecking(false)
    }
  }

  // Previewing names every overlap against the file as it is now; Save
  // previews first and stops on one that changes which address a program
  // gets, until the reader saves again having seen it.
  const previewRecords = async () => {
    const id = ++request.current
    setReview(undefined)
    setRefusal(undefined)
    try {
      const value = await post<HostRecordsPreview>("/network/dns/hosts/preview", {
        records: payload,
      })
      if (id !== request.current) return
      setReview({ body, file, value })
      return value
    } catch (err) {
      if (id === request.current) refuseAt(err)
    }
  }

  // The bar's Save. A preview that finds an overlap which changes the address
  // a program gets stops the first press; the next one, with the overlaps
  // on the page, writes them as they are.
  const save = async (): Promise<boolean> => {
    if (locked || !dirty || busy) return false
    if (firstBad) {
      setRefusal({
        row: firstBad.key,
        message: firstBad.address.trim() ? "Give it a name." : "Give it an address.",
      })
      return false
    }
    setBusy(true)
    setRefusal(undefined)
    try {
      if (!preview) {
        const value = await previewRecords()
        if (!value || value.issues.some(issueMatters)) return false
      }
      await put("/network/dns/hosts", { records: payload })
      setEdits((now) => (now === edits ? undefined : now))
      setReview(undefined)
      onSaved()
      if (payload.length > 0) void checkResolution()
      return true
    } catch (err) {
      refuseAt(err)
      return false
    } finally {
      setBusy(false)
    }
  }
  const rowIssues = new Map<number, HostRecordIssue[]>()
  if (preview) {
    for (const [index, issues] of issuesByRecord(preview.issues)) {
      const row = used[index]
      if (row) rowIssues.set(row.key, issues)
    }
  }
  const blocking = preview?.issues.some(issueMatters) ?? false

  return (
    <SettingForm
      name="Host records"
      onSave={save}
      dirty={dirty}
      changes={dirty ? 1 : 0}
      saving={busy}
      canEdit={!locked}
      held={locked ? "Host records are read-only" : undefined}
      onDiscard={() => {
        setEdits(undefined)
        setReview(undefined)
        setRefusal(undefined)
      }}
      applies="immediately"
      error={refusal && refusal.row === undefined ? refusal.message : undefined}
    >
      <SettingSection
        id="dns-hosts"
        title="Host records"
        state={
          <span className="numeric">
            {plural(records.managed.length, "record")} made here in{" "}
            <span className="font-mono">{records.path}</span>
          </span>
        }
        status={settingStatus({ dirty, refused: Boolean(refusal) })}
        actions={
          <>
            {dirty && !locked && (
              <Button
                type="button"
                size="xs"
                variant="outline"
                onClick={() => void previewRecords()}
                disabled={busy || Boolean(firstBad)}
              >
                Preview overlaps
              </Button>
            )}
            {records.managed.length > 0 && !dirty && (
              <Button
                type="button"
                size="xs"
                variant="outline"
                onClick={() => void checkResolution()}
                pending={checking}
              >
                Check local resolution
              </Button>
            )}
            {!locked && (
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={busy}
                onClick={() => update([...rows, { key: next, address: "", names: "" }], next + 1)}
              >
                <Plus aria-hidden />
                Add record
              </Button>
            )}
          </>
        }
      >
        {records.problem && (
          <Notice title="This file cannot be edited from here" tone="warning">
            {records.problem}
          </Notice>
        )}
        {rows.length === 0 ? (
          <p className="py-1 text-body text-muted-foreground">
            No records made here. A record sends a name to an address for this server alone, ahead
            of any DNS server.
          </p>
        ) : (
          <ul className="flex flex-col gap-3">
            {rows.map((row, index) => {
              const bad = refusal?.row === row.key
              const missingAddress = bad && !row.address.trim()
              const missingNames = bad && !missingAddress && words(row.names).length === 0
              return (
                <li
                  key={row.key}
                  className="grid min-w-0 grid-cols-main-end gap-2 sm:grid-cols-[minmax(0,15rem)_minmax(0,1fr)_auto] sm:items-start"
                >
                  <Input
                    aria-label={`Address of record ${index + 1}`}
                    aria-invalid={missingAddress || undefined}
                    value={row.address}
                    disabled={locked}
                    spellCheck={false}
                    autoComplete="off"
                    placeholder="192.0.2.10"
                    className="col-span-2 font-mono sm:col-span-1"
                    onChange={(event) => change(row.key, { address: event.target.value })}
                  />
                  <Input
                    aria-label={`Names of record ${index + 1}`}
                    aria-invalid={missingNames || undefined}
                    value={row.names}
                    disabled={locked}
                    spellCheck={false}
                    autoComplete="off"
                    placeholder="nas.lan nas"
                    className={cn("font-mono", locked && "col-span-2")}
                    onChange={(event) => change(row.key, { names: event.target.value })}
                  />
                  {!locked && (
                    <IconAction
                      type="button"
                      size="icon"
                      variant="ghost"
                      className="[&_svg:not([class*='size-'])]:size-4"
                      label={`Remove record ${index + 1}`}
                      onClick={() => update(rows.filter((r) => r.key !== row.key))}
                    >
                      <Trash aria-hidden />
                    </IconAction>
                  )}
                  {bad && (
                    <p
                      role="alert"
                      className="animate-rise text-hint text-destructive sm:col-span-3"
                    >
                      {refusal.message}
                    </p>
                  )}
                  {rowIssues.get(row.key)?.map((issue, at) => (
                    <p
                      key={`${issue.kind}:${issue.name}:${at}`}
                      className={
                        issueMatters(issue)
                          ? "col-span-2 text-hint text-warning sm:col-span-3"
                          : "col-span-2 text-hint text-muted-foreground sm:col-span-3"
                      }
                    >
                      <span className="font-mono">{issue.name}</span>: {issue.detail}
                    </p>
                  ))}
                </li>
              )
            })}
          </ul>
        )}
        {preview && (
          <div role="status" className="flex min-w-0 flex-col gap-1">
            <p className="text-body">
              {preview.issues.length === 0
                ? "No overlaps with each other or with the rest of the file."
                : `${plural(preview.issues.length, "overlap")} with the records or the rest of the file.`}
              {blocking && " Save again to write them as they are."}
            </p>
            <p className="numeric text-hint text-muted-foreground">
              {plural(preview.added.length, "record")} added ·{" "}
              {plural(preview.removed.length, "record")} removed
            </p>
          </div>
        )}
        {evidenceError && (
          <p role="alert" className="text-body text-destructive">
            {evidenceError}
          </p>
        )}
        {evidence && <ResolutionEvidence evidence={evidence} />}
      </SettingSection>

      {records.other.length > 0 && (
        <SettingSection
          title="Everything else in the file"
          state={
            <span className="numeric">
              {plural(records.other.length, "entry", "entries")} · read only
            </span>
          }
        >
          <Panel framed>
            <PanelBody flush>
              <Table containerClassName="max-h-80">
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-16 text-right">Line</TableHead>
                    <TableHead>Address</TableHead>
                    <TableHead>Names</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {records.other.map((line) => (
                    <TableRow key={line.line}>
                      <TableCell className="numeric text-right font-mono text-muted-foreground">
                        {line.line}
                      </TableCell>
                      <TableCell className="font-mono">{line.address}</TableCell>
                      <TableCell className="font-mono whitespace-normal">
                        {line.names.join(" ")}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </PanelBody>
          </Panel>
        </SettingSection>
      )}
    </SettingForm>
  )
}

const RESOLUTION: Record<
  HostNameResolution["state"],
  { label: string; tone: "running" | "warning" | "notice" }
> = {
  matches: { label: "Resolves as written", tone: "running" },
  includes: { label: "Another address first", tone: "warning" },
  differs: { label: "Resolves elsewhere", tone: "warning" },
  unresolved: { label: "Not resolved", tone: "warning" },
  unknown: { label: "Not checked", tone: "notice" },
}

/**
 * What the host's own NSS answers for each managed name, through
 * nsswitch.conf the way any program on the host would ask: the address it
 * returns first for each family, against the address written here.
 */
function ResolutionEvidence({ evidence }: { evidence: HostResolutionEvidence }) {
  return (
    <section aria-label="Local resolution" className="flex min-w-0 flex-col gap-2">
      <p className="text-hint text-muted-foreground">
        hosts: <span className="font-mono">{evidence.hosts}</span> · checked{" "}
        {new Date(evidence.checkedAt).toLocaleTimeString()}
        {evidence.omitted > 0 && ` · ${plural(evidence.omitted, "name")} past the bound not asked`}
      </p>
      <ul className="flex min-w-0 flex-col divide-y divide-hairline">
        {evidence.names.map((n) => (
          <li key={n.name} className="flex min-w-0 flex-col gap-1 py-2">
            <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-3">
              <p className="min-w-0 font-mono text-body">{n.name}</p>
              <Status tone={RESOLUTION[n.state].tone} label={RESOLUTION[n.state].label} />
            </div>
            <p className="text-hint break-words text-muted-foreground">
              written <span className="font-mono">{n.configured.join(" ")}</span>
              {n.ipv4.length + n.ipv6.length > 0 && (
                <>
                  {" "}
                  · answered <span className="font-mono">{[...n.ipv4, ...n.ipv6].join(" ")}</span>
                </>
              )}{" "}
              · {n.detail}
            </p>
          </li>
        ))}
      </ul>
      {evidence.limitations.map((line) => (
        <p key={line} className="text-hint text-muted-foreground">
          {line}
        </p>
      ))}
    </section>
  )
}
