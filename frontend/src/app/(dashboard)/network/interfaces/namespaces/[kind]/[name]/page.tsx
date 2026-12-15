"use client"

import { Suspense } from "react"
import { NamespacePage } from "@/components/network/interfaces/namespace-page"

// The view on screen lives in the query string, which the App Router only
// hands out inside a Suspense boundary.
export default function NamespaceRoute() {
  return (
    <Suspense>
      <NamespacePage />
    </Suspense>
  )
}
