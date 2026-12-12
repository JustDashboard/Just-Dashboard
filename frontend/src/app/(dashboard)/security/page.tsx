"use client"

import { Fragment, useEffect, useState } from "react"
import { get } from "@/lib/api"
import type {
  AccessBoundary,
  AttackSummary,
  Connections,
  CrowdSecView,
  LoginSession,
  SSHDConfig,
  SuricataView,
} from "@/lib/types"
import { useAuth } from "@/hooks/use-auth"
import { usePoll, type PollState } from "@/hooks/use-poll"
import { Page, PageContext } from "@/components/page"
import { ExposureIdentity } from "@/components/security/exposure-panel"
import { BoundaryPanel } from "@/components/security/boundary-view"
import { useSecurity } from "@/components/security/security-context"
import type { Fail2banStatus } from "@/components/security/intrusion-model"
import {
  overviewFindings,
  protectionLayers,
  OVERVIEW_PATIENCE_MS,
  held,
  overdue,
  settled,
  unreadLine,
  waitingLayers,
  type LayerId,
  type OverviewReads,
  type Read,
} from "@/components/security/overview-model"
import { OverviewFindings } from "@/components/security/overview-findings"
import { OverviewProtection } from "@/components/security/overview-protection"

const read = <T,>(poll: PollState<T>, closed = false): Read<T> =>
  held(poll.data, poll.error, closed)

/** What a read that has not answered by the end of the wait is said to be (`overdue`). */
const NO_ANSWER = new Error("No answer yet")

/** The boundary panel as the overview draws it: bones until settled, unreadable if it never answered. */
function drawnBoundary(
  boundary: PollState<AccessBoundary>,
  ready: boolean,
  failed: boolean,
): PollState<AccessBoundary> {
  if (!ready) return { ...boundary, data: undefined, error: undefined }
  if (failed && !boundary.error) return { ...boundary, error: NO_ANSWER }
  return boundary
}

/**
 * Is this server safe, what is wrong, what to do about it, and where each
 * part lives: the identity line (how the dashboard is reached), what needs
 * attention with the button that fixes each, the layers of protection as one
 * table, and the access boundary every change is judged against.
 *
 * It opened on a picture of the ways onto the machine — eight icon tiles on
 * two lanes with beams between them — which answered how the layers stand in
 * a row, a question nobody opens Security to ask. The operator had it taken
 * out on 11 Dec 2026; every figure its nodes carried is a cell of the
 * Protection table, the identity line or a finding now (`overview-model.ts`).
 */
export default function SecurityOverviewPage() {
  const { firewall, firewallError, refreshFirewall, exposure, exposureError, refreshExposure } =
    useSecurity()
  const { can } = useAuth()
  const admin = can("system.admin")

  const fail2ban = usePoll<Fail2banStatus>((signal) => get("/fail2ban/", undefined, signal), 20_000)
  const crowdsec = usePoll<CrowdSecView>(
    (signal) => get("/security/crowdsec/", undefined, signal),
    30_000,
  )
  // Suricata's alerts name internal hosts, so its read is an administrator's.
  const suricata = usePoll<SuricataView>(
    (signal) => get("/security/suricata/", undefined, signal),
    60_000,
    [],
    { enabled: admin },
  )
  const connections = usePoll<Connections>(
    (signal) => get("/connections", undefined, signal),
    10_000,
  )
  const sessions = usePoll<LoginSession[]>(
    (signal) => get("/ssh-sessions", undefined, signal),
    10_000,
  )
  // sshd's settings name the accounts that hold keys, so the read is an
  // administrator's, as the SSH page's is; it changes only when somebody
  // applies a change there, so it is read once.
  const sshd = usePoll<SSHDConfig>((signal) => get("/ssh/config", undefined, signal), 0, [], {
    enabled: admin,
  })
  // The failed-login record over the last day, folded: one figure for the
  // finding about guessing that lands on a password prompt. It reads btmp, so
  // it is an administrator's and is asked for every five minutes, not ten
  // seconds.
  const attempts = usePoll<AttackSummary>(
    (signal) => get("/logins/attackers", { hours: "24", top: "1" }, signal),
    300_000,
    [],
    { enabled: admin },
  )
  const boundary = usePoll<AccessBoundary>(
    (signal) => get("/security/boundary", undefined, signal),
    60_000,
  )

  // The body waits for every read, but not for ever: past the wait a read
  // still out is drawn as unreadable, with Retry (`overdue`).
  const [patient, setPatient] = useState(true)
  useEffect(() => {
    const timer = setTimeout(() => setPatient(false), OVERVIEW_PATIENCE_MS)
    return () => clearTimeout(timer)
  }, [])

  const answered: OverviewReads = {
    exposure: held(exposure, exposureError),
    firewall: held(firewall, firewallError),
    fail2ban: read(fail2ban),
    crowdsec: read(crowdsec),
    suricata: read(suricata, !admin),
    sshd: read(sshd, !admin),
    sessions: read(sessions),
    connections: read(connections),
    boundary: read(boundary),
    attempts: read(attempts, !admin),
  }
  const reads = patient ? answered : overdue(answered)

  const ready = settled(reads)

  const retry = (id: LayerId) => {
    const again: Record<LayerId, () => void> = {
      firewall: refreshFirewall,
      intrusion: () => {
        fail2ban.refresh()
        crowdsec.refresh()
        if (admin) suricata.refresh()
      },
      ssh: sshd.refresh,
      access: () => refreshExposure?.(),
      "signed-in": sessions.refresh,
      connections: connections.refresh,
    }
    again[id]()
  }

  return (
    <Page rise>
      <PageContext eyebrow="Protection" title="Security" />

      <ExposureIdentity
        exposure={exposure}
        // Refused, the line has nothing to wait for: it says it is unreadable
        // rather than standing as bones for good, with no Retry, which would
        // be refused the same.
        failed={reads.exposure.failed || reads.exposure.closed}
        stale={reads.exposure.stale}
        onRetry={reads.exposure.closed ? undefined : refreshExposure}
      />

      {/* Until every read has answered the findings are not known, and what
          is under them would be pushed down when they land: so everything
          under the line waits as one skeleton and is drawn once, as a new
          block rather than one that moves (D11). */}
      <Fragment key={ready ? "read" : "reading"}>
        <OverviewFindings
          findings={ready ? overviewFindings(reads) : undefined}
          unread={ready ? unreadLine(reads) : undefined}
        />

        <OverviewProtection
          layers={ready ? protectionLayers(reads) : waitingLayers(protectionLayers(reads))}
          onRetry={retry}
        />

        <BoundaryPanel
          boundary={drawnBoundary(boundary, ready, reads.boundary.failed)}
          closed={ready && reads.boundary.closed}
        />
      </Fragment>
    </Page>
  )
}
