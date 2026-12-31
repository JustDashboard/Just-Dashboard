"use client"

import { useEffect, useState } from "react"
import { useSearchParams } from "next/navigation"
import { Page } from "@/components/page"
import { FirewallPanel } from "@/components/network/firewall-panel"
import { handoffFromParams } from "@/components/security/rule-form"
import { useSecurity } from "@/components/security/security-context"

export default function NetworkFirewallPage() {
  const { firewall, firewallLoading, firewallError, firewallLastSuccess, refreshFirewall } =
    useSecurity()
  // Read once: the link is where the reader arrived, and the dialog it opens
  // is theirs from then on. Taken out of the address bar so a reload does
  // not open the same rule again.
  const params = useSearchParams()
  const [handoff] = useState(() => handoffFromParams(params))
  useEffect(() => {
    if (!handoff) return
    window.history.replaceState(null, "", window.location.pathname)
  }, [handoff])

  return (
    <Page
      rise
      className="max-md:h-full max-md:min-h-0 max-md:gap-0 max-md:overflow-hidden max-md:pb-0"
    >
      <FirewallPanel
        status={firewall}
        loading={firewallLoading}
        error={firewallError}
        lastSuccess={firewallLastSuccess}
        handoff={handoff}
        refresh={() => {
          refreshFirewall()
        }}
      />
    </Page>
  )
}
