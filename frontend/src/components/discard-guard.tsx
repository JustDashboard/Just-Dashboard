"use client"

import { Fragment, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react"
import { Modal } from "@/components/modal"
import { Button } from "@/components/ui/button"
import { watchPhoneBack } from "@/hooks/use-phone-overlay"
import { useUnloadGuard } from "@/hooks/use-route-guard"
import { guardOverlayLinks } from "@/lib/link-guard"

/** A dialog's button whose words may be a name of any length. The footer gives it its width. */
export const DIALOG_ACTION = "h-auto min-h-(--control-h) max-w-full wrap-anywhere whitespace-normal"

/** A pending destination stays with the editor. Only the last button can abandon its draft. */
export function DiscardDialog({
  open,
  title = "Discard changes?",
  description,
  subject,
  children,
  stay = "Keep editing",
  discard = "Discard",
  onStay,
  onReview,
  onDiscard,
}: {
  open: boolean
  title?: string
  description?: string
  subject?: React.ReactNode
  children: React.ReactNode
  stay?: string
  discard?: string
  onStay: () => void
  onReview?: () => void
  onDiscard: () => void
}) {
  const keep = useRef<HTMLButtonElement>(null)
  return (
    <Modal
      open={open}
      onOpenChange={(next) => !next && onStay()}
      size="sm"
      variant="alert"
      role="dialog"
      title={title}
      description={description}
      initialFocus={keep}
      footer={
        <>
          <Button
            ref={keep}
            type="button"
            variant="outline"
            className={DIALOG_ACTION}
            onClick={onStay}
          >
            {stay}
          </Button>
          {onReview && (
            <Button type="button" variant="outline" className={DIALOG_ACTION} onClick={onReview}>
              Review them
            </Button>
          )}
          <Button type="button" variant="destructive" className={DIALOG_ACTION} onClick={onDiscard}>
            {discard}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {subject}
        <p className="text-body leading-relaxed wrap-anywhere">{children}</p>
      </div>
    </Modal>
  )
}

/** Whether a form's values have moved from the ones it opened with: the
 * guard's `dirty`, for a dialog that is mounted when it opens. */
export function useMoved(...values: unknown[]) {
  const now = JSON.stringify(values)
  const [opened] = useState(now)
  return now !== opened
}

/**
 * A slip asks in the footer, keeping the subject and its copy controls in
 * place. Another slip keeps the work. The guard only needs to know the kind
 * of value at risk. Its contents stay with the feature that received them.
 */
export function useDiscardGuard({
  dirty = false,
  busy: working = false,
  oneTimePending = false,
  oneTime,
  question = "Close and lose what you entered?",
  acknowledge = "I have saved it",
  onClose,
}: {
  dirty?: boolean
  busy?: boolean
  /** Only the request that may return a value the operator cannot retrieve again. */
  oneTimePending?: boolean
  oneTime?: "password" | "private key" | "signing secret" | "API key"
  question?: string
  acknowledge?: string
  onClose: () => void
}) {
  const busy = working || oneTimePending
  const [asking, setAsking] = useState(false)
  if (asking && !dirty && !oneTime) setAsking(false)
  const keep = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!asking) return
    const previous = document.activeElement
    keep.current?.focus()
    return () => {
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus()
    }
  }, [asking])

  const dismiss = (open: boolean) => {
    if (open || busy) return
    if (asking) setAsking(false)
    else if (dirty || oneTime) setAsking(true)
    else onClose()
  }
  // Keep the same registration from submission through acknowledgement.
  // Leaving mid-request would unmount the only recipient of the result.
  const protectedResult = oneTimePending || Boolean(oneTime)
  useUnloadGuard(protectedResult)
  const onLeave = useEffectEvent(() => dismiss(false))
  useLayoutEffect(() => {
    if (!protectedResult) return
    const links = guardOverlayLinks(() => onLeave())
    const history = watchPhoneBack(() => onLeave(), "all-traversals")
    return () => {
      links()
      history()
    }
  }, [protectedResult])

  const footer = asking ? (
    // Keyed, so its buttons are never the form's own with new words on them.
    // Keep editing became Save in place while it was still being pressed, and
    // the browser went on to submit the form with it.
    <Fragment key="discard-guard">
      <p role="alert" className="min-w-0 basis-full text-body wrap-anywhere">
        {oneTime ? `Close? The ${oneTime} is not shown again.` : question}
      </p>
      <Button
        type="button"
        className={DIALOG_ACTION}
        ref={keep}
        variant="outline"
        onClick={() => setAsking(false)}
      >
        {oneTime ? "Go back" : "Keep editing"}
      </Button>
      <Button
        type="button"
        className={DIALOG_ACTION}
        variant="destructive"
        onClick={onClose}
        disabled={busy}
      >
        {oneTime ? "Close" : "Discard"}
      </Button>
    </Fragment>
  ) : oneTime ? (
    <Button type="button" className={DIALOG_ACTION} disabled={busy} onClick={onClose}>
      {acknowledge}
    </Button>
  ) : null

  return { asking, dismiss, footer }
}
