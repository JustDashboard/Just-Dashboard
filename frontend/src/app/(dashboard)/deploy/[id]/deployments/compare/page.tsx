"use client"

import { useParams, useSearchParams } from "next/navigation"
import { Page, PageContext } from "@/components/page"
import { EmptyNote } from "@/components/state"
import { comparisonAddress } from "@/components/deploy/comparison-address"
import { ReleaseComparisonPage } from "@/components/deploy/release-comparison-page"

/** As on a run, a saved address must work outside the tab's selected environment. */
export default function ComparePage() {
  const { id } = useParams<{ id: string }>()
  const pair = comparisonAddress(id, useSearchParams())
  if (!pair)
    return (
      <Page>
        <PageContext
          back={{ href: "/deploy", label: "Deployments" }}
          title="Comparison unavailable"
        />
        <EmptyNote>This link needs one environment and two different releases.</EmptyNote>
      </Page>
    )
  return <ReleaseComparisonPage {...pair} />
}
