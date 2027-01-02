"use client"

import { useEffect, useEffectEvent, useRef, useState } from "react"
import { useShortcuts } from "@/hooks/use-shortcuts"
import { errorMessage, post } from "@/lib/api"
import { keyOwnedElsewhere } from "@/lib/keys"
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
  const rendered = current(file)
  const checked = current(checks)
  return {
    checking:
      loaded &&
      !!spec.name &&
      spec.domains.length > 0 &&
      !rendered?.error &&
      !checked?.error &&
      (!rendered || !checked),
    preview: rendered?.value,
    preflight: checked?.value,
    previewError: rendered?.error,
    preflightError: checked?.error,
    retry: () => setAttempt((n) => n + 1),
  }
}

/**
 * Settings can receive Ctrl+S in the debounce after an edit. Keep that one
 * request only for the exact draft under review. A different draft, a
 * blocked check or leaving the form must never trigger a later save.
 */
export function useSiteSaveKey({
  spec,
  ignore,
  blocked,
  checking,
  ready,
  save,
}: {
  spec: SiteSpec
  ignore: boolean
  blocked: boolean
  checking: boolean
  ready: boolean
  save: () => void
}) {
  const pending = useRef<SiteSpec | null>(null)
  const submit = useEffectEvent(save)
  const enabled = !ignore && !blocked
  useShortcuts(
    {
      "Mod+s": (event) => {
        if (event.repeat || blocked) return
        pending.current = checking ? spec : null
        if (ready && !checking) save()
      },
    },
    { enabled: !ignore },
  )
  useEffect(() => {
    // A dialog can take the keyboard and close again before the checks finish.
    const cancel = () => {
      if (pending.current && keyOwnedElsewhere()) pending.current = null
    }
    document.addEventListener("focusin", cancel, true)
    return () => document.removeEventListener("focusin", cancel, true)
  }, [])
  useEffect(() => {
    if (pending.current === spec && enabled && checking) return
    const requested = pending.current
    pending.current = null
    if (requested === spec && enabled && ready && !keyOwnedElsewhere()) submit()
  }, [spec, enabled, checking, ready])
}
