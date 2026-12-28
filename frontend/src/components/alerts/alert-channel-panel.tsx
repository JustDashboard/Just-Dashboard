"use client"

import { ChannelTests } from "@/components/alerts/alert-parts"
import { ALERT_CARDS, PAIRED_HEAD } from "@/components/alerts/kit"
import { Panel, PanelBody, PanelHeader } from "@/components/panel"
import { Skeleton } from "@/components/ui/skeleton"

/**
 * Channels load independently of rules. Keep their place during the first
 * read and leave permission checks, retries and test deliveries with the page.
 */
export function AlertChannelPanel({
  waiting,
  ...tests
}: React.ComponentProps<typeof ChannelTests> & { waiting?: boolean }) {
  return (
    <Panel data-slot="alert-channel-panel" plain aria-label="Channels">
      <PanelHeader
        title="Channels"
        className={PAIRED_HEAD}
        link={{ href: "/deploy/notifications", label: "Notifications" }}
      />
      <PanelBody className={ALERT_CARDS}>
        {waiting ? <Skeleton className="h-28 rounded-xl" /> : <ChannelTests {...tests} />}
      </PanelBody>
    </Panel>
  )
}
