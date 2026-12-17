"use client"

import { DetailPage } from "@/components/detail-page"
import { Page, PageContext } from "@/components/page"
import { ViewTabList } from "@/components/tabs"
import { Tabs, TabsContent } from "@/components/ui/tabs"
import { BlockedState } from "@/components/database/kit"
import { capitalize } from "@/components/database/kit/figures"
import { ServerDown, isDown } from "@/components/database/ops/performance-parts"
import { useDatabase } from "@/components/database/shell/database-context"

/**
 * The shape of a page Performance opens for one thing — a statement, a table,
 * a session — which is the process page's (`procs/process-page`): a way back,
 * the identity line, the views as a view strip with the open one in
 * the address.
 *
 * Each of the three was a sheet over its list until 0.8.7. A statement's
 * seven figures, its whole text and a form for its plan in a sheet's width,
 * over a table nobody could read behind it, is a page crammed into a drawer.
 */
export type DetailHeadSpec = {
  /** The page's name for assistive technology and the tab. */
  title: string
  back: { href: string; label: string }
  noun: string
}

export function DetailFrame({
  head,
  identity,
  children,
}: {
  head: DetailHeadSpec
  /** The identity line, held with the head while the views scroll. */
  identity?: React.ReactNode
  children: React.ReactNode
}) {
  const { id } = useDatabase()
  const { noun } = head
  return (
    <DetailPage
      name={capitalize(noun)}
      stateKey={`databases.${id}.performance.${noun}`}
      back={head.back}
      title={head.title}
      identity={identity}
    >
      {children}
    </DetailPage>
  )
}

export type DetailView<T extends string> = { key: T; label: string; count?: number }

/**
 * The page's view, as the address has it: `?tab=`, absent for the first. It
 * is replaced and not pushed — a view is not a place Back should step
 * through — and a tab the page does not have is its first.
 */
export function useDetailTab<T extends string>(views: readonly DetailView<T>[]) {
  const { param, select } = useDatabase()
  const asked = param("tab")
  const first = views[0]?.key
  const tab = (views.find((view) => view.key === asked)?.key ?? first) as T
  const setTab = (next: string) => select({ tab: next === first ? null : next })
  return [tab, setTab] as const
}

/** The view strip and the open view under it, which scrolls by itself where the page is held to the window. */
export function DetailTabs<T extends string>({
  label,
  views,
  tab,
  onTab,
  children,
}: {
  label: string
  views: readonly DetailView<T>[]
  tab: T
  onTab: (tab: string) => void
  children: React.ReactNode
}) {
  return (
    <Tabs value={tab} onValueChange={onTab} className="min-h-0 flex-1 gap-0">
      <ViewTabList label={label} views={[...views]} value={tab} />
      <TabsContent
        value={tab}
        data-slot="detail-view"
        className="min-h-0 min-w-0 flex-1 pt-6 xl:overflow-y-auto"
      >
        {children}
      </TabsContent>
    </Tabs>
  )
}

/**
 * The gate every one of these pages stands behind: its engine has the thing,
 * and its server is there to ask. An address typed for an engine without
 * statements says so in the engine's terms, with the way back, and asks the
 * server nothing.
 */
export function DetailGate({
  has,
  thing,
  children,
}: {
  /** The engine keeps what this page is about. */
  has: boolean
  /** What the page would have shown: "a statement's figures". */
  thing: string
  children: React.ReactNode
}) {
  const { engine, status, href } = useDatabase()
  if (!has) {
    return (
      <Page>
        <PageContext eyebrow="Databases" title="Performance" />
        <BlockedState
          engine={engine}
          thing={thing}
          href={href("performance")}
          action="Open Performance"
        >
          {engine.label} has nothing of the kind for this page to read.
        </BlockedState>
      </Page>
    )
  }
  if (isDown(status.state)) {
    return (
      <Page>
        <PageContext eyebrow="Databases" title="Performance" />
        <ServerDown what="Performance" />
      </Page>
    )
  }
  return <>{children}</>
}
