"use client"

import { useEffect, useMemo, useState } from "react"
import { errorMessage, post } from "@/lib/api"
import { PLAN_AFTER_MS } from "@/components/database/ops/pitr-model"

/**
 * The restart command and the recovery destination are the server's preview
 * of this exact draft. Invalidate them immediately on edit. Keep only a token
 * with the reply, since a setup request can hold the archive's storage keys.
 */
export function usePitrPlan<T>(path: string, draft: object | undefined) {
  const body = draft && JSON.stringify(draft)
  const [attempt, setAttempt] = useState(0)
  const request = useMemo(() => ({ path, body, token: Symbol(attempt) }), [path, body, attempt])
  const [answer, setAnswer] = useState<{ token: symbol; plan?: T; error?: string }>()

  useEffect(() => {
    const { body, path, token } = request
    if (!body) return
    const controller = new AbortController()
    const timer = window.setTimeout(() => {
      post<T>(path, { ...JSON.parse(body), preview: true }, { signal: controller.signal })
        .then((plan) => {
          if (!controller.signal.aborted) setAnswer({ token, plan })
        })
        .catch((err) => {
          if (!controller.signal.aborted) setAnswer({ token, error: errorMessage(err) })
        })
    }, PLAN_AFTER_MS)
    return () => {
      controller.abort()
      window.clearTimeout(timer)
    }
  }, [request])

  const current = answer?.token === request.token ? answer : undefined
  return { plan: current?.plan, planError: current?.error, retry: () => setAttempt((n) => n + 1) }
}
