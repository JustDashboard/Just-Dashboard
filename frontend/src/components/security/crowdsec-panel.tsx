"use client"

import { useState } from "react"
import { post } from "@/lib/api"
import { relativeTime } from "@/lib/format"
import { notify } from "@/lib/toast"
import type { CrowdSecView } from "@/lib/types"
import type { PollState } from "@/hooks/use-poll"
import { useAuth } from "@/hooks/use-auth"
import { Fact } from "@/components/fact-line"
import type { Finding } from "@/components/finding-list"
import { NeedsAttention } from "@/components/security/attention"
import { ErrorState, Notice } from "@/components/state"
import { Status } from "@/components/status-dot"
import { EngineHead } from "@/components/security/engine-head"
import {
  engineFacts,
  EngineHolding,
  EngineMissing,
  useEngineJob,
} from "@/components/security/engine-parts"
import { ENFORCEMENT, enforcementOf } from "@/components/security/enforcement"
import {
  crowdsecFacts,
  crowdsecFindings,
  type CrowdSecFinding,
} from "@/components/security/crowdsec-model"
import {
  AcquisitionTable,
  AlertsTable,
  BouncersTable,
  DecisionsTable,
  HubTable,
  useRelease,
} from "@/components/security/crowdsec-tables"

const CROWDSEC_UNIT = "crowdsec.service"

/**
 * CrowdSec, the half of intrusion prevention fail2ban cannot do: it takes in
 * what other servers saw, and hands every decision to a bouncer that drops
 * the traffic. A reading view on one column: the engine's line, what is wrong
 * and the button that fixes each, then the decisions, what this server's own
 * scenarios caught, and the bouncers and sources small beside each other.
 * Nothing is drawn for a part with nothing in it.
 *
 * It opened on a row of reading tiles and a wired picture of the bouncers,
 * and every bouncer read as "key not valid" because cscli stopped printing
 * the field the server read: the verdict now comes from the server's evidence
 * and says what to do, as one finding.
 */
export function CrowdSecPanel({
  view,
  onChanged,
}: {
  view: PollState<CrowdSecView>
  onChanged: () => void
}) {
  const data = view.data
  if (!data) {
    if (view.error) return <ErrorState error={view.error} onRetry={view.refresh} what="CrowdSec" />
    return <EngineHolding id="crowdsec" name="CrowdSec" />
  }
  if (!data.installed) return <CrowdSecMissing view={data} onChanged={onChanged} />
  return <CrowdSecReading view={data} onChanged={onChanged} />
}

function CrowdSecMissing({ view, onChanged }: { view: CrowdSecView; onChanged: () => void }) {
  if (view.container) {
    return (
      <Notice title="CrowdSec runs in a container" data-slot="crowdsec-container">
        <span className="font-mono">{view.container}</span> runs crowdsecurity/crowdsec; this page
        reads a CrowdSec installed on the host, and asks that container nothing.
      </Notice>
    )
  }
  return (
    <EngineMissing
      id="crowdsec"
      name="CrowdSec"
      pkg="crowdsec"
      hint={view.install}
      onInstalled={onChanged}
    >
      It bans what other servers saw attacking them before it reaches this one, and its bouncers
      drop the traffic at the firewall or the proxy.
    </EngineMissing>
  )
}

function CrowdSecReading({ view, onChanged }: { view: CrowdSecView; onChanged: () => void }) {
  const verdict = ENFORCEMENT[enforcementOf(view)]
  const findings = crowdsecFindings(view)
  return (
    <div className="flex min-w-0 flex-col gap-6 md:gap-8" data-slot="crowdsec-view">
      <EngineHead
        id="crowdsec"
        name="CrowdSec"
        state={
          view.active ? (
            <Status verdict={verdict.verdict} label={verdict.label} />
          ) : (
            <Status tone="warning" label="stopped" />
          )
        }
        facts={
          <>
            {engineFacts(crowdsecFacts(view))}
            {view.active && view.activeSince && (
              <Fact>
                <span title={view.activeSince}>
                  since {relativeTime(view.activeSince).replace(/ ago$/, "")}
                </span>
              </Fact>
            )}
          </>
        }
      />
      <CrowdSecFindings view={view} findings={findings} onChanged={onChanged} />
      {view.error && (
        <Notice tone="warning" title="Part of CrowdSec could not be read">
          {view.error}
        </Notice>
      )}
      <DecisionsTable view={view} onChanged={onChanged} />
      <AlertsTable view={view} />
      {(view.bouncers.length > 0 || (view.acquisition ?? []).length > 0) && (
        <div className="grid min-w-0 gap-6 md:gap-8 2xl:grid-cols-2">
          <BouncersTable view={view} />
          <AcquisitionTable view={view} />
        </div>
      )}
      <HubTable view={view} />
    </div>
  )
}

/**
 * The findings with their buttons. Each button is the fix itself where the
 * page can make it (a start, a restart, an install, a job), and the one
 * console every job streams into sits under the list.
 */
function CrowdSecFindings({
  view,
  findings,
  onChanged,
}: {
  view: CrowdSecView
  findings: CrowdSecFinding[]
  onChanged: () => void
}) {
  const { can } = useAuth()
  const admin = can("system.admin")
  const job = useEngineJob(onChanged)
  const { allowed: canRelease, release, dialog } = useRelease(onChanged)
  const [pending, setPending] = useState<string | null>(null)
  // A job's console stays while it runs and after: the read it refreshes can
  // clear the finding it was started from halfway through (the acquisition is
  // written before the reload), and its output went with the list.
  if (findings.length === 0 && !job.panel) return null

  const service = async (key: string, unit: string, verb: "start" | "restart") => {
    setPending(key)
    try {
      await post(`/systemd/${encodeURIComponent(unit)}/${verb}`)
      notify.success(verb === "start" ? `${unit} started` : `${unit} restarted`)
    } catch (err) {
      notify.error(`Could not ${verb} ${unit}`, err)
    } finally {
      setPending(null)
      onChanged()
    }
  }

  const actionOf = (f: CrowdSecFinding): Finding["action"] => {
    const fix = f.fix
    if (!fix) return undefined
    switch (fix.kind) {
      case "start":
        if (!can("service.control")) return undefined
        return {
          label: "Start",
          pending: pending === f.id,
          onClick: () => service(f.id, CROWDSEC_UNIT, "start"),
        }
      case "restart":
        if (!can("service.control")) return undefined
        return {
          label: "Restart",
          pending: pending === f.id,
          onClick: () => service(f.id, `${fix.unit}.service`, "restart"),
        }
      case "release": {
        const decision = view.decisions.find((d) => d.id === fix.ids[0])
        if (!canRelease || !decision) return undefined
        return { label: "Release", onClick: () => release(decision) }
      }
      case "install":
        if (!admin) return undefined
        return {
          label: "Install",
          pending: job.starting === f.id,
          disabled: job.busy,
          onClick: () =>
            job.start(f.id, "/packages/install", { packages: [fix.pkg] }, `installing ${fix.pkg}`),
        }
      case "read-log":
        if (!admin) return undefined
        return {
          label: fix.label,
          pending: job.starting === f.id,
          disabled: job.busy,
          onClick: () =>
            job.start(
              f.id,
              `/security/crowdsec/logs/${encodeURIComponent(fix.service)}`,
              {},
              `reading the ${fix.service} log`,
            ),
        }
      case "hub-upgrade":
        if (!admin) return undefined
        return {
          label: "Upgrade",
          pending: job.starting === f.id,
          disabled: job.busy,
          onClick: () => job.start(f.id, "/security/crowdsec/hub/upgrade", {}, "the hub upgrade"),
        }
    }
  }

  return (
    <div data-slot="crowdsec-findings" className="flex min-w-0 flex-col gap-3">
      {dialog}
      {findings.length > 0 && (
        <NeedsAttention
          slot="crowdsec-finding-list"
          findings={findings.map((f) => ({
            id: f.id,
            level: f.level,
            title: f.title,
            detail: f.detail,
            action: actionOf(f),
          }))}
        />
      )}
      {job.panel}
    </div>
  )
}
