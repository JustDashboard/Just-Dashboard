"use client"

import { useState } from "react"
import Link from "next/link"
import { useParams } from "next/navigation"
import { Globe, Warning } from "@/components/icons"
import { ApiError, get, post } from "@/lib/api"
import { notify } from "@/lib/toast"
import { decodeSegment } from "@/lib/route-params"
import { useAuth } from "@/hooks/use-auth"
import { usePoll } from "@/hooks/use-poll"
import type { DeploymentDNSRecordPlan } from "@/lib/types"
import { FormNote } from "@/components/form"
import { BackLink } from "@/components/page"
import { Well } from "@/components/panel"
import { EmptyState, ErrorState, NeedsAdmin, Notice } from "@/components/state"
import { LoadingRows } from "@/components/loading"
import { Status } from "@/components/status-dot"
import { Button } from "@/components/ui/button"
import { Workspace, WorkspaceHelp } from "@/components/workspace/workspace"
import { useProject } from "@/components/deploy/project-context"
import {
  byHand,
  changeTone,
  changeVerb,
  currentLine,
  managedLine,
  opensCertificates,
  recordButton,
  recordState,
  refusalTitle,
  setLine,
  ttlLabel,
  whereLine,
} from "@/components/deploy/settings/dns-record-model"

/**
 * A domain's DNS record, `/deploy/[id]/settings/domains/record/[hostname]` —
 * what the name should hold, what its zone holds, and the press that writes
 * it with the DNS credentials saved under Certificates.
 *
 * It was a sheet over the Domains settings until 0.9.22, opened by
 * `?record=`, which now lands here. It is a page in the project's frame, with
 * the way back to Domains and room for the whole record.
 *
 * Opening it asks the server for the dry run: A and AAAA to this server's
 * public addresses, or for a name served through Cloudflare Tunnel a proxied
 * CNAME to the tunnel. The zone and provider appear once above the records,
 * each beside what the zone holds now and, when this dashboard wrote them
 * before, who did and when. The one button says what it does in the dry run's
 * words — create, correct, or replace a record not written here — and nothing
 * is written until it is pressed. What cannot be written from here is a
 * notice with the server's sentence, leading to Certificates when saving a
 * provider's token is the answer.
 */
export function DNSRecordPage() {
  const project = useProject()
  const { can } = useAuth()
  const params = useParams<{ hostname: string }>()
  const hostname = decodeSegment(params.hostname)
  const projectId = project.projectId
  const back = `/deploy/${projectId}/settings/domains`

  return (
    <Workspace name="DNS record" stateKey="deploy.dns-record">
      <div className="min-w-0 space-y-5">
        <div className="flex items-center justify-between gap-2 text-hint text-muted-foreground">
          <BackLink href={back}>Domains</BackLink>
          <span className="max-sm:hidden">
            <WorkspaceHelp />
          </span>
        </div>
        {can("system.admin") ? (
          <DNSRecord key={hostname} projectId={projectId} hostname={hostname} />
        ) : (
          <NeedsAdmin
            what="DNS records"
            why="A record is read and written with the DNS credentials saved under Certificates."
          />
        )}
      </div>
    </Workspace>
  )
}

function DNSRecord({ projectId, hostname }: { projectId: number; hostname: string }) {
  const path = `/deploy/${projectId}/domains/${encodeURIComponent(hostname)}/dns-record`
  // Asked once as the page opens on a name, never polled: each read asks
  // the provider's API with the saved credentials.
  const dryRun = usePoll((signal) => get<DeploymentDNSRecordPlan>(path, undefined, signal), 0, [
    path,
  ])
  // What the write answered, which is the page's until it is asked again.
  const [written, setWritten] = useState<DeploymentDNSRecordPlan>()
  const [writing, setWriting] = useState(false)
  const plan = written?.hostname === hostname ? written : dryRun.data

  const write = async () => {
    if (!plan) return
    setWriting(true)
    try {
      const answer = await post<DeploymentDNSRecordPlan>(
        path,
        plan.foreign ? { replace: true } : undefined,
      )
      setWritten(answer)
      notify.success("DNS record written")
    } catch (failure) {
      notify.error("Could not write the record", failure)
      setWritten(undefined)
      dryRun.refresh()
    } finally {
      setWriting(false)
    }
  }

  const shown = plan?.hostname === hostname ? plan : undefined
  const state = shown ? recordState(shown) : undefined
  const managed = shown ? managedLine(shown.managed) : null
  const where = shown ? whereLine(shown) : null

  // A name this project does not serve (removed, or an old link) is not
  // there, with the way back, rather than a read to retry; its name is the
  // empty state's title, not a heading above it as well. Only the server's
  // own word: another 404 (a project gone under the page) is an error.
  if (dryRun.error instanceof ApiError && dryRun.error.code === "domain_not_found" && !shown)
    return (
      <EmptyState
        icon={Globe}
        title={`No domain named ${hostname}`}
        description="It was removed from this project, or the link names one it never had."
        action={
          <Link
            href={`/deploy/${projectId}/settings/domains`}
            className="rounded-sm text-body font-medium text-brand focus-ring hover:underline"
          >
            Back to Domains
          </Link>
        }
      />
    )
  return (
    <section
      aria-label={`DNS record for ${hostname}`}
      className="settings-column grid grid-cols-1 items-center gap-5 sm:grid-cols-main-end"
    >
      <h2 className="min-w-0 font-mono text-lg/6 font-semibold tracking-tight break-all">
        {hostname}
      </h2>
      {dryRun.error && !shown ? (
        <ErrorState
          error={dryRun.error}
          onRetry={dryRun.refresh}
          retryable
          className="col-span-full"
        />
      ) : !shown || !state ? (
        <LoadingRows rows={3} className="col-span-full" />
      ) : (
        <div className="col-span-full min-w-0 space-y-5 wrap-anywhere">
          <div className="space-y-1.5">
            <div className="flex min-w-0 flex-wrap items-center justify-between gap-3">
              <p className="text-body font-medium">DNS record</p>
              <Status
                key={state.label}
                tone={state.tone}
                label={state.label}
                className="animate-rise"
              />
            </div>
            {where && <FormNote>{where}</FormNote>}
            {/* The summary repeats every proposed address. Keep its warning
                about overwriting another owner's record beside the plan. */}
            {shown.writable && shown.foreign && (
              <FormNote tone="warning">
                This replaces a record the dashboard did not write.
              </FormNote>
            )}
          </div>

          {shown.changes.length > 0 && (
            <ul aria-label="Records" className="space-y-3">
              {shown.changes.map((change) => {
                const now = currentLine(change)
                const values = change.want.length > 0 ? change.want : change.current
                return (
                  <li
                    key={`${change.type}:${change.action}`}
                    className="min-w-0 animate-rise space-y-1"
                  >
                    <div className="flex min-w-0 items-center justify-between gap-3 text-xs">
                      <span className="text-muted-foreground">
                        {[
                          ttlLabel(change.ttl ?? change.currentTtl),
                          change.proxied ? "Proxied" : "",
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </span>
                      <Status tone={changeTone(change)} label={changeVerb(change)} />
                    </div>
                    <Well className="min-w-0 py-2 break-all whitespace-pre-wrap">
                      {setLine({ type: change.type, name: change.name, values })}
                    </Well>
                    {now && (
                      <FormNote tone={change.action === "stale" ? "warning" : "default"}>
                        {now}
                      </FormNote>
                    )}
                  </li>
                )
              })}
            </ul>
          )}

          {byHand(shown).length > 0 && (
            <ul aria-label="Records to create by hand" className="space-y-3">
              {byHand(shown).map((set) => (
                <li key={set.type} className="min-w-0 space-y-1">
                  <div className="flex min-w-0 items-center justify-between gap-3 text-xs">
                    <span className="text-muted-foreground">
                      {[ttlLabel(set.ttl), set.proxied ? "Proxied" : ""]
                        .filter(Boolean)
                        .join(" · ")}
                    </span>
                    <Status tone="warning" label="To create by hand" />
                  </div>
                  <Well className="min-w-0 py-2 break-all whitespace-pre-wrap">{setLine(set)}</Well>
                </li>
              ))}
            </ul>
          )}

          {managed && <p className="text-hint text-foreground">{managed}</p>}

          {shown.refusal && (
            <Notice
              tone="warning"
              icon={Warning}
              title={refusalTitle(shown)}
              className="animate-rise"
            >
              {shown.refusal}{" "}
              {opensCertificates(shown) && (
                <Link
                  href="/proxy/certificates"
                  className="text-foreground underline underline-offset-4"
                >
                  Open Certificates
                </Link>
              )}
              {shown.refusalCode === "tunnel_not_connected" && (
                <Link href="/proxy/tunnel" className="text-foreground underline underline-offset-4">
                  Open Cloudflare Tunnel
                </Link>
              )}
            </Notice>
          )}
        </div>
      )}
      {shown?.writable && (
        <Button
          size="sm"
          className="sm:col-start-2 sm:row-start-1"
          onClick={() => void write()}
          pending={writing}
        >
          {recordButton(shown)}
        </Button>
      )}
    </section>
  )
}
