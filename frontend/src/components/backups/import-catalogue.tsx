import { useState } from "react"
import { Archive, LockClosed } from "@/components/icons"
import { bytes, calendarDate, clockMinute, plural, relativeTime, timestamp } from "@/lib/format"
import { FormNote } from "@/components/form"
import { Panel } from "@/components/panel"
import { Row, RowList } from "@/components/row-list"
import { EmptyNote, Notice } from "@/components/state"
import { Status } from "@/components/status-dot"
import { Button } from "@/components/ui/button"
import { KeyImport } from "@/components/backups/backup-key"
import {
  archiveState,
  contentsWords,
  importableArchives,
  missingKeys,
  originTitle,
  shortKey,
  type Catalogue,
  type CatalogueArchive,
  type ImportSelection,
} from "@/components/backups/import-model"
import { MonoValue } from "@/components/wire/mono-value"

/** The catalogue: who took the archives, which job, and each archive with where it stands. */
export function CatalogueView({
  catalogue,
  entered,
  reading,
  onKeyImported,
  onKeyBusy,
  onSelect,
}: {
  catalogue: Catalogue
  entered: boolean
  reading: boolean
  onKeyImported: () => void
  onKeyBusy: (busy: boolean) => void
  onSelect: (selection: ImportSelection) => void
}) {
  const [keyOpen, setKeyOpen] = useState(false)
  const missing = missingKeys(catalogue)
  return (
    <div className="space-y-5" data-testid="backup-catalogue">
      <div className="space-y-1">
        <p className="font-id text-body wrap-anywhere">
          <MonoValue value={catalogue.destination} />
        </p>
        <p className="numeric text-hint text-muted-foreground">
          {catalogue.archives === 0
            ? "No archives another server wrote"
            : `${plural(catalogue.archives, "archive")} this server did not write`}
          {catalogue.ours > 0 &&
            ` · ${plural(catalogue.ours, "archive")} of this server's own left out`}
          {catalogue.truncated && " · the destination holds more than one reading lists"}
        </p>
      </div>
      {entered && catalogue.hostKeyFingerprint && (
        <FormNote>
          The server presented{" "}
          <span className="font-mono wrap-anywhere">{catalogue.hostKeyFingerprint}</span>. Compare
          it with the server&apos;s own fingerprint. Import will require this key.
        </FormNote>
      )}
      {missing.length > 0 && (
        <Notice
          tone="warning"
          title={`Sealed to ${plural(missing.length, "key")} this server does not hold`}
        >
          <p>
            These archives will be skipped until you import the key from the server that wrote them.
          </p>
          {keyOpen ? (
            <div className="mt-3">
              <KeyImport
                wanted={missing}
                onBusyChange={onKeyBusy}
                onImported={() => {
                  setKeyOpen(false)
                  onKeyImported()
                }}
              />
            </div>
          ) : (
            <Button
              size="sm"
              disabled={reading}
              variant="outline"
              className="mt-2"
              onClick={() => setKeyOpen(true)}
            >
              Import a key…
            </Button>
          )}
        </Notice>
      )}
      {catalogue.origins.length === 0 && (
        <EmptyNote>
          Nothing here to import. Archives this server wrote and still records are not listed.
        </EmptyNote>
      )}
      {catalogue.origins.map((origin) => (
        <section
          key={origin.id || "unnamed"}
          aria-label={originTitle(origin)}
          className="space-y-3"
        >
          <header className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1 pb-1.5">
            <h2 className="text-title font-semibold wrap-anywhere">{originTitle(origin)}</h2>
            {origin.id && (
              <span
                className="font-id text-hint text-muted-foreground"
                title={`Install ${origin.id}`}
              >
                install {origin.id.slice(0, 8)}
              </span>
            )}
          </header>
          {origin.jobs.map((job) => {
            const ready = importableArchives(job)
            return (
              <div key={`${job.originJobId}:${job.name}`} className="space-y-1.5">
                <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2">
                  <div className="min-w-0 flex-1">
                    <h3 className="text-body font-medium wrap-anywhere">{job.name}</h3>
                    <p className="numeric text-hint text-muted-foreground">
                      {plural(job.archives.length, "archive")} · {bytes(job.bytes)}
                      {job.newest && ` · newest ${relativeTime(job.newest)}`}
                      {job.importedJob ? " · imported here" : ""}
                    </p>
                  </div>
                  {origin.id && ready.length > 0 && (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={reading}
                      onClick={() => onSelect({ origin, job })}
                    >
                      {ready.length === job.archives.length
                        ? `Review all ${ready.length}`
                        : `Review ${ready.length} of ${job.archives.length}`}
                    </Button>
                  )}
                </div>
                <Panel>
                  <RowList>
                    {job.archives.map((archive) => (
                      <ArchiveRow
                        key={archive.key}
                        archive={archive}
                        disabled={reading}
                        onReview={() => onSelect({ origin, job, archive })}
                      />
                    ))}
                  </RowList>
                </Panel>
              </div>
            )
          })}
        </section>
      ))}
    </div>
  )
}

function ArchiveRow({
  archive,
  disabled,
  onReview,
}: {
  archive: CatalogueArchive
  disabled: boolean
  onReview: () => void
}) {
  const state = archiveState(archive)
  // The run list's own words for the same moment; the seconds are in the tip.
  const name = archive.startedAt
    ? `${calendarDate(archive.startedAt)} ${clockMinute(archive.startedAt)}`
    : archive.name
  const facts = [
    contentsWords(archive.contents),
    bytes(archive.bytes),
    archive.encrypted
      ? archive.recipient
        ? archive.openable
          ? "sealed · a key here opens it"
          : `sealed to ${shortKey(archive.recipient)}`
        : "sealed"
      : undefined,
  ].filter(Boolean)
  return (
    <Row
      leading={
        archive.encrypted ? (
          <LockClosed aria-hidden className="size-4 text-muted-foreground" />
        ) : (
          <Archive aria-hidden className="size-4 text-muted-foreground" />
        )
      }
      title={
        <span
          className="numeric wrap-anywhere whitespace-normal"
          title={
            archive.startedAt ? `${timestamp(archive.startedAt)} · ${archive.key}` : archive.key
          }
        >
          {name}
        </span>
      }
      subtitle={
        <span className="wrap-anywhere whitespace-normal">
          {facts.join(" · ")}
          {archive.problem && state.state !== "importable" && (
            <span className="block text-hint text-muted-foreground">{archive.problem}</span>
          )}
        </span>
      }
      trailing={
        // The way in says that it can be imported; the rest say why they can't.
        state.state === "importable" ? (
          <Button
            size="sm"
            variant="outline"
            disabled={disabled}
            aria-label={`Review the archive of ${name}`}
            onClick={onReview}
          >
            Review
          </Button>
        ) : (
          <Status tone={state.tone} label={state.label} />
        )
      }
    />
  )
}
