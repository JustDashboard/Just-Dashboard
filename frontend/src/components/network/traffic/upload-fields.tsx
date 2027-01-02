"use client"

import { OptionRow } from "@/components/form"
import { CakeFields } from "./cake-fields"
import type { UploadDraft } from "./upload-profile"

export function UploadFields({
  draft,
  onChange,
  disabled,
}: {
  draft: UploadDraft
  onChange: (draft: UploadDraft) => void
  disabled: boolean
}) {
  return (
    <CakeFields
      id="upload"
      draft={draft}
      disabled={disabled}
      onChange={(patch) => onChange({ ...draft, ...patch })}
      hostChoice={["dual-srchost", "Source hosts and flows"]}
      hint="Set the limit a little below the measured upload so CAKE can control the queue here. The delay each class sees appears under the device once traffic flows."
      classes="Classes are chosen by the DSCP marks this host's programs set."
      fairness="Source host fairness keeps one busy sender from taking the link."
      nat="Use local conntrack for host fairness behind this server's own NAT."
    >
      <OptionRow
        title="Clear DSCP marks after classifying"
        hint="For a provider that mistreats marked packets. Off keeps them for the next hop."
        checked={draft.wash}
        disabled={disabled}
        onCheckedChange={(value) => onChange({ ...draft, wash: value })}
      />
      <OptionRow
        title="Filter redundant ACKs"
        hint="Helps a very asymmetric link, where acknowledgements fill the upload."
        checked={draft.ackFilter}
        disabled={disabled}
        onCheckedChange={(value) => onChange({ ...draft, ackFilter: value })}
      />
    </CakeFields>
  )
}
