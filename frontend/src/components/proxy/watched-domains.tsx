"use client"

import { useState } from "react"
import { useRouter } from "next/navigation"
import { Connection, Globe, Inspect, RefreshClockwise, Trash } from "@/components/icons"
import { notify } from "@/lib/toast"
import { ApiError, del, get, post, put } from "@/lib/api"
import { calendarDate, duration, plural, relativeTime } from "@/lib/format"
import { parseScanTarget, scanSuggestions, targetLabel, tlsReportHref } from "@/lib/scan-target"
import type { Certificate, VHost } from "@/lib/types"
import {
  connectTimes,
  isProbe,
  probeStatus,
  type WatchedCheck,
  type WatchedEndpoint,
} from "@/lib/watched-probes"
import { usePoll } from "@/hooks/use-poll"
import { ChoiceList, ChoiceRow } from "@/components/choice-row"
import { Field, FormSection, FormSections } from "@/components/form"
import { ProductLogo } from "@/components/product-logo"
import { ErrorState } from "@/components/state"
import { Hold, LoadingRows } from "@/components/loading"
import { Status } from "@/components/status-dot"
import { VerbBar } from "@/components/verbs"
import { CertLife, ExpiryStatus } from "@/components/proxy/expiry-status"
import { certificateProduct } from "@/components/proxy/marks"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Select, SelectItem } from "@/components/ui/select"

type Watched = WatchedEndpoint & {
  /** When the certificate, or a probe's connection, was read; absent until the first check. */
  checkedAt?: string
  certificate?: Certificate
}

/** The schedule's choices, in seconds; the server takes 60 to 86400. */
const INTERVALS = [
  { seconds: 60, label: "every minute" },
  { seconds: 300, label: "every 5 minutes" },
  { seconds: 900, label: "every 15 minutes" },
  { seconds: 3600, label: "every hour" },
  { seconds: 21600, label: "every 6 hours" },
  { seconds: 86400, label: "every day" },
]

function intervalLabel(seconds: number) {
  return (
    INTERVALS.find((choice) => choice.seconds === seconds)?.label ?? `every ${duration(seconds)}`
  )
}

function endpointLabel(row: Pick<Watched, "domain" | "port" | "ip">) {
  const label = targetLabel({ host: row.domain, port: row.port })
  return row.ip ? `${label} via ${row.ip}` : label
}

/**
 * Endpoints checked with a live handshake. They stay apart from the installed
 * certificates because a live handshake can disagree with the file on disk,
 * and that disagreement is what they are for.
 *
 * The server checks them on its own schedule, whoever has the page open or
 * nobody, and every row says when its answer was read. Reading the list sends
 * nothing; an administrator can ask for a check now.
 */
export function WatchedDomains({
  admin,
  added = 0,
}: {
  admin: boolean
  /** Bumped when a domain is watched from elsewhere on the page, so the list shows it. */
  added?: number
}) {
  const router = useRouter()
  const [domain, setDomain] = useState("")
  const [ip, setIp] = useState("")
  const [fieldError, setFieldError] = useState<string>()
  const [adding, setAdding] = useState(false)
  const [checking, setChecking] = useState(false)
  const [watchingSites, setWatchingSites] = useState(false)
  const [removing, setRemoving] = useState<number>()
  // Endpoints removed since the list was fetched, kept off the screen until
  // the next read confirms it.
  const [removed, setRemoved] = useState<number[]>([])
  const watched = usePoll(
    (signal) => get<Watched[]>("/certificates/watched", undefined, signal),
    60_000,
    [added],
  )
  const settings = usePoll(
    (signal) => get<{ intervalSeconds: number }>("/certificates/watch-schedule", undefined, signal),
    0,
  )
  const interval = settings.data?.intervalSeconds
  const rows = watched.data?.filter((row) => !removed.includes(row.id))

  const addDomain = async () => {
    // Read the way the TLS report reads its field: host:port for a service
    // off 443 (a mail server on 993), a pasted URL for its host, and an IPv6
    // address with its colons intact.
    const parsed = parseScanTarget(domain)
    if (!parsed.target) {
      setFieldError(parsed.error)
      return
    }
    const label = endpointLabel({
      domain: parsed.target.host,
      port: parsed.target.port,
      ip: ip.trim(),
    })
    setAdding(true)
    try {
      const row = await post<Watched>("/certificates/watched", {
        domain: parsed.target.host,
        port: parsed.target.port,
        ip: ip.trim() || undefined,
      })
      setDomain("")
      setIp("")
      if (rows?.some((shown) => shown.id === row.id)) {
        notify.info(`${label} is already watched`)
      } else {
        notify.success(`Watching ${label}`)
        watched.refresh()
      }
    } catch (err) {
      notify.error("Could not watch domain", err)
    } finally {
      setAdding(false)
    }
  }

  const checkNow = async () => {
    setChecking(true)
    try {
      await post("/certificates/watched/check")
      watched.refresh()
    } catch (err) {
      notify.error("Could not check the watched domains", err)
    } finally {
      setChecking(false)
    }
  }

  // Every name a TLS site of this server answers, on the ports it serves TLS
  // on, as the TLS report's field offers them.
  const watchSites = async () => {
    setWatchingSites(true)
    try {
      const sites = await get<VHost[]>("/proxy/vhosts")
      const targets = scanSuggestions({ recent: [], sites: sites.filter((site) => site.tls) })
        .map((suggestion) => parseScanTarget(suggestion.value).target)
        .filter((target) => target !== undefined)
        .filter(
          (target) =>
            !rows?.some((row) => !row.ip && row.domain === target.host && row.port === target.port),
        )
      if (targets.length === 0) {
        notify.info("Every site domain is already watched")
        return
      }
      const results = await Promise.allSettled(
        targets.map((target) =>
          post("/certificates/watched", { domain: target.host, port: target.port }),
        ),
      )
      const failed = results.filter((result) => result.status === "rejected").length
      if (failed > 0)
        notify.error(`${failed} of ${targets.length} site domains could not be watched`)
      else notify.success(`Watching ${plural(targets.length, "site domain")}`)
      watched.refresh()
    } catch (err) {
      notify.error("Could not read this server's sites", err)
    } finally {
      setWatchingSites(false)
    }
  }

  const changeInterval = async (seconds: number) => {
    try {
      await put("/certificates/watch-schedule", { intervalSeconds: seconds })
      settings.refresh()
      notify.success(`Watched domains are checked ${intervalLabel(seconds)}`)
    } catch (err) {
      notify.error("Could not change the schedule", err)
    }
  }

  const stopWatching = async (row: Watched) => {
    const label = endpointLabel(row)
    setRemoving(row.id)
    try {
      await del(`/certificates/watched/${row.id}`)
      setRemoved((ids) => [...ids, row.id])
      notify.success(`${label} is no longer watched`)
    } catch (err) {
      // Already gone — removed from another tab or by another administrator.
      if (err instanceof ApiError && err.status === 404) {
        setRemoved((ids) => [...ids, row.id])
        notify.info(`${label} was already removed`)
      } else notify.error(`Could not stop watching ${label}`, err)
    } finally {
      setRemoving(undefined)
    }
  }

  return (
    <FormSections>
      <FormSection
        aside
        title="Watched domains"
        // How many are watched, and how often, is the section's state: a
        // reading at the head's end, not a line under its title.
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <span className="numeric text-hint text-muted-foreground">
              {interval === undefined
                ? `${rows?.length ?? 0} watched`
                : `${rows?.length ?? 0} watched, checked by the server ${intervalLabel(interval)}`}
            </span>
            {admin && (
              // The two go to a line of their own together.
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => void watchSites()}
                  pending={watchingSites}
                  disabled={watchingSites || !rows}
                >
                  <Globe className="size-3.5" />
                  Watch every site domain
                </Button>
                {rows && rows.length > 0 && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => void checkNow()}
                    pending={checking}
                    disabled={checking}
                  >
                    <RefreshClockwise className="size-3.5" />
                    {checking ? "Re-checking…" : "Re-check now"}
                  </Button>
                )}
              </div>
            )}
          </div>
        }
      >
        {admin && (
          <form
            onSubmit={(event) => {
              event.preventDefault()
              if (domain.trim() && !adding) void addDomain()
            }}
            className="@container/watch min-w-0"
          >
            <div className="grid min-w-0 items-start gap-3 @2xl/watch:grid-cols-[minmax(0,1fr)_14rem_auto]">
              <Field
                label="Domain to watch"
                htmlFor="watch-domain"
                hint="A name, host:port or URL, and optionally the IP address to reach it at"
                info="With an address, the handshake goes to that server and still asks for the name, so an origin behind a CDN or one server of several behind one name is checked on its own."
                error={fieldError && <span className="wrap-anywhere">{fieldError}</span>}
              >
                <Input
                  id="watch-domain"
                  value={domain}
                  onChange={(event) => {
                    setDomain(event.target.value)
                    setFieldError(undefined)
                  }}
                  placeholder="example.com or mail.example.com:993"
                  aria-invalid={fieldError ? true : undefined}
                  spellCheck={false}
                  autoCapitalize="none"
                  autoCorrect="off"
                  inputMode="url"
                  className="min-w-0 flex-1 text-ellipsis"
                />
              </Field>
              <Field label="IP address (optional)" htmlFor="watch-ip">
                <Input
                  id="watch-ip"
                  aria-label="Reach it at this IP address (optional)"
                  value={ip}
                  onChange={(event) => setIp(event.target.value)}
                  placeholder="192.0.2.1"
                  spellCheck={false}
                  autoCapitalize="none"
                  autoCorrect="off"
                  className="min-w-0 font-id"
                />
              </Field>
              {/* On the fields' centre line, under the height of their labels. */}
              <Button
                className="justify-self-start @2xl/watch:mt-6.5 @2xl/watch:pointer-fine:mt-7"
                type="submit"
                size="sm"
                variant="outline"
                disabled={!domain.trim() || adding}
                pending={adding}
              >
                Watch
              </Button>
            </div>
            {interval !== undefined && (
              <Field label="Check" htmlFor="watch-interval" className="pt-3">
                <Select
                  value={String(interval)}
                  onValueChange={(value) => void changeInterval(Number(value))}
                  id="watch-interval"
                  className="w-full sm:w-56"
                >
                  {INTERVALS.some((choice) => choice.seconds === interval) ? null : (
                    <SelectItem value={String(interval)}>{intervalLabel(interval)}</SelectItem>
                  )}
                  {INTERVALS.map((choice) => (
                    <SelectItem key={choice.seconds} value={String(choice.seconds)}>
                      {choice.label}
                    </SelectItem>
                  ))}
                </Select>
              </Field>
            )}
          </form>
        )}
        <div>
          {watched.loading ? (
            <LoadingRows rows={2} />
          ) : watched.error ? (
            <ErrorState error={watched.error} onRetry={watched.refresh} />
          ) : !rows?.length ? (
            <p className="py-2 text-body text-muted-foreground">
              Nothing watched yet. The server checks a watched domain with a real handshake on its
              own schedule, which is what catches a certificate renewed on disk and never reloaded.
            </p>
          ) : (
            <ChoiceList aria-label="Watched domains" className="animate-rise">
              {rows.map((row) => (
                <ChoiceRow
                  key={row.id}
                  verb={
                    admin && !isProbe(row) ? `Inspect ${endpointLabel(row)}` : endpointLabel(row)
                  }
                  disabled={!admin || isProbe(row)}
                  busy={removing === row.id}
                  href={
                    admin && !isProbe(row)
                      ? tlsReportHref({ host: row.domain, port: row.port })
                      : undefined
                  }
                  leading={
                    <ProductLogo
                      id={isProbe(row) ? undefined : certificateProduct(row.certificate)}
                      size="sm"
                      fallback={isProbe(row) ? Connection : Globe}
                    />
                  }
                  title={
                    <>
                      {row.domain}
                      {row.port !== 443 && (
                        <span className="numeric ml-1.5 font-id text-hint text-muted-foreground">
                          :{row.port}
                        </span>
                      )}
                      {row.ip && (
                        <span className="ml-1.5 font-id text-hint text-muted-foreground">
                          via {row.ip}
                        </span>
                      )}
                    </>
                  }
                  description={
                    isProbe(row)
                      ? `Network probe: connects over TCP${row.probe?.address ? ` to ${row.probe.address}` : ""}`
                      : row.certificate &&
                        [
                          row.certificate.issuer,
                          // A handshake that failed has no date.
                          row.certificate.notAfter &&
                            `until ${calendarDate(row.certificate.notAfter)}`,
                        ]
                          .filter(Boolean)
                          .join(" · ")
                  }
                  trailing={
                    isProbe(row) ? (
                      <Status
                        tone={probeStatus(row.probe).tone}
                        label={probeStatus(row.probe).label}
                      />
                    ) : (
                      <ExpiryStatus cert={row.certificate} />
                    )
                  }
                  className="gap-3 p-4"
                >
                  {row.probe?.error && (
                    <p className="text-hint break-all text-destructive">{row.probe.error}</p>
                  )}
                  {row.certificate?.error && (
                    <p className="text-hint break-all text-destructive">{row.certificate.error}</p>
                  )}
                  {row.certificate && !row.certificate.error && (
                    <CertLife cert={row.certificate} className="w-full" />
                  )}
                  {/* How old the answer is gets a line of its own: at the end of
                      the description it was the part a phone cut off, and for
                      a read-only account it is the one new fact. */}
                  <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                    <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
                      <p className="text-hint text-muted-foreground">
                        {removing === row.id
                          ? "Removing…"
                          : row.checkedAt
                            ? `checked ${relativeTime(row.checkedAt)}`
                            : "waiting for its first check"}
                      </p>
                      <CheckTrend id={row.id} checkedAt={row.checkedAt} probe={isProbe(row)} />
                    </div>
                    {admin && (
                      <VerbBar
                        menuLabel={`More actions for ${endpointLabel(row)}`}
                        verbs={[
                          ...(isProbe(row)
                            ? []
                            : [
                                {
                                  key: "scan",
                                  label: "TLS report",
                                  icon: Inspect,
                                  inline: true,
                                  run: () =>
                                    router.push(
                                      tlsReportHref({ host: row.domain, port: row.port }),
                                    ),
                                },
                              ]),
                          {
                            key: "remove",
                            label: "Stop watching",
                            icon: Trash,
                            danger: true,
                            disabled: removing !== undefined,
                            run: () => void stopWatching(row),
                          },
                        ]}
                      />
                    )}
                  </div>
                </ChoiceRow>
              ))}
            </ChoiceList>
          )}
        </div>
      </FormSection>
      {/* A row for each watched name: the page's blocks under this one wait
          to know how many. */}
      <Hold until={!watched.loading} />
    </FormSections>
  )
}

/** Recent checks run oldest first. The row already names the latest result. */
export function CheckTrend({
  id,
  checkedAt,
  probe,
}: {
  id: number
  checkedAt?: string
  probe?: boolean
}) {
  const history = usePoll(
    (signal) => get<WatchedCheck[]>(`/certificates/watched/${id}/history`, undefined, signal),
    0,
    [id, checkedAt],
    { enabled: checkedAt !== undefined },
  )
  const checks = history.data ?? []
  if (checks.length < 2) return null
  const values = probe
    ? connectTimes(checks)
    : checks.flatMap((check) => (check.daysLeft === undefined ? [] : [check.daysLeft]))
  const failed = checks.filter((check) => check.error).length
  const first = values[0]
  const last = values.at(-1)
  let change: string | undefined
  if (probe) {
    const peak = Math.max(0, ...values)
    if (values.length > 1 && peak > 0) change = `recent peak ${peak} ms`
  } else if (first !== last) {
    change = `${first} to ${last} days left`
  }
  if (!change && !failed) return null
  return (
    <span className="numeric flex min-w-0 flex-wrap gap-x-2 text-hint text-muted-foreground">
      {change && <span>{change}</span>}
      {failed > 0 && <span>{plural(failed, "failed check")}</span>}
    </span>
  )
}
