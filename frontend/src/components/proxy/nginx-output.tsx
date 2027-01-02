"use client"

import { useEffect, useRef, useState, type ReactNode } from "react"
import { cn } from "@/lib/utils"
import { Ago } from "@/components/ago"
import { CopyButton } from "@/components/copy"
import { Modal } from "@/components/modal"
import { Well } from "@/components/panel"
import { Button } from "@/components/ui/button"

/**
 * Sonner returns focus when its action loses it. Let that happen before
 * the overlay takes focus, so its first focus event cannot be intercepted.
 */
export function leaveNotification() {
  const active = document.activeElement
  if (active instanceof HTMLElement && active.closest("[data-sonner-toast]")) active.blur()
}

/** An inline result replaces a pending command without reopening its dialog. */
export function OutputReading({
  result,
  label,
  className,
  children,
}: {
  result: object
  label: string
  className?: string
  children: ReactNode
}) {
  const region = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = region.current
    // A diagnostic opened in the editor takes back its own place on return.
    if (!el || el.contains(document.activeElement)) return
    el.scrollTop = 0
    el.focus()
  }, [result])
  return (
    <div
      ref={region}
      role="group"
      aria-label={label}
      tabIndex={-1}
      className={cn("focus-ring-inset", className)}
    >
      {children}
    </div>
  )
}

type Output = { title: string; text: string; at: number; retry?: () => void }

/** nginx's own output stays selectable even after the notification goes away. */
export function useNginxOutput(owner: (title: string) => HTMLElement | null) {
  const [output, setOutput] = useState<Output>()
  const showOutput = (title: string, text: string | undefined, retry?: () => void) => {
    if (!text) return
    const result = { title, text, at: Date.now(), retry }
    return {
      label: "Show nginx output",
      onClick: () => {
        leaveNotification()
        // The toast can outlive the menu, sheet or selected row.
        owner(title)?.focus({ preventScroll: true })
        setOutput(result)
      },
    }
  }
  const outputDialog = (
    <Modal
      open={!!output}
      onOpenChange={(open) => !open && setOutput(undefined)}
      title={<span className="min-w-0 wrap-anywhere">nginx output — {output?.title}</span>}
      size="lg"
      initialFocus="body"
      footer={
        output && (
          <>
            <Ago at={output.at} className="mr-auto text-hint text-muted-foreground" />
            <CopyButton size="sm" text={output.text} label="Copy output" />
            {output.retry && (
              <Button
                size="sm"
                onClick={() => {
                  setOutput(undefined)
                  output.retry?.()
                }}
              >
                Test again
              </Button>
            )}
          </>
        )
      }
    >
      <Well className="overflow-visible wrap-anywhere whitespace-pre-wrap select-text">
        {output?.text}
      </Well>
    </Modal>
  )
  return { showOutput, outputDialog }
}
