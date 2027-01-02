"use client"

import { OptionRow } from "@/components/form"
import { CakeFields } from "./cake-fields"
import type { SQMDraft } from "./sqm-profile"

export function SQMFields({
  draft,
  onChange,
  disabled,
}: {
  draft: SQMDraft
  onChange: (draft: SQMDraft) => void
  disabled: boolean
}) {
  return (
    <CakeFields
      id="sqm"
      draft={draft}
      disabled={disabled}
      onChange={(patch) => onChange({ ...draft, ...patch })}
      hostChoice={["dual-dsthost", "Destination hosts and flows"]}
      hint="Queue incoming traffic on a managed IFB. Set the limit below the measured bottleneck so the queue can control delay. Link capacity, provider queues and actual latency remain unmeasured by this form."
      classes="DSCP classification happens before wash. Incoming markings may be set by another network."
      fairness="Destination host fairness fits shared download traffic."
      nat="Use local conntrack for host fairness behind NAT. Provider-side NAT is unknown."
    >
      <OptionRow
        title="Preserve incoming DSCP"
        hint="Off washes DSCP after classification. It still preserves ECN."
        checked={draft.preserveDscp}
        disabled={disabled}
        onCheckedChange={(value) => onChange({ ...draft, preserveDscp: value })}
      />
    </CakeFields>
  )
}
