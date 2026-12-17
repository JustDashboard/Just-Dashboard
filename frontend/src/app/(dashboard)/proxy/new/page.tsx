"use client"

import { Suspense } from "react"
import { useSearchParams } from "next/navigation"
import { useAuth } from "@/hooks/use-auth"
import { Page } from "@/components/page"
import { FlowHeader } from "@/components/flow"
import { EmptyState, ErrorState, NeedsAdmin } from "@/components/state"
import { LoadingRows } from "@/components/loading"
import { useProxy, useProxyRead } from "@/components/proxy/proxy-context"
import { activeOwner } from "@/components/proxy/site-details"
import { NewSite } from "@/components/proxy/site-form"
import { SITES } from "@/components/proxy/site-form/create"

export default function NewSitePage() {
  return (
    <Suspense>
      <Builder />
    </Suspense>
  )
}

// The address lives outside /proxy/sites/[name] because "new" is itself
// a valid nginx site. A copy can start only where the list offers Duplicate.
function Builder() {
  const { can, loading } = useAuth()
  const { status, error, refresh } = useProxy()
  const hosts = useProxyRead("vhosts")
  const copy = useSearchParams().get("copy")
  const source = hosts.data?.find(
    (host) => host.name === copy && host.formEditable && !activeOwner(host),
  )
  const state = (body: React.ReactNode) => (
    <Page register="flow">
      <FlowHeader back={SITES} question="What will it serve?" />
      {body}
    </Page>
  )
  const pending = <LoadingRows rows={5} />
  if (loading) return state(pending)
  if (!can("system.admin")) return state(<NeedsAdmin what="Creating a site" />)
  if (!status)
    return state(error ? <ErrorState error={error} retryable onRetry={refresh} /> : pending)
  if (!status.nginx) return state(<EmptyState title="Creating a site needs nginx" />)
  if (copy !== null) {
    if (!hosts.data)
      return state(
        hosts.error ? (
          <ErrorState error={hosts.error} retryable onRetry={hosts.refresh} />
        ) : (
          pending
        ),
      )
    if (!source)
      return state(
        <EmptyState
          title="This site cannot be copied"
          description="Choose a site with editable nginx settings from Sites."
        />,
      )
  }
  return <NewSite key={copy === null ? "new" : "copy:" + copy} copyFrom={copy} />
}
