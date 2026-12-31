"use client"

import { useEffect, useMemo } from "react"
import Link from "@/components/link"
import { LockClosed } from "@/components/icons"
import { certificateTone, certificateWords } from "@/lib/certificates"
import type { Certificate } from "@/lib/types"
import { cn } from "@/lib/utils"
import { useViewState } from "@/lib/view-state"
import { useAuth } from "@/hooks/use-auth"
import { Panel, PanelBody, PanelHeader } from "@/components/panel"
import { ProductLogo } from "@/components/product-logo"
import { ChoiceList, ChoiceListSkeleton, ChoiceRow } from "@/components/choice-row"
import { EmptyNote, ErrorState } from "@/components/state"
import { Button } from "@/components/ui/button"
import {
  CERTIFICATES_SHOWN,
  certificateDigest,
  certificateOrigin,
} from "@/components/proxy/certificate-digest"
import { certificateFileHref } from "@/components/proxy/certificate-paths"
import { certificateProduct } from "@/components/proxy/marks"

const TONE = { warning: "text-warning", danger: "text-destructive" } as const

/**
 * The certificates that want the reader first, each a line that opens its
 * page: whose it is, where it came from, and what it has left. The head says
 * where the whole set stands, and leads to every one of them.
 *
 * They were ticks on a ninety-day runway over five names, in a band the
 * operator asked to have removed (11 Dec 2026): a list says the same and is
 * read at a glance.
 *
 * It waits as the number of rows it drew last time, so what stands under it
 * does not move when the certificates land.
 */
export function OverviewCertificates({
  list,
  loading,
  error,
  onRetry,
  certbot,
}: {
  list?: Certificate[]
  loading: boolean
  error?: Error
  onRetry: () => void
  /** certbot is on this host, so an empty list is something to issue. */
  certbot: boolean
}) {
  const { can } = useAuth()
  const digest = useMemo(() => certificateDigest(list ?? []), [list])
  const total = list?.length ?? 0

  const [waiting, rememberWaiting] = useViewState(
    "proxy.overview.certificates.rows",
    CERTIFICATES_SHOWN,
  )
  const landed = Math.max(1, digest.shown.length)
  useEffect(() => {
    if (list && waiting !== landed) rememberWaiting(landed)
  }, [list, waiting, landed, rememberWaiting])

  return (
    <Panel aria-label="Certificates">
      <PanelHeader
        title="Certificates"
        count={
          !loading &&
          !error &&
          digest.head && (
            <span
              className={cn(
                digest.head.tone && "font-medium",
                digest.head.tone && TONE[digest.head.tone],
              )}
            >
              {digest.head.text}
            </span>
          )
        }
        link={total > 0 ? { href: "/proxy/certificates", label: "All certificates" } : undefined}
      />
      <PanelBody flush>
        {loading ? (
          <ChoiceListSkeleton rows={waiting} lines={2} className="pt-1" />
        ) : error ? (
          <ErrorState error={error} what="the certificates" onRetry={onRetry} className="mt-3" />
        ) : total === 0 ? (
          <div className="pt-1">
            <EmptyNote as="div" className="flex min-h-15 flex-col items-center justify-center py-3">
              {certbot
                ? "Every site is on plain HTTP. Issue a certificate and certbot renews it before it runs out."
                : "No certificates were found on this host."}
              <span className="mt-1.5 flex justify-center">
                <Button size="xs" variant="ghost" asChild>
                  <Link href="/proxy/certificates">
                    {certbot && can("system.admin") ? "Issue a certificate" : "Certificates"}
                  </Link>
                </Button>
              </span>
            </EmptyNote>
          </div>
        ) : (
          <ChoiceList aria-label="Certificates" className="animate-rise pt-1">
            {digest.shown.map((cert) => {
              const verdict = certificateTone(cert)
              return (
                <ChoiceRow
                  key={cert.path}
                  // The certificate's own page, named with its file so two of
                  // one name cannot be confused.
                  href={certificateFileHref(cert)}
                  verb={`Open ${cert.name}`}
                  leading={
                    <ProductLogo id={certificateProduct(cert)} size="sm" fallback={LockClosed} />
                  }
                  title={<span title={cert.name}>{cert.name}</span>}
                  description={certificateOrigin(cert)}
                  trailing={
                    <span
                      title={cert.error}
                      className={cn(
                        "numeric text-hint whitespace-nowrap",
                        verdict === "critical"
                          ? "font-medium text-destructive"
                          : verdict === "warning"
                            ? "font-medium text-warning"
                            : "text-muted-foreground",
                      )}
                    >
                      {certificateWords(cert, { form: "long" })}
                    </span>
                  }
                />
              )
            })}
          </ChoiceList>
        )}
      </PanelBody>
    </Panel>
  )
}
