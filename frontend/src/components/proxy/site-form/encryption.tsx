"use client"

import { useContext } from "react"
import type { SiteSpec } from "@/lib/types"
import { HSTSFields } from "@/components/hsts-fields"
import { PageLayout } from "@/components/proxy/site-form/fields"

/** A site's subdomains are covered by default. Only its own-name exception is stored. */
export function HSTSOptions({
  spec,
  set,
}: {
  spec: SiteSpec
  set: <K extends keyof SiteSpec>(key: K, value: SiteSpec[K]) => void
}) {
  const page = useContext(PageLayout)
  return (
    <HSTSFields
      id="site-hsts-max-age"
      domain={spec.domains[0]}
      info={page}
      value={{
        maxAge: spec.hstsMaxAge,
        includeSubDomains: !spec.hstsOwnNameOnly,
        preload: spec.hstsPreload,
      }}
      onChange={(change) => {
        if ("maxAge" in change) set("hstsMaxAge", change.maxAge)
        if ("includeSubDomains" in change)
          set("hstsOwnNameOnly", change.includeSubDomains ? undefined : true)
        if ("preload" in change) set("hstsPreload", change.preload)
      }}
    />
  )
}
