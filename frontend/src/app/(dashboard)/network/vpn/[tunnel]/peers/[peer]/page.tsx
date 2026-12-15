"use client"

import { Suspense } from "react"
import { PeerPage } from "@/components/network/vpn/peer-page"

// The view on screen lives in the query string, which the App Router only
// hands out inside a Suspense boundary.
export default function PeerRoute() {
  return (
    <Suspense>
      <PeerPage />
    </Suspense>
  )
}
