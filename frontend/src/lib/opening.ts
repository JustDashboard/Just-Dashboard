import { notify } from "@/lib/toast"

/**
 * Something that opens once what it shows has been read: an editor filled from the row as the
 * server has it now (`lib/current-row.ts`).
 *
 * Nearly always the answer is there before anybody could tell. When it is not, the control that was
 * pressed shows that it was (`[data-opening]` in globals.css), and the reader is free to go on with
 * something else. Then it does not open any more: a form that appears over another page, over a
 * dialog that was opened since, or under somebody's typing is worse than one that has to be asked
 * for again.
 */

/** Where the reader is, as far as a thing that opens over the page is concerned. */
export type Scene = {
  address: string
  /** What stands over the page: dialogs, and menus and lists. */
  dialogs: readonly unknown[]
  menus: readonly unknown[]
  /** The field being typed in. */
  field?: unknown
}

/** Whether the reader is still where `then` was, and has nothing else in hand. */
export const stillThere = (then: Scene, now: Scene) =>
  now.address === then.address &&
  now.dialogs.length === then.dialogs.length &&
  now.dialogs.every((one) => then.dialogs.includes(one)) &&
  // The menu the press was made in closes by itself.
  now.menus.every((one) => then.menus.includes(one)) &&
  (now.field === undefined || now.field === then.field)

const standing = (roles: string[]) => [
  ...document.querySelectorAll(
    roles.map((role) => `[role=${role}]:not([data-state=closed])`).join(),
  ),
]

const FIELD =
  "input:not([type=checkbox],[type=radio],[type=button]),textarea,[contenteditable=true]"

function scene(): Scene {
  const focused = document.activeElement
  return {
    address: window.location.pathname + window.location.search,
    dialogs: standing(["dialog", "alertdialog"]),
    menus: standing(["menu", "listbox"]),
    field: focused?.matches(FIELD) ? focused : undefined,
  }
}

/**
 * The control whose press is being handled. For an item of a menu, which is gone a moment later, it
 * is what the menu was opened from.
 */
function pressed(): Element | undefined {
  const from = window.event?.target
  if (!(from instanceof Element)) return undefined
  const menu = from.closest("[role=menu]")
  if (!menu) return from.closest("button,a,[role=button]") ?? undefined
  return (
    document.querySelector(`[aria-controls="${CSS.escape(menu.id)}"]`) ??
    document.querySelector("[data-slot=context-menu-trigger][data-state=open]") ??
    undefined
  )
}

/** Says on a control that what it opens is on its way. Returns what ends that. */
function held(control: Element | undefined) {
  control?.setAttribute("data-opening", "")
  control?.setAttribute("aria-busy", "true")
  return () => {
    control?.removeAttribute("data-opening")
    control?.removeAttribute("aria-busy")
  }
}

let asked = 0
let letGo = () => {}

/**
 * Reads, and opens what was read, for the press that is being handled. Only the last thing asked
 * for opens. One that cannot be read says so, to a reader who still waits for it.
 */
export async function openWhenRead<R>(read: () => Promise<R>, open: (read: R) => void) {
  const mine = ++asked
  const then = scene()
  letGo()
  const over = (letGo = held(pressed()))
  const wanted = () => mine === asked && stillThere(then, scene())
  try {
    const now = await read()
    if (wanted()) open(now)
  } catch (err) {
    if (wanted()) notify.error("Not opened for editing", err)
  } finally {
    over()
  }
}
