"use client"

import { useState } from "react"
import Link from "next/link"
import { useParams, useRouter } from "next/navigation"
import { Globe, Warning } from "@/components/icons"
import { ApiError, get, post } from "@/lib/api"
import { notify } from "@/lib/toast"
import { decodeSegment } from "@/lib/route-params"
import { useAuth } from "@/hooks/use-auth"
import { usePoll } from "@/hooks/use-poll"
import type { DeploymentDNSRecordPlan } from "@/lib/types"
import { BackLink } from "@/components/page"
import { Well } from "@/components/panel"
import { Rail, RailLine, RailName, RailRow } from "@/components/rail"
import { EmptyState, ErrorState, NeedsAdmin, Notice } from "@/components/state"
import { LoadingRows } from "@/components/loading"
import { Status } from "@/components/status-dot"
import { Button } from "@/components/ui/button"
import { StepArrows, stepCommands, useSiblingSteps } from "@/components/detail-page"
import { Workspace } from "@/components/workspace/workspace"
import { useProject } from "@/components/deploy/project-context"
import {
  byHand,
  changeTone,
  changeVerb,
  currentLine,
  managedLine,
  opensCertificates,
  recordButton,
  recordHref,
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
 * the way back to Domains and from `xl` the project's other saved names beside
 * it as a rail; on a phone it is the one pane.
 *
 * Opening it asks the server for the dry run: A and AAAA to this server's
 * public addresses, or for a name served through Cloudflare Tunnel a proxied
 * CNAME to the tunnel, each beside what the zone holds now, then the zone and
 * provider they would be written through and, when this dashboard wrote them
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
  const names = (project.configuration?.domains ?? []).map((domain) => domain.hostname)
  const router = useRouter()
  const current = names.find((name) => name.toLowerCase() === hostname.toLowerCase())
  // The arrows and Alt+↑/↓ walk the rail's names, as on every detail page;
  // on a phone, where the rail is not drawn, they are the way to the next.
  const steps = useSiblingSteps(names, current, (name) => router.push(recordHref(projectId, name)))

  return (
    <Workspace
      name="DNS record"
      stateKey="deploy.dns-record"
      commands={stepCommands("domain", steps)}
    >
      <div className="grid min-w-0 items-start gap-x-6 gap-y-4 xl:grid-cols-[auto_minmax(0,1fr)]">
        {/* The item before the rail in the document, the rail first on screen. */}
        <div className="min-w-0 space-y-5 xl:col-start-2 xl:row-start-1">
          <div className="flex min-w-0 items-center justify-between gap-3">
            <p className="text-hint text-muted-foreground">
              <BackLink href={back}>Domains</BackLink>
            </p>
            <StepArrows what="domain" previous={steps.previous} next={steps.next} />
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
        <Rail
          slot="dns-record-rail"
          label="Domains"
          className="xl:sticky xl:top-4 xl:col-start-1 xl:row-start-1 xl:max-h-[calc(100dvh-12rem)] xl:self-start"
          caption={
            !project.configuration
              ? "Reading the domains…"
              : `${names.length} ${names.length === 1 ? "name" : "names"}`
          }
          rows={names}
          keyOf={(name) => name}
          current={(name) => name.toLowerCase() === hostname.toLowerCase()}
          loading={!project.configuration}
          row={(name, on) => (
            <RailRow
              item={name}
              name={name}
              current={on}
              href={recordHref(projectId, name)}
              mark={
                <span className="flex size-7 items-center justify-center rounded-md border bg-card text-muted-foreground">
                  <Globe aria-hidden className="size-4" />
                </span>
              }
            >
              <RailName current={on} mono>
                {name}
              </RailName>{" "}
              <RailLine>DNS record</RailLine>
            </RailRow>
          )}
        />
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
      className="flex max-w-3xl min-w-0 flex-col gap-5"
    >
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-3">
        <h2 className="min-w-0 truncate font-mono text-lg/6 font-semibold tracking-tight">
          {hostname}
        </h2>
        {shown?.writable && (
          <Button size="sm" onClick={() => void write()} pending={writing}>
            {recordButton(shown)}
          </Button>
        )}
      </div>
      {dryRun.error && !shown ? (
        <ErrorState error={dryRun.error} onRetry={dryRun.refresh} retryable />
      ) : !shown || !state ? (
        <LoadingRows rows={3} />
      ) : (
        <div className="space-y-5">
          <div className="space-y-1.5">
            <div className="flex min-w-0 items-center justify-between gap-3">
              <p className="text-body font-medium">DNS record</p>
              <Status
                key={state.label}
                tone={state.tone}
                label={state.label}
                className="animate-rise"
              />
            </div>
            {/* A refusal is the notice's sentence below, said once. */}
            {!shown.refusal && (
              <p className="text-hint leading-relaxed text-muted-foreground">{shown.summary}</p>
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
                        {[ttlLabel(change.ttl), change.proxied ? "Proxied" : ""]
                          .filter(Boolean)
                          .join(" · ")}
                      </span>
                      <Status tone={changeTone(change)} label={changeVerb(change)} />
                    </div>
                    <Well className="min-w-0 py-2 break-all whitespace-pre-wrap">
                      {setLine({ type: change.type, name: change.name, values })}
                    </Well>
                    {now && <p className="text-hint text-muted-foreground">{now}</p>}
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

          {(where || managed) && (
            <div className="space-y-1 text-hint text-muted-foreground">
              {where && <p>{where}</p>}
              {managed && <p className="text-foreground">{managed}</p>}
            </div>
          )}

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
    </section>
  )
}
