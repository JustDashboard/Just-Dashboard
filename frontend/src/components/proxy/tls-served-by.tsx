"use client"

import { useState } from "react"
import Link from "next/link"
import { post } from "@/lib/api"
import { timestamp } from "@/lib/format"
import { notify } from "@/lib/toast"
import type { Certificate, ProxyReloadResult, ProxyValidation, TLSOrigin } from "@/lib/types"
import { Detail, DetailList } from "@/components/detail-list"
import { Panel, PanelBody, PanelHeader } from "@/components/panel"
import { Status, type Verdict } from "@/components/status-dot"
import { Button } from "@/components/ui/button"
import { reloadToast } from "@/components/proxy/load-proof"
import { sitePath } from "@/components/proxy/site-verbs"
import { certificateFileHref } from "@/components/proxy/certificate-paths"

const STATE: Record<TLSOrigin["state"], { verdict: Verdict; label: string }> = {
  current: { verdict: "ok", label: "Serving the current file" },
  stale: { verdict: "warning", label: "Stale, renewed on disk" },
  other: { verdict: "warning", label: "Another certificate on this host answered" },
  foreign: { verdict: "notice", label: "Not a certificate on this host" },
  unserved: { verdict: "critical", label: "No site serves this name" },
  unknown: { verdict: "notice", label: "File not traced" },
}

const MATCH: Record<NonNullable<TLSOrigin["match"]>, string> = {
  exact: "server_name, exact",
  wildcard: "server_name, wildcard",
  regex: "server_name, regular expression",
  default: "default server for the port",
}

/**
 * The site and file behind the answer. A certificate renewed on disk is not
 * what visitors get until nginx reads it again, and this is the one place the
 * file and the handshake are side by side, so the reload is offered here and
 * the scan asked again once it is done, which is how the reader sees it took.
 *
 * The reload is offered only to an account that may test and reload nginx:
 * a read-only reader of a stored report was offered one the server refuses.
 * The site opens on its own page, where a site is read; it went to the Sites
 * list's edit form.
 */
export function TLSServedBy({
  origin,
  onRescan,
  admin,
}: {
  origin: TLSOrigin
  onRescan: () => void
  /** May test and reload nginx and create a site. */
  admin: boolean
}) {
  const { reloading, reload } = useNginxReload(onRescan)
  const state = STATE[origin.state]

  return (
    <Panel>
      <PanelHeader
        title="Served by"
        actions={<Status verdict={state.verdict} label={state.label} />}
      />
      <PanelBody>
        <div className="min-w-0 space-y-4">
          <p className="text-body break-words">{origin.detail}</p>
          <DetailList>
            <Detail label="Site">
              {origin.site ? (
                <Link
                  href={sitePath(origin.site)}
                  className="font-id wrap-anywhere underline-offset-4 hover:underline"
                >
                  {origin.site}
                </Link>
              ) : (
                "none"
              )}
            </Detail>
            {origin.match && (
              <Detail label="Chosen by">
                {origin.match === "default" && !origin.defaultFlag
                  ? "first site loaded for the port, none is marked default_server"
                  : MATCH[origin.match]}
              </Detail>
            )}
            {origin.file && <CertificateFact label="File" cert={origin.file} />}
            {origin.served && <CertificateFact label="Answered with" cert={origin.served} />}
          </DetailList>
          {admin && origin.state === "stale" && (
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={() => void reload()}
              disabled={reloading}
              pending={reloading}
            >
              Reload nginx
            </Button>
          )}
          {admin && origin.state === "unserved" && (
            <Button variant="outline" size="xs" asChild>
              <Link href="/proxy/sites">Create a site on the Sites page</Link>
            </Button>
          )}
        </div>
      </PanelBody>
    </Panel>
  )
}

/**
 * Test, then reload, then scan again. The test first, so a configuration
 * nginx would refuse is shown as its own output rather than as a failed
 * reload.
 */
export function useNginxReload(onReloaded: () => void) {
  const [reloading, setReloading] = useState(false)
  const reload = async () => {
    setReloading(true)
    try {
      const test = await post<ProxyValidation>("/proxy/test", { kind: "nginx" })
      if (!test.valid) {
        notify.error("nginx refuses its configuration", undefined, {
          description: test.output.slice(0, 400),
        })
        return
      }
      const res = await post<ProxyReloadResult>("/proxy/reload", { kind: "nginx" })
      const toast = reloadToast(res.loadProof, {
        title: "nginx reloaded",
        description: "Scanning again.",
      })
      notify[toast.tone](toast.title, { description: toast.description })
      onReloaded()
    } catch (err) {
      notify.error("Reload refused", err)
    } finally {
      setReloading(false)
    }
  }
  return { reloading, reload }
}

function CertificateFact({ label, cert }: { label: string; cert: Certificate }) {
  return (
    <Detail label={label}>
      <Link
        href={certificateFileHref(cert)}
        className="font-id wrap-anywhere underline-offset-4 hover:underline"
      >
        {cert.path}
      </Link>
      {!cert.error && (
        <span className="block text-muted-foreground">
          {cert.expired ? "expired" : "expires"} {timestamp(cert.notAfter)}
        </span>
      )}
    </Detail>
  )
}
