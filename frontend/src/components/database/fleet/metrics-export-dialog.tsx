"use client"

import {
  estimateNote,
  keepingSentence,
  scrapeConfig,
  shortens,
  storedSentence,
  windowEstimate,
} from "@/components/database/fleet/metrics-export"
import { useApiOrigin } from "@/components/account/api-keys"
import { useConfirm } from "@/components/confirm-dialog"
import { Segments } from "@/components/segments"
import { Field, FormSection, FormNote } from "@/components/form"
import { Modal } from "@/components/modal"
import { Well } from "@/components/panel"
import { ErrorState } from "@/components/state"
import { CopyButton } from "@/components/copy"
import { CredentialValue } from "@/components/credential-value"
import { DIALOG_ACTION, useDiscardGuard } from "@/components/discard-guard"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Skeleton } from "@/components/ui/skeleton"
import { usePoll } from "@/hooks/use-poll"
import { get, post, put } from "@/lib/api"
import { bytes } from "@/lib/format"
import { notify } from "@/lib/toast"
import type { ApiToken, DbMetricsExport } from "@/lib/types"
import { useEffect, useRef, useState } from "react"

const PATH = "/databases/metrics-export"

/**
 * Where the recorded database activity leaves the dashboard, and for how long
 * it stays. The recorder keeps a reading of every server on a timer whether or
 * not a page is open; this is the one place that says how to scrape those
 * readings with Prometheus and how long they are kept, so it opens from the
 * control center, which is where all the databases are: a word in the menu at
 * the end of its identity line, which is where the keyboard goes back to.
 */
export function MetricsExport({
  admin,
  onClose,
  opener,
}: {
  admin: boolean
  onClose: () => void
  /** What opened it: the dialog is opened by state, so Radix has no trigger to return to. */
  opener: React.RefObject<HTMLElement | null>
}) {
  return (
    <MetricsExportDialog
      admin={admin}
      onClose={onClose}
      onCloseAutoFocus={(event) => {
        event.preventDefault()
        opener.current?.focus()
      }}
    />
  )
}

function MetricsExportDialog({
  admin,
  onClose,
  onCloseAutoFocus,
}: {
  admin: boolean
  onClose: () => void
  onCloseAutoFocus: (event: Event) => void
}) {
  const origin = useApiOrigin()
  const { confirm, dialog } = useConfirm()
  const read = usePoll((signal) => get<DbMetricsExport>(PATH, undefined, signal), 30_000)
  // The answer to a change stands until the next poll has read it back.
  const [saved, setSaved] = useState<{ report: DbMetricsExport; at: number }>()
  const [saving, setSaving] = useState(false)
  const [keyName, setKeyName] = useState("prometheus")
  const [minting, setMinting] = useState(false)
  const [created, setCreated] = useState<{ token: ApiToken; secret: string }>()
  const secret = created?.secret
  const result = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (created) result.current?.focus()
  }, [created])
  const guard = useDiscardGuard({
    busy: minting || saving,
    oneTimePending: minting,
    oneTime: created ? "API key" : undefined,
    onClose,
  })
  const report = saved && saved.at > (read.lastSuccess ?? 0) ? saved.report : read.data

  const choose = (days: number) => {
    if (!report || days === report.retentionDays || saving) return
    const write = async () => {
      setSaving(true)
      try {
        setSaved({
          report: await put<DbMetricsExport>(PATH, { retentionDays: days }),
          at: Date.now(),
        })
        read.refresh()
      } catch (err) {
        notify.error("Could not change how long history is kept", err)
      } finally {
        setSaving(false)
      }
    }
    if (!shortens(report, days)) {
      void write()
      return
    }
    confirm({
      title: `Keep ${days} days of history`,
      confirmLabel: `Delete older than ${days} days`,
      description: (
        <p>
          Readings older than {days} days are deleted at the recorder&rsquo;s next pass, within a
          minute, and cannot be recovered. Charts and the metrics endpoint show only what is kept.
        </p>
      ),
      action: write,
    })
  }

  const mint = async () => {
    if (!keyName.trim() || minting || created) return
    setMinting(true)
    try {
      const made = await post<{ secret: string; token: ApiToken }>("/tokens/", {
        name: keyName.trim(),
        scope: "metrics.read",
        ttlDays: 0,
      })
      setCreated(made)
    } catch (err) {
      notify.error("Could not create the key", err)
    } finally {
      setMinting(false)
    }
  }

  return (
    <>
      <Modal
        open
        onOpenChange={guard.dismiss}
        size="lg"
        title="Metrics export"
        description="Scrape the recorded database metrics with Prometheus, and choose how long they are kept."
        footer={
          guard.footer ?? (
            <Button className={DIALOG_ACTION} disabled={minting || saving} onClick={onClose}>
              Done
            </Button>
          )
        }
        onCloseAutoFocus={onCloseAutoFocus}
      >
        {read.error && !report ? (
          <ErrorState error={read.error} onRetry={read.refresh} retryable />
        ) : !report ? (
          <div role="status" aria-label="Loading metrics export" className="space-y-4">
            <Skeleton className="h-16 rounded-lg" />
            <Skeleton className="h-28 rounded-lg" />
            <Skeleton className="h-20 rounded-lg" />
          </div>
        ) : (
          <div className="min-w-0 space-y-8">
            <FormSection title="Endpoint">
              <Field
                label="Metrics URL"
                hint="One set of series per database, labelled with its driver, name and id. Only an API key can read it."
                trailing={<CopyButton label="Copy URL" text={`${origin}${report.endpoint}`} />}
              >
                <Well className="wrap-anywhere">{`${origin}${report.endpoint}`}</Well>
              </Field>
              {created ? (
                <div
                  ref={result}
                  tabIndex={-1}
                  className="min-w-0 space-y-2 rounded-sm wrap-anywhere focus-ring"
                >
                  <p className="text-body">
                    <span className="font-medium">New key</span> · {created.token.name} · Reads
                    database metrics only
                  </p>
                  <FormNote>
                    Copy it now. It is stored hashed, so it cannot be shown again.
                  </FormNote>
                  <CredentialValue label="Key" value={created.secret} />
                </div>
              ) : (
                <Field
                  label="Key"
                  htmlFor="metrics-key-name"
                  hint="A key made here can read these metrics and nothing else on this dashboard."
                >
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <Input
                      id="metrics-key-name"
                      value={keyName}
                      disabled={minting}
                      onChange={(event) => setKeyName(event.target.value)}
                      className="min-w-0 flex-[1_1_12rem] sm:max-w-xs"
                    />
                    <Button
                      variant="outline"
                      onClick={() => void mint()}
                      disabled={!keyName.trim()}
                      pending={minting}
                    >
                      Create metrics key
                    </Button>
                  </div>
                </Field>
              )}
            </FormSection>

            <FormSection title="Scrape config">
              <Field
                label="prometheus.yml"
                hint={secret ? undefined : "Create a key above to fill in its value."}
                trailing={
                  <CopyButton
                    label="Copy config"
                    text={scrapeConfig(origin, report.endpoint, secret)}
                  />
                }
              >
                <Well className="wrap-anywhere whitespace-pre-wrap select-all">
                  {scrapeConfig(origin, report.endpoint, secret)}
                </Well>
              </Field>
            </FormSection>

            <FormSection title="Retention">
              <Field
                label="Keep history for"
                hint={
                  !admin
                    ? "Only an administrator can change how long history is kept."
                    : report.retentionDays === 0
                      ? "The saved retention is not one of these windows. Choose one to replace it."
                      : keepingSentence(report)
                }
              >
                <div className="space-y-1.5">
                  <Segments
                    activation="manual"
                    label="Keep history for"
                    fill
                    value={String(report.retentionDays)}
                    disabled={!admin || saving}
                    onChange={(value) => choose(Number(value))}
                    options={report.options.map((option) => ({
                      value: String(option.days),
                      label: `${option.days} days`,
                    }))}
                  />
                  <ul
                    aria-label="Space each window takes"
                    className="numeric grid grid-cols-4 text-center text-hint text-muted-foreground"
                  >
                    {report.options.map((option) => {
                      const weight = windowEstimate(report, option.days)
                      return (
                        <li key={option.days}>
                          <span className="sr-only">{option.days} days: </span>
                          {weight === null ? "—" : bytes(weight)}
                        </li>
                      )
                    })}
                  </ul>
                </div>
              </Field>
              <p className="text-hint text-muted-foreground">
                {storedSentence(report)} {estimateNote(report)}
              </p>
            </FormSection>
          </div>
        )}
      </Modal>
      {dialog}
    </>
  )
}
