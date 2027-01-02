"use client"

import { useEffect, useState } from "react"
import { GitHubMark } from "@/components/icons"
import { CopyButton } from "@/components/copy"
import { Spinner } from "@/components/loading"
import { Button } from "@/components/ui/button"
import type { GitHubDeviceStart } from "@/lib/github-types"

/**
 * GitHub App sign-in and the checkout owner's CLI session ask for different
 * credentials. Only the user-facing code step is common to both flows.
 */
export function DeviceCode({ start, onRetry }: { start: GitHubDeviceStart; onRetry: () => void }) {
  const [remaining, setRemaining] = useState(start.expiresIn)
  useEffect(() => {
    // Background tabs can miss ticks while the operator is on GitHub.
    const deadline = Date.now() + start.expiresIn * 1000
    const tick = () => {
      const left = Math.max(0, Math.ceil((deadline - Date.now()) / 1000))
      setRemaining(left)
      if (!left) clearInterval(timer)
    }
    const timer = setInterval(tick, 1000)
    document.addEventListener("visibilitychange", tick)
    return () => {
      clearInterval(timer)
      document.removeEventListener("visibilitychange", tick)
    }
  }, [start])

  if (remaining <= 0) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p role="status" className="text-body">
          This code has expired.
        </p>
        <Button size="sm" onClick={onRetry}>
          Try again
        </Button>
      </div>
    )
  }

  return (
    <div className="space-y-3">
      <div className="flex min-h-20 items-center justify-center rounded-lg border border-hairline bg-surface-sunken">
        <code
          data-slot="device-code"
          className="font-mono text-2xl tracking-[0.2em] text-foreground select-all"
        >
          {start.userCode}
        </code>
      </div>
      <div className="flex flex-wrap items-center gap-2 pointer-coarse:gap-y-4">
        <CopyButton text={start.userCode} label="Copy code" size="sm" />
        <Button size="sm" asChild>
          <a href={start.verificationUri} target="_blank" rel="noreferrer">
            <GitHubMark className="size-3.5" />
            Open GitHub
          </a>
        </Button>
      </div>
      <div className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
        <span role="status" className="flex items-center gap-2">
          <Spinner className="size-3.5" />
          Waiting for approval
        </span>
        <span className="ml-auto">
          Expires in{" "}
          <span role="timer" className="numeric font-mono">
            {Math.floor(remaining / 60)}:{String(remaining % 60).padStart(2, "0")}
          </span>
        </span>
      </div>
    </div>
  )
}
