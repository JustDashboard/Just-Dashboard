"use client"

import { useCallback, useState } from "react"
import { useSearchParams } from "next/navigation"
import { useViewState } from "@/lib/view-state"
import { Page, PageContext, type Back } from "@/components/page"
import { useHistoryVisit } from "@/components/workspace/history"
import { Workspace, WorkspaceHelp } from "@/components/workspace/workspace"

/**
 * The view on screen, kept in the address as `?tab=` (or `param`). The first
 * view is the bare address. It is written to the history at once, replaced
 * rather than pushed: a view is not a place Back steps through, and a write
 * held back by a debounce would cancel a navigation the router has pending.
 * An address that changes under the page (a link to another view of the same
 * thing, or to the bare page) is followed, by the same rules it opens on.
 *
 * With `remember`, the last view is kept under that key and a page opened
 * without `?tab=` opens on it. With `keepMounted`, the third value is the
 * views visited so far, so their panes can stay mounted and keep their state.
 */
export function useDetailTab<T extends string>(
  tabs: readonly T[],
  { param = "tab", remember }: { param?: string; remember?: string; keepMounted?: boolean } = {},
): [T, (next: string) => void, ReadonlySet<T>] {
  const search = useSearchParams()
  const first = tabs[0]
  const [remembered, keep] = useViewState<string>(remember ?? "detail-page.tab", first)
  const asked = search.get(param)
  // A bare address opens on the remembered view, or the first.
  const bare = remember ? remembered : first
  const [chosen, setChosen] = useState<string>(asked ?? bare)
  // Back can arrive before the router has drawn the tab just pressed. The
  // address then names the last tab we saw, even though we chose another.
  const visit = useHistoryVisit()
  const [seen, setSeen] = useState({ asked, visit })
  if (asked !== seen.asked || visit !== seen.visit) {
    setSeen({ asked, visit })
    // The bare address is followed too, by the rule it opens on: a page
    // left mounted on `?tab=ports` and handed its bare address showed Ports.
    setChosen(asked ?? bare)
  }
  const tab = (tabs as readonly string[]).includes(chosen) ? (chosen as T) : first
  const [visited, setVisited] = useState<ReadonlySet<T>>(() => new Set([tab]))
  if (!visited.has(tab)) setVisited(new Set([...visited, tab]))
  const setTab = useCallback(
    (next: string) => {
      setChosen(next)
      if (remember) keep(next)
      const url = new URL(window.location.href)
      if (next === first) url.searchParams.delete(param)
      else url.searchParams.set(param, next)
      // An address that already says the view is not written again: every
      // write drops a navigation the router has pending, and a page that
      // keeps its view in step from an effect (the GitHub repository's) ran
      // this just after a link had landed, under the reader's next press.
      if (url.href !== window.location.href) {
        window.history.replaceState(null, "", `${url.pathname}${url.search}`)
      }
    },
    [first, param, remember, keep],
  )
  return [tab, setTab, visited]
}

/** A view that scrolls by itself inside the body: it takes the body's foot over. */
export const DETAIL_VIEW_SCROLL = "xl:-mb-(--detail-foot) xl:overflow-y-auto xl:pb-(--detail-foot)"

/**
 * One item owns the available width. Back returns to its list, while the
 * identity stays in view above the desktop scroller. Narrow pages scroll as
 * a single column so the header never traps content below a short viewport.
 */
export function DetailPage({
  name,
  stateKey,
  rememberScroll,
  refresh,
  escape,
  back,
  title,
  actions,
  head,
  identity,
  children,
}: {
  name: string
  stateKey: string
  /** Restore the desktop body on Back only when stateKey identifies the item and view. */
  rememberScroll?: boolean
  refresh?: () => void
  /** True when the focused view handled Escape, for example to close a run. */
  escape?: () => boolean
  back?: Back
  title?: React.ReactNode
  actions?: React.ReactNode
  /** A custom context line replaces Back and the workspace help button. */
  head?: React.ReactNode
  identity?: React.ReactNode
  children: React.ReactNode
}) {
  return (
    <Workspace name={name} stateKey={stateKey} refresh={refresh} escape={escape}>
      {/* From xl the body keeps the page's foot inside it, so it runs to the
          window's edge as a page that scrolls whole does. */}
      <Page
        fill="xl"
        className="xl:pb-0 xl:[--detail-foot:calc(var(--page-foot)+var(--page-extra))]"
      >
        {/* The body holds its scrollbar's room from xl, in the page's own gutter. The head
            holds the same, whatever a browser gives a scrollbar, so both end on one edge;
            the 4px around it is what a focus ring needs of a box that clips. */}
        <div className="flex min-w-0 shrink-0 flex-col gap-4 xl:-my-1 xl:-mr-3.5 xl:-ml-1 xl:[scrollbar-gutter:stable] xl:overflow-hidden xl:p-1">
          {head ?? (
            <PageContext
              back={back}
              title={title ?? name}
              actions={
                <>
                  {actions}
                  <span className="max-sm:hidden">
                    <WorkspaceHelp compact />
                  </span>
                </>
              }
            />
          )}
          {identity}
        </div>
        <div
          data-detail-scroll
          data-workspace-scroll={rememberScroll || undefined}
          className="flex min-w-0 flex-col gap-6 xl:[container-type:size] xl:-mr-2.5 xl:min-h-0 xl:flex-1 xl:[scrollbar-gutter:stable] xl:overflow-y-auto xl:pb-(--detail-foot) xl:*:shrink-0"
        >
          {children}
        </div>
      </Page>
    </Workspace>
  )
}
