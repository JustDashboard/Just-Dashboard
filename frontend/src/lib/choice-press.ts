import type { MouseEvent } from "react"

/** Nested controls keep their own press, including portalled menu items. */
export const CONTROL =
  "a, button, input, select, textarea, label, summary, [role='button'], [role='link'], [role='checkbox'], [role^='menuitem'], [role='switch'], [role='radio'], [role='combobox'], [contenteditable='true']"

/** What a press on a choice's surface does: nothing, open a new tab, or the choice's own act. */
export type ChoicePress = "ignore" | "tab" | "go"

/**
 * The one rule for a press on a surface that is a convenience for the pointer
 * — a `ChoiceRow`, a `ChoiceCard` that carries a sentence, an `OpenCard` —
 * written once because the copies drifted: the row navigated on a press that
 * ended a text selection and on Cmd-click, which the card already did not.
 *
 * A press is ignored when the choice is disabled, when it landed on a control
 * of its own inside the surface (a menu, a switch, a copy button), when React
 * carried it up from a portal that is not on the surface at all (a group label
 * in an open menu), and when it ends a text selection — selecting a path to
 * copy it is not asking to open it. A press with Cmd, Ctrl or Shift held opens
 * a destination in a new tab, as a link does. Pure, so the rule has a test.
 */
export function choicePress(
  event: {
    target: EventTarget | null
    currentTarget: EventTarget | null
    metaKey: boolean
    ctrlKey: boolean
    shiftKey: boolean
    defaultPrevented?: boolean
  },
  { href, disabled, selection }: { href?: string; disabled?: boolean; selection?: string },
): ChoicePress {
  if (disabled || event.defaultPrevented) return "ignore"
  const target = event.target as Element | null
  const surface = event.currentTarget as Element | null
  if (target && surface && target !== surface) {
    if (!surface.contains(target) || target.closest(CONTROL)) return "ignore"
  }
  if (selection) return "ignore"
  if (href && (event.metaKey || event.ctrlKey || event.shiftKey)) return "tab"
  return "go"
}

/**
 * A whole row can open a detail pane, navigate or toggle a setting. Only
 * the consequence differs. Check the original press before firing it.
 */
export function surfacePress(
  event: MouseEvent<HTMLElement>,
  activate: () => void,
  options: { href?: string; disabled?: boolean } = {},
) {
  const press = choicePress(event, { ...options, selection: window.getSelection()?.toString() })
  if (press === "tab" && options.href) window.open(options.href, "_blank")
  else if (press === "go") activate()
}
