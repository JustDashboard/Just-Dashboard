import { mark } from "@/lib/mark"

/** On a phone a page draws its title unless its pane is marked (`PHONE_TITLE` in `page.tsx`). */
function nameThePane(line: Element | null) {
  const pane = line?.closest("[data-slot=sidebar-inset]")
  return pane ? mark(pane, "data-named") : undefined
}

/** What the line that names a page is given, so its name is not drawn twice: `<div {...NAMES_PAGE}>`. */
export const NAMES_PAGE = { "data-identity": "", ref: nameThePane } as const
