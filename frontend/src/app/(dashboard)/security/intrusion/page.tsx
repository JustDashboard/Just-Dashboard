"use client"

import { Suspense } from "react"
import { Page } from "@/components/page"
import { IntrusionPanels } from "@/components/security/intrusion-panels"

// The view on screen lives in the query string, which the App Router only
// hands out inside a Suspense boundary. The page is a workbench's frame: its
// reading views scroll inside it and its Log view takes the window's height.
export default function SecurityIntrusionPage() {
  return (
    <Page fill="workspace" under rise>
      <Suspense>
        <IntrusionPanels />
      </Suspense>
    </Page>
  )
}
