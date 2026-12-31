"use client"

import { useCallback, useState } from "react"
import Link from "@/components/link"
import { Users } from "@/components/icons"
import { cn } from "@/lib/utils"
import { plural } from "@/lib/format"
import { FactLine } from "@/components/fact-line"
import { DETAIL_VIEW_SCROLL, DetailPage } from "@/components/detail-page"
import { FormFact, FormFacts } from "@/components/form"
import { DiscardDialog } from "@/components/discard-guard"
import { EmptyState } from "@/components/state"
import { ViewTabs } from "@/components/tabs"
import { Button } from "@/components/ui/button"
import { TabsContent } from "@/components/ui/tabs"
import { useRouteGuard, useUnloadGuard } from "@/hooks/use-route-guard"
import {
  accessHref,
  isAccountTab,
  type AccountTab,
} from "@/components/database/ops/account-address"
import { AccountMark, AccountName } from "@/components/database/ops/access-parts"
import { useDatabase } from "@/components/database/shell/database-context"

/** One view of an account's page. */
export type AccountView = {
  key: AccountTab
  label: string
  count?: number
  /** The view holds work that has not been saved: a dot beside its name. */
  unsaved?: boolean
}

/**
 * One account, user or role of a database's server, as a place of its own.
 *
 * It was a sheet over the Access list in three engines' clothes: a SQL
 * account's attributes and its whole grants editor, a key–value user's rule
 * and the form that rewrites it, a document user's roles — each in a drawer's
 * width, over the list it came from. So an account is a destination with a
 * way back, the way a process and a unit are (`procs/process-page`): the line
 * it opens on, with the selected view in the address
 * (`?tab=`). Back carries the list’s filter even on a narrow screen.
 *
 * The page holds the largest unsaved work of the section — a set of staged
 * grants, a rule being rewritten — so every way off it asks first while any is
 * held, including the return link to Access and reload.
 * A cancellable same-document Back can ask before the account unmounts.
 */
export function AccountFrame({
  name,
  host,
  kind,
  show,
  identity,
  views,
  unsaved = 0,
  children,
}: {
  name: string
  host?: string
  kind: "Account" | "User"
  show?: string
  /** The line the page opens on. */
  identity: React.ReactNode
  /** One view needs no switcher. */
  views: AccountView[]
  /** How many changes the page holds that were not saved. */
  unsaved?: number
  children: (tab: AccountTab) => React.ReactNode
}) {
  const { id, conn, engine, param, select } = useDatabase()
  const asked = param("tab")
  const tab = views.find((view) => view.key === asked)?.key ?? views[0].key
  const setTab = useCallback(
    (next: string) => {
      if (!isAccountTab(next)) return
      // Replaced, not pushed: a view is not a place Back should step through.
      select({ tab: next === views[0].key ? null : next })
    },
    [select, views],
  )

  const [leaving, setLeaving] = useState<() => void>()
  useRouteGuard(
    unsaved > 0,
    (go) => setLeaving(() => go),
    (to) =>
      to.origin === window.location.origin &&
      (to.pathname !== window.location.pathname ||
        (!engine.can("aclRules") &&
          (to.searchParams.get("host") || undefined) !== (param("host") || undefined))),
  )
  useUnloadGuard(unsaved > 0)

  const label = host ? `${name}@${host}` : name
  const page = engine.section("access")?.title ?? "Access"

  return (
    <>
      <DetailPage
        name={kind}
        stateKey={`databases.${id}.account`}
        back={{ href: accessHref(id, show), label: page }}
        title={`${conn.name} · ${page} · ${label}`}
        identity={identity}
      >
        <ViewTabs
          pageViews
          label={`Views of ${label}`}
          value={tab}
          onValueChange={setTab}
          hideWhenSingle
          rootClassName="min-h-0 flex-1"
          views={views.map((view) => ({
            key: view.key,
            label: view.label,
            count: view.count,
            dot: view.unsaved ? { tone: "warning", label: "unsaved changes" } : undefined,
          }))}
        >
          {children(tab)}
        </ViewTabs>
      </DetailPage>
      <DiscardDialog
        open={leaving !== undefined}
        onStay={() => setLeaving(undefined)}
        title="Unsaved changes"
        description={`${label} holds changes that have not been saved`}
        discard="Discard and go on"
        subject={
          <div className="flex min-w-0 items-center gap-3">
            <AccountMark name={name} />
            <div className="min-w-0 space-y-0.5">
              <p className="truncate">
                <AccountName name={name} host={host} className="text-body font-medium" />
              </p>
              <FormFacts>
                <FormFact label="Not saved">{plural(unsaved, "change")}</FormFact>
              </FormFacts>
            </div>
          </div>
        }
        onDiscard={() => {
          setLeaving(undefined)
          leaving?.()
        }}
      >
        Nothing here has been sent to the server yet. Going on throws it away.
      </DiscardDialog>
    </>
  )
}

/**
 * One view of the account. `keep` leaves it mounted while
 * another view is on screen: the grants staged in one are still staged after
 * a look at the settings.
 */
export function AccountPane({
  view,
  keep,
  className,
  children,
}: {
  view: AccountTab
  keep?: boolean
  className?: string
  children: React.ReactNode
}) {
  return (
    <TabsContent
      value={view}
      forceMount={keep || undefined}
      // The scroller from `xl`, inside the detail page's: a field reached by
      // Tab stops short of the save bar here too (globals.css).
      data-detail-scroll
      className={cn(
        "min-h-0 flex-1 data-[state=inactive]:hidden",
        DETAIL_VIEW_SCROLL,
        // Room at the sides for what reaches past the column's edge — a
        // switch row's wash, a focus ring — which the scroller would cut,
        // and then scroll sideways to show.
        "xl:-mx-3 xl:overflow-x-hidden xl:px-3",
        className,
      )}
    >
      {children}
    </TabsContent>
  )
}

/**
 * The facts under an account's name, held to one line: what does not fit is
 * cut at the line's end rather than wrapped to a second, so the line is the
 * same height before the account is read and after, on every width.
 */
export function AccountFacts({ children }: { children: React.ReactNode }) {
  return (
    <FactLine nowrap className="whitespace-nowrap">
      {children}
    </FactLine>
  )
}

/** The address names an account the server does not have. */
export function NoSuchAccount({
  name,
  host,
  noun,
  children,
}: {
  name: string
  host?: string
  noun: "account" | "user"
  /** Why it may be gone, in a sentence. */
  children: React.ReactNode
}) {
  const { id } = useDatabase()
  return (
    <EmptyState
      icon={Users}
      title={`No ${noun} named ${host ? `${name}@${host}` : name} on this server`}
      description={children}
      action={
        <Button size="sm" variant="outline" asChild>
          <Link href={accessHref(id)}>Back to the {noun}s</Link>
        </Button>
      }
    />
  )
}
