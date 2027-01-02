import { claimFocusReturn } from "@/hooks/use-focus-return"

/** Allow a pending render to start the exit. Once it starts, wait for the actual removal. */
const WAIT_MS = 1500
const DIALOG = "[data-slot=dialog-content]"

/**
 * Hands the keyboard back once the dialog over the page has gone.
 *
 * A dialog returns focus to the control that opened it, and the dialogs of
 * this page are opened by none: a shortcut, the address moving, a menu that
 * has already closed, a button that left with the bar it stood in. Closing
 * one therefore dropped focus on the document, and the next Tab started from
 * the top of the dashboard. `focus` is where the reader was working.
 *
 * It waits for the dialog to leave the page — while it is closing it still
 * holds the keyboard — and gives way if the reader has put focus somewhere
 * themselves or another dialog has opened in its place.
 */
export function focusAfterDialog(focus: () => void) {
  const dialog = document.activeElement?.closest(DIALOG) ?? document.querySelector(DIALOG)
  const restore = () => {
    if (document.querySelector(DIALOG)) return
    // Radix returns focus in a timer after removal. Claim it here so a slow
    // exit cannot use up the claim while the dialog still holds the keyboard.
    claimFocusReturn(dialog)
    requestAnimationFrame(() => {
      if (document.querySelector(DIALOG)) return
      const active = document.activeElement
      if (active === null || active === document.body) focus()
    })
  }
  if (!dialog) return restore()

  // Watch the portal's actual parent, which can be a fullscreen element.
  // A replacement or a reopened dialog owns its own focus.
  let closing = dialog.getAttribute("data-state") === "closed"
  const observer = new MutationObserver(() => {
    if (!dialog.isConnected) {
      stop()
      restore()
    } else if (dialog.getAttribute("data-state") === "closed") {
      closing = true
    } else if (closing) {
      stop()
    }
  })
  const timer = setTimeout(() => {
    if (!closing) observer.disconnect()
  }, WAIT_MS)
  const stop = () => {
    clearTimeout(timer)
    observer.disconnect()
  }
  observer.observe(dialog.parentNode ?? document.body, { childList: true })
  observer.observe(dialog, { attributeFilter: ["data-state"] })
}
