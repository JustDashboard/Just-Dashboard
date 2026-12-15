"use client"

import { relativeTime } from "@/lib/format"
import type { SuricataView } from "@/lib/types"
import type { PollState } from "@/hooks/use-poll"
import { useAuth } from "@/hooks/use-auth"
import { Fact } from "@/components/fact-line"
import type { Finding } from "@/components/finding-list"
import { NeedsAttention } from "@/components/security/attention"
import { Bug } from "@/components/icons"
import { ErrorState, NeedsAdmin } from "@/components/state"
import { Status } from "@/components/status-dot"
import { EngineHead } from "@/components/security/engine-head"
import {
  engineFacts,
  EngineHolding,
  EngineMissing,
  useEngineJob,
} from "@/components/security/engine-parts"
import {
  suricataFacts,
  suricataFindings,
  type SuricataFinding,
} from "@/components/security/suricata-model"
import { SuricataSetup } from "@/components/security/suricata-setup"
import { SuricataAlerts } from "@/components/security/suricata-tables"

/**
 * Suricata: packets matched against signatures, so it sees the scans and
 * exploit attempts no service logs. A reading view on one column: the
 * engine's line (version, IDS or IPS, the interface, the rules and how old
 * they are), what is wrong with a button for each, then what fired and how
 * much with the events under it, and the set-up — first while Suricata is not
 * running with rules, last once it is.
 *
 * It was a severity bar, a ranked list and a list of alerts under reading
 * tiles; the bar is retired and the list's every row now reads down columns.
 * Its alerts name the internal addresses they were raised about, so the view
 * is an administrator's, as the route is.
 */
export function SuricataPanel({ view }: { view: PollState<SuricataView> }) {
  const { can } = useAuth()
  const admin = can("system.admin")
  const { data, error, refresh } = view

  if (!admin) {
    return (
      <NeedsAdmin
        icon={Bug}
        what="Suricata's alerts"
        why="They name the addresses that probed this server and the internal ones they reached, from a log only root reads."
      />
    )
  }
  if (!data) {
    if (error) return <ErrorState error={error} onRetry={refresh} retryable what="Suricata" />
    return <EngineHolding id="suricata" name="Suricata" />
  }
  if (!data.installed) {
    return (
      <EngineMissing
        id="suricata"
        name="Suricata"
        pkg="suricata"
        hint={data.install}
        onInstalled={refresh}
      >
        It inspects packets against signatures, so it sees scans and exploit attempts that no
        service logs.
      </EngineMissing>
    )
  }
  return <SuricataReading data={data} onChanged={refresh} />
}

function SuricataReading({ data, onChanged }: { data: SuricataView; onChanged: () => void }) {
  const findings = suricataFindings(data)
  // Until it runs with rules the set-up is what the reader came for.
  const settingUp = !data.active || !data.rulesLoaded || (data.interfaces.missing ?? []).length > 0
  return (
    <div className="flex min-w-0 flex-col gap-6 md:gap-8" data-slot="suricata-view">
      <EngineHead
        id="suricata"
        name="Suricata"
        state={
          data.active ? (
            <Status tone="running" label="running" />
          ) : (
            <Status tone="warning" label="stopped" />
          )
        }
        facts={
          <>
            {engineFacts(suricataFacts(data))}
            {data.active && data.activeSince && (
              <Fact>
                <span title={data.activeSince}>
                  since {relativeTime(data.activeSince).replace(/ ago$/, "")}
                </span>
              </Fact>
            )}
          </>
        }
      />
      <SuricataFindings findings={findings} onChanged={onChanged} />
      {settingUp && <SuricataSetup data={data} onChanged={onChanged} admin />}
      <SuricataAlerts view={data} />
      {!settingUp && <SuricataSetup data={data} onChanged={onChanged} admin />}
    </div>
  )
}

function SuricataFindings({
  findings,
  onChanged,
}: {
  findings: SuricataFinding[]
  onChanged: () => void
}) {
  const job = useEngineJob(onChanged)
  // The console stays while its job runs and after, as CrowdSec's does: a
  // start or an update clears its own finding before the job ends.
  if (findings.length === 0 && !job.panel) return null
  const actionOf = (f: SuricataFinding): Finding["action"] => {
    switch (f.fix?.kind) {
      case "start":
        return {
          label: "Start",
          pending: job.starting === f.id,
          disabled: job.busy,
          onClick: () => job.start(f.id, "/security/suricata/start", {}, "Suricata"),
        }
      case "update":
        return {
          label: "Update",
          pending: job.starting === f.id,
          disabled: job.busy,
          onClick: () => job.start(f.id, "/security/suricata/rules/update", {}, "the rules update"),
        }
      case "capture":
        return { label: "Choose", href: "#suricata-setup" }
      default:
        return undefined
    }
  }
  return (
    <div data-slot="suricata-findings" className="flex min-w-0 flex-col gap-3">
      {findings.length > 0 && (
        <NeedsAttention
          slot="suricata-finding-list"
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
