"use client"

import { useEffect, useEffectEvent, useState } from "react"
import { errorMessage, post } from "@/lib/api"
import type { SitePreview, SiteSpec, SitePreflight } from "@/lib/types"
import { sendableSpec } from "@/components/proxy/site-save"

type Result<T> = {
  spec: SiteSpec
  attempt: number
  value?: T
  error?: string
}

/**
 * A result only approves the draft it was read for. Two targets can have
 * the same file name, so comparing just the name would let a slow second
 * preview save the second draft with the first one's checks.
 */
export function useSiteReview(
  spec: SiteSpec,
  loaded: boolean,
  onPreview: (file: SitePreview) => void,
) {
  const [file, setFile] = useState<Result<SitePreview>>()
  const [checks, setChecks] = useState<Result<SitePreflight>>()
  const [attempt, setAttempt] = useState(0)
  const previewed = useEffectEvent(onPreview)
  useEffect(() => {
    if (!loaded || !spec.domains.length) return
    const controller = new AbortController()
    const { signal } = controller
    const body = { spec: sendableSpec(spec) }
    const draft = { spec, attempt }
    const preview = setTimeout(() => {
      if (!spec.name) return
      post<SitePreview>("/proxy/sites/preview", body, { signal })
        .then((value) => {
          if (signal.aborted) return
          setFile({ ...draft, value })
          previewed(value)
        })
        .catch((err) => {
          if (!signal.aborted) setFile({ ...draft, error: errorMessage(err) })
        })
    }, 400)
    // The preflight connects to upstreams and resolves each domain. Let
    // typing settle before doing more than rendering the file.
    const preflight = setTimeout(() => {
      post<SitePreflight>("/proxy/sites/preflight", body, { signal })
        .then((value) => {
          if (!signal.aborted) setChecks({ ...draft, value })
        })
        .catch((err) => {
          if (!signal.aborted) setChecks({ ...draft, error: errorMessage(err) })
        })
    }, 800)
    return () => {
      clearTimeout(preview)
      clearTimeout(preflight)
      controller.abort()
    }
  }, [spec, loaded, attempt])

  const current = <T>(answer?: Result<T>) =>
    answer?.spec === spec && answer.attempt === attempt ? answer : undefined
  return {
    preview: current(file)?.value,
    preflight: current(checks)?.value,
    previewError: current(file)?.error,
    preflightError: current(checks)?.error,
    retry: () => setAttempt((n) => n + 1),
  }
}
