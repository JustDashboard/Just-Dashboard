"use client"

import { ChartActivity, ShieldCheck, Warning } from "@/components/icons"
import { plural } from "@/lib/format"
import type { DNSTLSReport, DNSView } from "@/lib/types"
import { WireMark } from "@/components/wire/wire"
import { HUE } from "@/components/live-figure"
import { Panel, PanelBody, PanelHeader } from "@/components/panel"
import { GroupSection } from "@/components/network/group-section"
import { NoReading, ReadingLine, ReadingLines } from "@/components/reading-line"
import { GhostMark } from "@/components/network/dns/ghost"
import { LinkScopes } from "@/components/network/dns/link-scopes"
import {
  dnssecWords,
  failing,
  lookupWords,
  port53Of,
  type DNSShape,
} from "@/components/network/dns/reading"
import { Port53, ResolverChain } from "@/components/network/dns/resolver-chain"
import { ResolverOwnerPanel } from "@/components/network/dns/resolver-owner"
import { TLSCheck } from "@/components/network/dns/tls-check"

/**
 * The resolver as it is now: what resolved has counted, the chain a name
 * goes down, what answers on port 53, each link's own scope, the certificates
 * the upstreams present, and who owns the file programs read.
 *
 * Every block is drawn while the first read is out, at the height it had the
 * last time this browser saw it (`shape`), so the read lands in place. The
 * owner comes last because its length is the server's to decide: nothing
 * stands under it to be pushed.
 */
export function ResolverView({
  view,
  shape,
  asking,
  tls,
  onTLS,
  onChanged,
}: {
  /** Undefined while the first read is out. */
  view?: DNSView
  shape: DNSShape
  /** The lookup count rose over the last interval. */
  asking: boolean
  tls?: DNSTLSReport
  onTLS: (report: DNSTLSReport) => void
  onChanged: () => void
}) {
  const listeners = view ? port53Of(view).length : undefined
  const inFlight = view?.resolved.statistics?.currentTransactions
  return (
    <div className="flex min-w-0 flex-col gap-6 md:gap-8">
      {(view ? view.resolved.active : shape.readings) && (
        <Panel aria-label="Lookup health">
          <PanelHeader
            title="Lookup health"
            count={inFlight !== undefined ? `${inFlight.toLocaleString()} in flight` : undefined}
          />
          <PanelBody flush>
            <Readings view={view} />
          </PanelBody>
        </Panel>
      )}

      <Panel aria-label="Resolver chain">
        <PanelHeader title="Resolver chain" />
        <PanelBody flush>
          <ResolverChain view={view} asking={asking} shape={shape} />
        </PanelBody>
      </Panel>

      <GroupSection
        aria-label="Answering on port 53"
        title="Answering on port 53"
        actions={
          listeners !== undefined && (
            <span className="numeric text-hint text-muted-foreground">{listeners}</span>
          )
        }
      >
        <Port53 view={view} shape={shape} />
      </GroupSection>

      <Panel id="dns-links" data-section-pending={!view || undefined} className="scroll-mt-6">
        <PanelHeader
          title="Per-link DNS"
          actions={
            view && (
              <span className="numeric text-hint text-muted-foreground">
                {plural(view.resolved.links.length, "link")} of {view.resolved.linksTotal} with DNS
                settings
              </span>
            )
          }
        />
        <PanelBody>
          <LinkScopes view={view} rows={shape.links} onChanged={onChanged} />
        </PanelBody>
      </Panel>

      <TLSCheck report={tls} onReport={onTLS} />

      {view?.owner && <ResolverOwnerPanel owner={view.owner} />}
    </div>
  )
}

/**
 * What resolved has counted since it started: the lookups that failed or
 * timed out among those it made, with what the cache did, and the verdicts
 * DNSSEC reached. They were two of four grey tiles; said as lines, a failure
 * is a sentence in amber and a bogus answer one in red, on the marks the
 * rest of the product's readings stand on.
 */
function Readings({ view }: { view?: DNSView }) {
  if (!view) {
    return (
      <ReadingLines reflow aria-hidden className="xl:grid-cols-1 2xl:grid-cols-2">
        {["Lookups", "DNSSEC"].map((name) => (
          <ReadingLine key={name} mark={<GhostMark size="md" />} name={name}>
            <NoReading>Reading…</NoReading>
          </ReadingLine>
        ))}
      </ReadingLines>
    )
  }
  const { resolved } = view
  const stats = resolved.statistics
  const unavailable = resolved.statisticsError ?? "no resolver statistics"
  const troubled = stats ? failing(stats) : false
  return (
    // With the views beside the page, two columns at `xl` cut off both the
    // failure count and the cache breakdown.
    <ReadingLines reflow className="xl:grid-cols-1 2xl:grid-cols-2">
      <ReadingLine
        mark={
          troubled ? (
            <WireMark size="md" tone="warning" shape="round">
              <Warning aria-hidden />
            </WireMark>
          ) : (
            <WireMark size="md" hue={HUE.net}>
              <ChartActivity aria-hidden />
            </WireMark>
          )
        }
        name="Lookups"
        hint={
          stats ? (
            <>
              {stats.cacheHits.toLocaleString()} from cache · {stats.cacheMisses.toLocaleString()}{" "}
              upstream
              <span className="max-sm:hidden"> · {stats.cacheSize.toLocaleString()} held</span>
            </>
          ) : (
            unavailable
          )
        }
      >
        {stats ? (
          <span className={troubled ? "numeric text-warning" : "numeric"}>
            {lookupWords(stats)}
          </span>
        ) : (
          <NoReading>No reading</NoReading>
        )}
      </ReadingLine>
      <ReadingLine
        mark={
          stats && stats.dnssecBogus > 0 ? (
            <WireMark size="md" tone="danger" shape="round">
              <Warning aria-hidden />
            </WireMark>
          ) : (
            <WireMark size="md" hue={HUE.mem}>
              <ShieldCheck aria-hidden />
            </WireMark>
          )
        }
        name={
          <span className="truncate @max-3xs/readings:whitespace-normal">
            DNSSEC · set to {resolved.global.dnssec || "resolved's default"}
          </span>
        }
        hint={
          stats
            ? `${stats.dnssecInsecure.toLocaleString()} unsigned · ${stats.dnssecIndeterminate.toLocaleString()} indeterminate`
            : unavailable
        }
      >
        {stats ? (
          <span className={stats.dnssecBogus > 0 ? "numeric text-destructive" : "numeric"}>
            {dnssecWords(stats)}
          </span>
        ) : (
          <NoReading>No reading</NoReading>
        )}
      </ReadingLine>
    </ReadingLines>
  )
}
