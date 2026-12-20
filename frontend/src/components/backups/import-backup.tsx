"use client"

import { useEffect, useRef, useState } from "react"
import Link from "next/link"
import { CloudDownload, CloudUpload, Servers } from "@/components/icons"
import { get, post } from "@/lib/api"
import { bytes, plural } from "@/lib/format"
import type { BackupJob } from "@/lib/types"
import { useAuth } from "@/hooks/use-auth"
import { usePoll } from "@/hooks/use-poll"
import { ChoiceList, ChoiceListSkeleton, ChoiceRow } from "@/components/choice-row"
import { FlowActions, FlowHeader, FlowPanel, FlowPanelBody, FlowSteps } from "@/components/flow"
import { Field, FormNote, OptionList, OptionRow } from "@/components/form"
import { Page } from "@/components/page"
import { ProductGlyph, hasProductLogo } from "@/components/product-logo"
import { ErrorState, NeedsAdmin, Notice } from "@/components/state"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { destinationProduct } from "@/components/backups/marks"
import { CatalogueView } from "@/components/backups/import-catalogue"
import { EnteredDestination } from "@/components/backups/import-destination"
import {
  EMPTY_DESTINATION,
  copyProblem,
  destinationBody,
  destinationReady,
  importSummary,
  knownDestinations,
  originTitle,
  reviewSelection,
  type Catalogue,
  type DestinationFields,
  type ImportSelection,
  type ImportResult,
  type KnownDestination,
} from "@/components/backups/import-model"

type Source = { kind: "job"; destination: KnownDestination } | { kind: "entered" }

const STEPS = [
  { key: "source", label: "Destination" },
  { key: "archives", label: "Archives" },
  { key: "review", label: "Review" },
]
const BACK = { href: "/backups", label: "Backups" }

/**
 * The only address is the start of the flow. Credentials, the catalogue,
 * archive names and the key used to verify an SFTP host stay in this page's
 * memory. Reloading cannot recreate a selection or repeat an import.
 */
export function ImportBackup() {
  const { can } = useAuth()
  if (!can("system.admin"))
    return (
      <Page register="flow">
        <div className="mx-auto flex w-full max-w-4xl min-w-0 flex-col gap-6 md:gap-8">
          <FlowHeader back={BACK} question="Import backups" />
          <NeedsAdmin what="Importing backups" />
        </div>
      </Page>
    )
  return <ImportFlow />
}

function ImportFlow() {
  const list = usePoll((signal) => get<BackupJob[]>("/backups/", undefined, signal), 0, [])
  const jobs = list.data ?? []
  const known = knownDestinations(jobs)
  const [source, setSource] = useState<Source | null>(null)
  const [fields, setFields] = useState<DestinationFields>(EMPTY_DESTINATION)
  const [catalogue, setCatalogue] = useState<Catalogue | null>(null)
  const [selection, setSelection] = useState<ImportSelection | null>(null)
  const [result, setResult] = useState<ImportResult | null>(null)
  const [reading, setReading] = useState(false)
  const [keyBusy, setKeyBusy] = useState(false)
  const [importing, setImporting] = useState(false)
  const [failure, setFailure] = useState("")
  const [keepCopy, setKeepCopy] = useState(false)
  const [copyTo, setCopyTo] = useState("/var/backups/just-dashboard/imported")
  const entered = source?.kind === "entered" || (known.length === 0 && !list.loading)
  const review = selection && reviewSelection(selection)
  const problem = copyProblem(
    keepCopy,
    copyTo,
    source?.kind === "job" ? source.destination : fields,
    catalogue?.destination,
  )
  const step = selection ? 2 : catalogue ? 1 : 0
  const question = result
    ? importSummary(result)
    : selection
      ? "How should restores read these archives?"
      : catalogue
        ? "Which archives should be imported?"
        : "Where are the backups?"
  const heading = useRef<HTMLSpanElement>(null)
  const current = result ? "done" : STEPS[step].key
  useEffect(() => {
    const node = heading.current
    node?.focus({ preventScroll: true })
    node?.closest("[data-workspace-shell-scroll]")?.scrollTo({ top: 0 })
  }, [current])

  const request = (from: Source) =>
    from.kind === "job" ? { jobId: from.destination.jobId } : destinationBody(fields)
  const read = async (from: Source) => {
    if (reading || importing) return
    setReading(true)
    setSource(from)
    setFailure("")
    try {
      const next = await post<Catalogue>("/backups/catalogue", request(from))
      if (from.kind === "entered" && fields.kind === "sftp") {
        if (!next.hostKey)
          throw new Error(
            "The server did not provide an SFTP host key. Check the destination and try again.",
          )
        setFields({ ...fields, hostKey: next.hostKey })
      }
      setCatalogue(next)
      setSelection(null)
      setResult(null)
    } catch (err) {
      setFailure(err instanceof Error ? err.message : String(err))
    } finally {
      setReading(false)
    }
  }

  const submit = async () => {
    if (!source || !review?.archives.length || problem || importing || reading || result) return
    setFailure("")
    setImporting(true)
    try {
      // Even for a whole job, submit only the reviewed keys. An archive
      // written after the list was read has never been shown to the operator.
      const imported = await post<ImportResult>("/backups/import", {
        ...request(source),
        keys: review.archives.map((archive) => archive.key),
        copyTo: keepCopy ? copyTo.trim() : undefined,
      })
      setResult(imported)
    } catch (err) {
      setFailure(err instanceof Error ? err.message : String(err))
    } finally {
      setImporting(false)
    }
  }

  const back = () => {
    setFailure("")
    if (selection) setSelection(null)
    else if (catalogue) setCatalogue(null)
    else setSource(null)
  }

  return (
    <Page register="flow" fill="xl" rise>
      <div className="mx-auto flex w-full max-w-4xl min-w-0 flex-col gap-6 md:gap-8 xl:min-h-0 xl:flex-1">
        <FlowHeader
          back={BACK}
          eyebrow="Import from a destination"
          question={
            <span ref={heading} tabIndex={-1} className="block wrap-anywhere outline-none">
              {question}
            </span>
          }
          steps={!result && <FlowSteps steps={STEPS} current={step} />}
        />
        <FlowPanel className="xl:max-h-full xl:min-h-0">
          <FlowPanelBody
            key={current}
            className="min-h-0 animate-rise space-y-5 xl:overflow-y-auto"
          >
            {failure && (
              <Notice
                tone="danger"
                title={result || !selection ? "Could not read the destination" : "Could not import"}
              >
                <p className="wrap-anywhere" role="alert">
                  {failure}
                </p>
              </Notice>
            )}
            {result ? (
              <ImportComplete result={result} />
            ) : catalogue && selection && review ? (
              <Review
                catalogue={catalogue}
                selection={selection}
                review={review}
                keepCopy={keepCopy}
                onKeepCopy={setKeepCopy}
                copyTo={copyTo}
                problem={problem}
                onCopyTo={setCopyTo}
                importing={importing}
              />
            ) : catalogue ? (
              <CatalogueView
                catalogue={catalogue}
                entered={entered}
                reading={reading || keyBusy}
                onKeyBusy={setKeyBusy}
                onSelect={(next) => {
                  setFailure("")
                  setSelection(next)
                }}
                onKeyImported={() => {
                  if (source) void read(source)
                }}
              />
            ) : list.loading && !list.data ? (
              <ChoiceListSkeleton rows={3} />
            ) : (
              <>
                {list.error && <ErrorState error={list.error} onRetry={list.refresh} retryable />}
                {entered ? (
                  <fieldset className="min-w-0" disabled={reading}>
                    <EnteredDestination
                      fields={fields}
                      onChange={(next) =>
                        setFields({
                          ...next,
                          hostKey:
                            next.kind === fields.kind &&
                            next.host === fields.host &&
                            next.port === fields.port
                              ? fields.hostKey
                              : undefined,
                        })
                      }
                    />
                  </fieldset>
                ) : (
                  <ChoiceList>
                    {known.map((destination) => {
                      const job = jobs.find((item) => item.id === destination.jobId)
                      const product = job ? destinationProduct(job) : undefined
                      return (
                        <ChoiceRow
                          key={destination.key}
                          verb={`Read ${destination.service} ${destination.place}`}
                          leading={
                            hasProductLogo(product) ? (
                              <ProductGlyph id={product} className="size-5" />
                            ) : destination.kind === "local" ? (
                              <Servers aria-hidden className="size-5 text-muted-foreground" />
                            ) : (
                              <CloudUpload aria-hidden className="size-5 text-muted-foreground" />
                            )
                          }
                          title={destination.service}
                          description={
                            <>
                              <span className="wrap-anywhere whitespace-normal">
                                <span className="font-mono">{destination.place}</span>
                                {" · "}
                                {destination.jobs.length === 1
                                  ? destination.jobs[0]
                                  : plural(destination.jobs.length, "job")}
                              </span>
                            </>
                          }
                          trailing={
                            reading &&
                            source?.kind === "job" &&
                            source.destination.key === destination.key ? (
                              <span className="text-hint text-muted-foreground">Reading…</span>
                            ) : undefined
                          }
                          disabled={reading}
                          onSelect={() => void read({ kind: "job", destination })}
                        />
                      )
                    })}
                    <ChoiceRow
                      verb="Read another destination"
                      leading={
                        <CloudDownload aria-hidden className="size-5 text-muted-foreground" />
                      }
                      title="Another destination"
                      description={
                        <span className="whitespace-normal">
                          A bucket, a directory, an SFTP server or an rclone remote
                        </span>
                      }
                      disabled={reading}
                      onSelect={() => {
                        setFailure("")
                        setSource({ kind: "entered" })
                      }}
                    />
                  </ChoiceList>
                )}
              </>
            )}
          </FlowPanelBody>
          {(result || catalogue || entered) && (
            <FlowActions
              secondary={
                !result &&
                (catalogue || known.length > 0) && (
                  <Button variant="ghost" disabled={reading || importing || keyBusy} onClick={back}>
                    {selection || (catalogue && entered) ? "Back" : "Change destination"}
                  </Button>
                )
              }
              note={
                selection && !result && !problem
                  ? keepCopy
                    ? "Restore tries a verified local copy first."
                    : "Restore reads from the destination."
                  : undefined
              }
            >
              {result && source ? (
                <Button disabled={reading} pending={reading} onClick={() => void read(source)}>
                  Read again
                </Button>
              ) : review ? (
                <Button
                  disabled={importing || Boolean(problem) || review.archives.length === 0}
                  pending={importing}
                  onClick={() => void submit()}
                >
                  Import {plural(review.archives.length, "archive")}
                </Button>
              ) : !catalogue && entered ? (
                <Button
                  disabled={!destinationReady(fields) || reading}
                  pending={reading}
                  onClick={() => void read({ kind: "entered" })}
                >
                  Read destination
                </Button>
              ) : null}
            </FlowActions>
          )}
        </FlowPanel>
      </div>
    </Page>
  )
}

function Review({
  catalogue,
  selection,
  review,
  keepCopy,
  onKeepCopy,
  copyTo,
  problem,
  onCopyTo,
  importing,
}: {
  catalogue: Catalogue
  selection: ImportSelection
  review: ReturnType<typeof reviewSelection>
  keepCopy: boolean
  onKeepCopy: (keep: boolean) => void
  copyTo: string
  problem: string | null
  onCopyTo: (path: string) => void
  importing: boolean
}) {
  return (
    <>
      <div className="space-y-1">
        <h2 className="text-title font-semibold wrap-anywhere">
          {selection.job.name} · {originTitle(selection.origin)}
        </h2>
        <p className="font-mono text-body wrap-anywhere">{catalogue.destination}</p>
        <p className="numeric text-body">
          {plural(review.archives.length, "archive")} selected · {bytes(review.bytes)}
          {review.skipped > 0 && ` · ${review.skipped} cannot be imported from this job`}
        </p>
        {selection.archive && (
          <p className="font-mono text-hint wrap-anywhere">{selection.archive.key}</p>
        )}
        {catalogue.hostKeyFingerprint && (
          <FormNote>
            Verify the SFTP host fingerprint before importing.{" "}
            <span className="font-mono wrap-anywhere">{catalogue.hostKeyFingerprint}</span>
          </FormNote>
        )}
      </div>
      {!selection.archive && review.needsKey > 0 && (
        <Notice tone="warning" title={`${plural(review.needsKey, "archive")} left out`}>
          Go back and import the missing key to include sealed archives.
        </Notice>
      )}
      {catalogue.truncated && (
        <FormNote>Only the archives listed in this reading can be imported.</FormNote>
      )}
      <div className="space-y-3">
        <OptionList>
          <OptionRow
            title="Keep a copy of each archive on this server"
            hint={
              keepCopy
                ? "If the copy is missing or fails verification, restore reads from the destination."
                : "Restore will read each archive from its original destination."
            }
            checked={keepCopy}
            onCheckedChange={onKeepCopy}
            disabled={importing}
          />
        </OptionList>
        {keepCopy && (
          <Field label="Copy into" htmlFor="import-copy-to" error={problem}>
            <Input
              id="import-copy-to"
              disabled={importing}
              value={copyTo}
              onChange={(e) => onCopyTo(e.target.value)}
              className="font-mono text-body"
            />
          </Field>
        )}
        <FormNote>Import adds backup runs. You can choose what to restore later.</FormNote>
      </div>
    </>
  )
}

function ImportComplete({ result }: { result: ImportResult }) {
  return (
    <>
      <p className="font-mono text-body wrap-anywhere">{result.destination}</p>
      {result.jobs.map((job) => {
        const run = result.runs.findLast((item) => item.jobId === job.id)
        return (
          <Button key={job.id} variant="outline" asChild>
            <Link href={`/backups/${job.id}${run ? `?run=${run.id}` : ""}`}>
              View imported runs
            </Link>
          </Button>
        )
      })}
      {result.skipped.length > 0 && (
        <Notice tone="warning" title={`${plural(result.skipped.length, "archive")} skipped`}>
          <ul className="space-y-1">
            {result.skipped.map((skip) => (
              <li key={skip.key} className="wrap-anywhere">
                {skip.key} · {skip.reason}
              </li>
            ))}
          </ul>
        </Notice>
      )}
    </>
  )
}
