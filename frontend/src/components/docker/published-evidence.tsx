"use client"

import { useState } from "react"
import Link from "@/components/link"
import { Bone } from "@/components/bone"
import { ChoiceList, ChoiceListSkeleton, ChoiceRow } from "@/components/choice-row"
import { Detail, DetailList } from "@/components/detail-list"
import { ConfigurationFacts, ConfigurationGroup } from "@/components/docker/docker-configuration"
import { Modal } from "@/components/modal"
import {
  EVIDENCE_KIND,
  EvidenceKinds,
  EvidenceMark,
  ownerHref,
} from "@/components/network/path-report"
import { Section } from "@/components/section"
import { EmptyNote } from "@/components/state"
import { Button } from "@/components/ui/button"
import { timestamp } from "@/lib/format"
import type { PathEvidence, PathResult } from "@/lib/network/investigator-types"
import type { PortExposure } from "@/lib/types"
import { cn } from "@/lib/utils"
import { hostBinding } from "./published-binding"
import { layerReading } from "./published-readings"

/**
 * The investigator's source describes the question asked of the host. For
 * a loopback publication, "Outside this host" would imply a way in that
 * Docker does not provide. Lead with the binding and keep the evidence
 * separate from the limits of this read.
 */
export function PublishedEvidence({
  result,
  publication,
}: {
  result?: PathResult
  publication?: PortExposure
}) {
  const [selected, select] = useState<string>()
  const item = result?.evidence.find((layer) => layer.id === selected)
  return (
    <div className="@container min-w-0">
      <div className="grid min-w-0 items-start gap-8 @4xl:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] @4xl:grid-rows-[auto_1fr] @4xl:gap-x-10">
        <Section title="Port mapping">
          <ConfigurationGroup className="wrap-anywhere">
            <ConfigurationFacts>
              <Detail label="Host binding" mono>
                {publication ? hostBinding(publication) : <Bone className="w-32" />}
              </Detail>
              <Detail label="Container port" mono>
                {publication ? (
                  `${publication.containerPort}/${publication.protocol}`
                ) : (
                  <Bone className="w-16" />
                )}
              </Detail>
              <Detail label="Target address" mono>
                {result ? result.scope.address || "Unknown" : <Bone className="w-24" />}
              </Detail>
            </ConfigurationFacts>
            <p className="border-t border-hairline py-3 text-body">
              {!publication ? (
                <>
                  <Bone className="w-full" />
                  <Bone className="w-2/3" />
                </>
              ) : publication.scope === "loopback" ? (
                "Only this server can connect directly. A proxy can still forward requests to this port."
              ) : (
                "The binding alone cannot confirm access from outside this server."
              )}
            </p>
          </ConfigurationGroup>
        </Section>
        <Section
          title="Path evidence"
          count={result?.evidence.length}
          className="@4xl:col-start-2 @4xl:row-span-2 @4xl:row-start-1"
        >
          {!result ? (
            <ChoiceListSkeleton rows={9} lines={2} />
          ) : !result.evidence.length ? (
            <EmptyNote>No evidence returned for this port.</EmptyNote>
          ) : (
            <ChoiceList aria-label="Path layers">
              {result.evidence.map((layer) => (
                <ChoiceRow
                  key={layer.id}
                  leading={<EvidenceMark item={layer} size="sm" />}
                  title={layer.title}
                  verb={`Inspect ${layer.title}`}
                  description={
                    <span
                      className={cn(
                        ["mismatch", "competing", "unavailable"].includes(layer.state) &&
                          "text-warning",
                      )}
                    >
                      {layerReading(layer, result.scope.port)}
                    </span>
                  }
                  trailing={
                    <span className="w-16 text-right text-hint text-muted-foreground">
                      {EVIDENCE_KIND[layer.basis].word}
                    </span>
                  }
                  onSelect={() => select(layer.id)}
                />
              ))}
            </ChoiceList>
          )}
        </Section>
        <Section
          title="Trace scope"
          count={result && <time dateTime={result.endedAt}>{timestamp(result.endedAt)}</time>}
        >
          {result && (
            <ConfigurationGroup className="gap-3 py-4">
              <EvidenceKinds evidence={result.evidence} />
              <p className="text-body wrap-anywhere">{result.comparison}</p>
              <Limits lines={result.scope.limitations} />
            </ConfigurationGroup>
          )}
        </Section>
      </div>
      {item && <LayerDetails item={item} close={() => select(undefined)} />}
    </div>
  )
}

function Limits({ lines }: { lines: string[] }) {
  if (!lines?.length) return null
  return (
    <ul className="list-disc space-y-2 pl-4 text-hint wrap-anywhere text-muted-foreground">
      {lines.map((line, index) => (
        <li key={index}>{line}</li>
      ))}
    </ul>
  )
}

/** A layer can carry sixteen long firewall rules. Keep the reading and
 * scroll position intact when inspecting them, including on a phone. */
function LayerDetails({ item, close }: { item: PathEvidence; close: () => void }) {
  const kind = EVIDENCE_KIND[item.basis].word
  const state = item.state.replaceAll("_", " ")
  return (
    <Modal
      open
      onOpenChange={(open) => {
        if (!open) close()
      }}
      title={item.title}
      initialFocus="body"
      footer={
        item.ownerPath && (
          <Button asChild variant="outline" size="sm">
            <Link href={ownerHref(item.ownerPath)}>Open {item.owner}</Link>
          </Button>
        )
      }
    >
      <div className="space-y-5 wrap-anywhere">
        <p className="text-body">{item.summary || "No evidence returned for this layer."}</p>
        <DetailList stackOnNarrow>
          <Detail label="Evidence">
            {kind}
            {state !== item.basis && ` · ${state}`}
          </Detail>
          <Detail label="Source">
            {item.owner} · {item.scope}
          </Detail>
          <Detail label="Collected">
            <time dateTime={item.checkedAt}>{timestamp(item.checkedAt)}</time>
          </Detail>
        </DetailList>
        {item.facts.length > 0 && (
          <DetailList stackOnNarrow ruled size="body">
            {item.facts.map((fact, index) => (
              <Detail key={index} label={fact.label} mono>
                {fact.value || "Unknown"}
              </Detail>
            ))}
          </DetailList>
        )}
        <Limits lines={item.limitations} />
      </div>
    </Modal>
  )
}
