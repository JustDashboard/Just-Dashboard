"use client"

import { Suspense } from "react"
import { ExternalChecksPage } from "@/components/network/external/external-page"

export default function Page() {
  return (
    <Suspense>
      <ExternalChecksPage />
    </Suspense>
  )
}
