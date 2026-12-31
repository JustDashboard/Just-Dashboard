"use client"

import { useState } from "react"
import { useParams } from "next/navigation"
import { TextLink } from "@/components/inline-link"
import { Globe, Warning } from "@/components/icons"
import { ApiError, get, post } from "@/lib/api"
import { useBreakpoint } from "@/lib/breakpoints"
import { notify } from "@/lib/toast"
import { cn } from "@/lib/utils"
import { decodeSegment } from "@/lib/route-params"
import { useAuth } from "@/hooks/use-auth"
import { usePoll } from "@/hooks/use-poll"
import type { DeploymentDNSRecordPlan } from "@/lib/types"
import { FormNote } from "@/components/form"
import { BackLink } from "@/components/page"
import { SettingSection } from "@/components/settings/setting-card"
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
  const wide = useBreakpoint("sm")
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
          <TextLink
            href={`/deploy/${projectId}/settings/domains`}
            className="text-body font-medium"
          >
            Back to Domains
          </TextLink>
        }
      />
    )
  const command = shown?.writable && (
    <Button size="sm" className="max-sm:w-full" onClick={() => void write()} pending={writing}>
      {recordButton(shown)}
    </Button>
  )
  return (
    <section aria-label={`DNS record for ${hostname}`} className="settings-column wrap-anywhere">
      <SettingSection
        title="DNS record"
        state={
          <>
            <span className="font-id">{hostname}</span>
            {where && ` · ${where}`}
          </>
        }
        status={
          state && (
            <Status
              key={state.label}
              tone={state.tone}
              label={state.label}
              className="animate-rise"
            />
          )
        }
        actions={wide && command}
      >
        {dryRun.error && !shown ? (
          <ErrorState error={dryRun.error} onRetry={dryRun.refresh} retryable />
        ) : !shown ? (
          <LoadingRows rows={3} />
        ) : (
          <>
            {/* The summary repeats every proposed address. Keep its warning
                about overwriting another owner's record beside the plan. */}
            {shown.writable && shown.foreign && (
              <FormNote tone="warning">
                This replaces a record the dashboard did not write.
              </FormNote>
            )}
            {shown.changes.length > 0 && (
              <ul aria-label="Records" className="divide-y divide-hairline">
                {shown.changes.map((change) => (
                  <RecordRow
                    key={`${change.type}:${change.action}`}
                    line={setLine({
                      type: change.type,
                      name: change.name,
                      values: change.want.length > 0 ? change.want : change.current,
                    })}
                    status={<Status tone={changeTone(change)} label={changeVerb(change)} />}
                    ttl={ttlLabel(change.ttl ?? change.currentTtl)}
                    proxied={change.proxied}
                    now={currentLine(change)}
                    stale={change.action === "stale"}
                  />
                ))}
              </ul>
            )}
            {byHand(shown).length > 0 && (
              <ul aria-label="Records to create by hand" className="divide-y divide-hairline">
                {byHand(shown).map((set) => (
                  <RecordRow
                    key={set.type}
                    line={setLine(set)}
                    status={<Status tone="warning" label="To create by hand" />}
                    ttl={ttlLabel(set.ttl)}
                    proxied={set.proxied}
                  />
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
                  <TextLink href="/proxy/certificates" className="text-foreground">
                    Open Certificates
                  </TextLink>
                )}
                {shown.refusalCode === "tunnel_not_connected" && (
                  <TextLink href="/proxy/tunnel" className="text-foreground">
                    Open Cloudflare Tunnel
                  </TextLink>
                )}
              </Notice>
            )}
            {/* On a phone the records are read before the command that writes them. */}
            {!wide && command}
          </>
        )}
      </SettingSection>
    </section>
  )
}

/** One record: the line it should hold with what happens to it, then how long it is kept and what is there now. */
function RecordRow({
  line,
  status,
  ttl,
  proxied,
  now,
  stale,
}: {
  line: string
  status: React.ReactNode
  ttl?: string | null
  proxied?: boolean
  now?: string | null
  stale?: boolean
}) {
  const terms = [ttl, proxied ? "Proxied" : ""].filter(Boolean).join(" · ")
  return (
    <li className="min-w-0 animate-rise space-y-1 py-3 first:pt-0 last:pb-0">
      <div className="flex min-w-0 items-start justify-between gap-3 @max-md:flex-wrap @max-md:gap-y-1">
        <code className="text-code min-w-0 font-mono wrap-anywhere whitespace-pre-wrap">
          {line}
        </code>
        <span className="shrink-0 text-xs">{status}</span>
      </div>
      <p className="text-hint text-muted-foreground">
        {terms && <span>{terms}</span>}
        {terms && now && <span aria-hidden> · </span>}
        {now && <span className={cn("wrap-anywhere", stale && "text-warning")}>{now}</span>}
      </p>
    </li>
  )
}
