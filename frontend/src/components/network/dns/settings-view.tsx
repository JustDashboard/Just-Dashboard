"use client"

import { useState } from "react"
import type { PollState } from "@/hooks/use-poll"
import type { DNSView, HostRecords } from "@/lib/types"
import { Answered } from "@/components/answered"
import { useAuth } from "@/hooks/use-auth"
import { FormNote, FormSection, FormSections } from "@/components/form"
import { ErrorState, Notice } from "@/components/state"
import { SaveBarProvider } from "@/components/settings/save-bar"
import { Bar } from "@/components/network/dns/ghost"
import { HostRecordsEditor } from "@/components/network/dns/host-records"
import { OwnerHandoff } from "@/components/network/dns/resolver-owner"
import { Skeleton } from "@/components/ui/skeleton"
import {
  ResolverOutcomeNote,
  ResolverSettings,
  type ResolverOutcome,
} from "@/components/network/dns/upstreams"

/** The sections the column holds, for the heads it draws while the first read is out. */
const SECTIONS = ["Upstreams", "DNS over TLS", "DNSSEC", "Cache", "Host records"]

/**
 * The resolver's settings, in the shape every settings page in the product
 * has (`components/settings/setting-card.tsx`): one column of sections
 * divided by hairlines, each head over its fields carrying what the section
 * currently is, and one Save floating at the foot while an edit is held.
 *
 * They were an inline form in the middle of a reading page, a helper sentence
 * under every field and an Apply of its own, with the host's records four
 * screens further down behind a second Save. Both are forms of this column
 * now. The resolver's is saved first and asks before it is: a wrong upstream
 * stops every lookup on the host, so its confirmation carries the checks the
 * server will hold the change to, and what they found stands at the head of
 * the column.
 */
export function SettingsView({
  dns,
  hosts,
  onReveal,
}: {
  dns: PollState<DNSView>
  hosts: PollState<HostRecords>
  onReveal: () => void
}) {
  const view = dns.data
  const { can } = useAuth()
  const [outcome, setOutcome] = useState<ResolverOutcome>()
  if (!view) {
    return (
      <div aria-hidden className="settings-column pb-(--form-foot)">
        <FormSections>
          {SECTIONS.map((title) => (
            <FormSection key={title} aside title={title} hint={<Bar className="w-40" />}>
              <Skeleton className="h-9 w-full sm:max-w-md" />
            </FormSection>
          ))}
        </FormSections>
      </div>
    )
  }
  const { resolved, resolvConf, owner } = view
  // Resolved must be running for the dashboard's drop-in to be read by anything.
  const readOnly = !resolved.active
    ? resolved.installed
      ? "systemd-resolved is installed but not running, so a drop-in written here would be read by nothing."
      : `systemd-resolved is not running here; ${owner?.name ?? resolvConf.managedBy ?? "something else"} decides ${resolvConf.path}, so the upstreams are changed there rather than on this page. ${owner?.handoff ?? ""}`.trim()
    : undefined
  return (
    <SaveBarProvider guard="page" onReveal={onReveal}>
      {/* The room at the foot is the save bar's, so it never lies over the last field. */}
      <div className="settings-column space-y-3.5 pb-(--form-foot)">
        {outcome && <ResolverOutcomeNote outcome={outcome} />}
        {!can("system.admin") && (
          <FormNote>
            Read only: changing the resolver or the host&rsquo;s records requires an administrator.
          </FormNote>
        )}
        {readOnly ? (
          <Notice title="These settings are read here, not written" tone="warning">
            {readOnly} {owner && <OwnerHandoff owner={owner} />}
          </Notice>
        ) : (
          owner &&
          !owner.dashboardWrites && (
            <Notice title={`${owner.name} writes ${resolvConf.path}`} tone="warning">
              What is saved here is resolved&rsquo;s own, and does not reach what programs ask.{" "}
              {owner.handoff} <OwnerHandoff owner={owner} />
            </Notice>
          )
        )}
        <FormSections>
          <Answered by={dns}>
            <ResolverSettings
              view={view}
              asked={dns.asked}
              readOnly={readOnly}
              onChanged={dns.refresh}
              onOutcome={setOutcome}
            />
          </Answered>
          {hosts.data ? (
            <Answered by={hosts}>
              <HostRecordsEditor records={hosts.data} onSaved={hosts.refresh} />
            </Answered>
          ) : (
            <FormSection
              aside
              title="Host records"
              hint={hosts.error ? undefined : <Bar className="w-40" />}
            >
              {hosts.error ? (
                <ErrorState error={hosts.error} onRetry={hosts.refresh} />
              ) : (
                <Skeleton className="h-9 w-full" />
              )}
            </FormSection>
          )}
        </FormSections>
      </div>
    </SaveBarProvider>
  )
}
