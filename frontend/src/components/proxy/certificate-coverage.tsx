"use client"

import { useMemo } from "react"
import { useRouter } from "next/navigation"
import type { CertificateCoverage, CoveredName } from "@/lib/types"
import { Panel, PanelBody, PanelHeader } from "@/components/panel"
import { Row, RowList } from "@/components/row-list"
import { ErrorState } from "@/components/state"
import { LoadingRows } from "@/components/loading"
import { Status, type DotTone } from "@/components/status-dot"
import { Button } from "@/components/ui/button"
import type { PollState } from "@/hooks/use-poll"
import { useProxyRead } from "@/components/proxy/proxy-context"
import { certificatesHref, sheetRedirect } from "@/components/proxy/certificate-paths"

const STATE: Record<CoveredName["state"], { tone: DotTone; label: string }> = {
  served: { tone: "running", label: "Covered" },
  wrong: { tone: "danger", label: "Not covered" },
  unknown: { tone: "unknown", label: "Per request" },
  available: { tone: "notice", label: "HTTP only" },
  uncovered: { tone: "warning", label: "No certificate" },
}

/** Worst first: a name browsers refuse, then one nothing covers. */
const ORDER: CoveredName["state"][] = ["wrong", "uncovered", "available", "unknown", "served"]

/**
 * Every server name against the certificate that covers it, and the
 * certificates no server block or stream names.
 */
export function CertificateCoveragePanel({
  coverage,
  onIssue,
}: {
  coverage: PollState<CertificateCoverage>
  onIssue?: (names: string[]) => void
}) {
  // A certificate in either list opens on its own page; it opened the sheet
  // over the list at ?cert= before a certificate had one.
  const router = useRouter()
  const certs = useProxyRead("certs")
  const select = (path: string) =>
    router.push(sheetRedirect(certs.data, path) ?? certificatesHref())
  const names = useMemo(
    () =>
      [...(coverage.data?.names ?? [])].sort(
        (a, b) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state),
      ),
    [coverage.data],
  )
  const uncovered = [...new Set(names.filter((n) => n.state === "uncovered").map((n) => n.name))]
  const unused = coverage.data?.unused

  return (
    <Panel>
      <PanelHeader
        title="Coverage"
        actions={
          onIssue &&
          uncovered.length > 0 && (
            <Button size="sm" variant="outline" onClick={() => onIssue(uncovered)}>
              Issue for these
            </Button>
          )
        }
      />
      <PanelBody flush>
        {coverage.loading && !coverage.data ? (
          <LoadingRows rows={3} />
        ) : coverage.error ? (
          <ErrorState error={coverage.error} onRetry={coverage.refresh} />
        ) : coverage.data ? (
          <>
            {names.length === 0 ? (
              <p className="py-3 text-body text-muted-foreground">
                No server block names a host a certificate can cover.
              </p>
            ) : (
              <RowList aria-label="Server names">
                {names.map((row) => {
                  const state = STATE[row.state]
                  const path = row.certificate
                  return (
                    <li key={`${row.name}:${row.file}:${row.line}`}>
                      <Row
                        title={<span className="font-id">{row.name}</span>}
                        subtitle={[
                          `${row.site}:${row.line}`,
                          row.certificateName &&
                            (row.state === "available"
                              ? `${row.certificateName} covers it`
                              : row.certificateName),
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                        trailing={<Status tone={state.tone} label={state.label} />}
                        onClick={path ? () => select(path) : undefined}
                      />
                    </li>
                  )
                })}
              </RowList>
            )}
            <p className="eyebrow pt-5 pb-1">Named by nothing</p>
            {unused === null ? (
              <p className="text-hint text-muted-foreground">
                Which certificates nothing uses is known only from nginx -T.
              </p>
            ) : unused && unused.length > 0 ? (
              <RowList aria-label="Certificates no site uses">
                {unused.map((cert) => (
                  <li key={cert.path}>
                    <Row
                      title={cert.name}
                      mono
                      subtitle={
                        cert.disabledSites?.length
                          ? `${cert.domains.join(", ")} · named by disabled ${cert.disabledSites.join(", ")}`
                          : cert.domains.join(", ")
                      }
                      trailing={cert.expired ? <Status tone="danger" label="Expired" /> : undefined}
                      onClick={() => select(cert.path)}
                    />
                  </li>
                ))}
              </RowList>
            ) : (
              <p className="text-hint text-muted-foreground">
                Every listed certificate is named by a server block, a stream or the Caddyfile.
              </p>
            )}
            {coverage.data.configNote && (
              <p className="pt-2 text-hint text-muted-foreground">{coverage.data.configNote}</p>
            )}
          </>
        ) : null}
      </PanelBody>
    </Panel>
  )
}
