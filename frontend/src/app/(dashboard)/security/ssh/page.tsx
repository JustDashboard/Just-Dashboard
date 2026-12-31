"use client"

import { Suspense } from "react"
import { Page } from "@/components/page"
import { SSHPanel } from "@/components/security/ssh-panel"

// The view and the directive a link names live in the query string, which the
// App Router only hands out inside a Suspense boundary. The page fills the
// window so the Log view can take it whole.
export default function SecuritySSHPage() {
  return (
    <Page fill="workspace" under>
      <Suspense>
        <SSHPanel />
      </Suspense>
    </Page>
  )
}
