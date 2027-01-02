"use client"

import { usePathname } from "next/navigation"
import { cn } from "@/lib/utils"
import { Fact, FactLine } from "@/components/fact-line"
import type { SectionId } from "@/components/database/engine"
import { EngineMark } from "@/components/database/kit/engine-mark"
import { EnvironmentTag, ProtectedTag } from "@/components/database/kit/environment-tag"
import { ConnectPopover } from "@/components/database/shell/connect-popover"
import { ConnectionSwitcher } from "@/components/database/shell/connection-switcher"
import { useDatabase } from "@/components/database/shell/database-context"
import { DatabaseHeader, OpenContents } from "@/components/database/shell/database-header"
import { DatabaseVerbs } from "@/components/database/shell/database-verbs"
import { connectionFacts } from "@/components/database/shell/facts"
import { databaseHead, fillsUnderHeader } from "@/components/database/shell/header-rule"
import { useDatabaseNavScope } from "@/components/database/shell/nav-scope"
import { databasePlace } from "@/components/database/shell/routes"
import { DatabaseStatusMark } from "@/components/database/shell/status"

/** Pages under the full header that carry their own brand-faced primary action. */
const PAGE_COMMAND: readonly SectionId[] = ["assistant", "search", "generate"]

/**
 * The frame around every page of one database.
 *
 * It publishes the database's pages to the rail, draws what the page opens
 * on, and hands the rest of the window to the page. What a page opens on is
 * decided in `header-rule.ts`, once for all of them:
 *
 * - **The database's header**, on every page that has no line of its own to
 *   open on: Home, Performance, Access, Alerts, Backups, Import, Logs,
 *   Generate, Search, the assistant, every Settings page, and an address that
 *   is none of them. It is the same header at the same height on each, as a
 *   project's is, and it scrolls with a reading page as a project's does.
 * - **The one-line strip**, over the page of one item (a statement, a table,
 *   a session, an account), which opens on that item's own identity line.
 * - **Nothing**, over Data, Query, Schema and the Diagram: their frame's own
 *   head is the database's line (`workbench/chrome.tsx`).
 *
 * The page's region is a definite height with its own scroll, so a reading
 * page scrolls inside it, header and all, and a page held to the window is
 * exactly the space that is left: under the strip, or under the header for
 * the two that are held to the window beneath it (the assistant, Logs).
 *
 * The page region is keyed on the connection and on what it is: every read
 * under it names the connection in its own dependencies, and a switch that
 * kept the old page mounted would draw one database's rows under another's
 * name for a poll. A server that turns out to be another product — one that
 * was stopped when the page opened, and answered as MariaDB once started —
 * gets its pages mounted afresh for the same reason: the page that was there
 * was built for an engine this is not.
 */
export function DatabaseShell({ children }: { children: React.ReactNode }) {
  const { conn, engine } = useDatabase()
  const pathname = usePathname()
  useDatabaseNavScope()
  const head = databaseHead(pathname, engine.section)
  const fills = head === "full" && fillsUnderHeader(pathname, engine.section)
  const place = databasePlace(pathname)
  const openVariant =
    place && PAGE_COMMAND.includes(place.section) && engine.section(place.section)
      ? "outline"
      : "default"
  return (
    <div className="flex h-full min-h-0 flex-col">
      {head === "strip" && <IdentityStrip />}
      <div
        key={`${conn.id}:${engine.id}`}
        data-slot="database-pages"
        className={cn(
          "@container/db min-h-0 min-w-0 flex-1 overflow-y-auto",
          // A page that arrives is brought into view by its own first
          // element, which stands under the header: without room above it
          // the region stopped with the header scrolled just out of sight.
          head === "full" && "[&_[data-slot=page]]:scroll-mt-96",
          fills && "flex flex-col",
        )}
      >
        {head === "full" && (
          // The page's own gutters and measure, so the header's edges are the
          // edges of what stands under it. It keeps the strip's slot name:
          // whatever asks a database's page which database it is finds it here.
          <div
            data-slot="database-strip"
            data-head="page"
            className="mx-auto w-full max-w-[1640px] min-w-0 shrink-0 px-(--page-inset) pt-6 page-inset"
          >
            <DatabaseHeader openVariant={openVariant} />
          </div>
        )}
        {fills ? <div className="min-h-0 min-w-0 flex-1">{children}</div> : children}
      </div>
    </div>
  )
}

/**
 * Which database this is, over the page of one of its items: a smaller copy
 * of the database's header, in its order. Its engine, its name as the control
 * that goes to another, whether it answers beside the name, what it is and
 * where, what it is for; and at the end the same three things the header
 * ends in — the command that opens its contents, Connect, and its verbs.
 *
 * It dropped the command and stood the state at the far end beside Connect,
 * so going from Access to an account moved the state and changed the verbs.
 *
 * The page under it opens on the item's own identity line. Reserve the
 * switcher's name beside the mark first. Status can drop below it and at
 * very large text sizes the commands can take the next row too.
 *
 * What fits is decided by the strip's own width, not the window's (§12): the
 * rail beside it takes a fifth of a laptop. The name gives way before
 * anything is drawn over anything — it truncates, and the facts go first.
 * Below the width where the labels fit beside the status they take a line of
 * their own under the name rather than leave: "production" and "protected"
 * are the two words a page must not lose on a phone. On a phone the command
 * and Connect keep their glyphs and lose their words.
 */
function IdentityStrip() {
  const { conn, summary, engine, status, readOnly } = useDatabase()
  const labelled = Boolean(conn.environment?.trim()) || readOnly
  return (
    <div data-slot="database-strip" className="@container shrink-0 border-b border-hairline">
      <div className="mx-auto flex w-full max-w-[1640px] min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5 px-(--page-inset) py-2 page-inset @max-lg:py-1.5 @max-2xs:compact-toolbar @max-2xs:gap-x-1.5">
        {/* The state stands under the name, not under the mark: the two are
            one column beside it, as a row's title and its second line are. */}
        <div className="flex min-w-0 flex-1 items-center gap-x-3 @max-lg:grid @max-lg:grid-cols-[auto_minmax(0,1fr)] @max-xs:basis-full">
          <EngineMark engine={engine} size="sm" className="@max-lg:row-span-2" />
          <ConnectionSwitcher className="@max-lg:justify-self-start" />
          <DatabaseStatusMark status={status} className="@max-lg:col-start-2" />
          {/* What it is and where, for a strip with the width to say it.
              The home says the same in full, so a narrow one loses nothing
              it cannot reach. It shrinks long before the name does. */}
          <FactLine
            nowrap
            className="hidden shrink-[1000] text-body text-muted-foreground @4xl:block"
          >
            {connectionFacts(conn, engine, summary).map((fact) => (
              <Fact
                key={fact.key}
                title={fact.title}
                mono={fact.mono}
                className={cn(fact.mono && "text-xs")}
              >
                {fact.text}
              </Fact>
            ))}
          </FactLine>
        </div>
        {labelled && (
          <div
            data-slot="database-labels"
            className="order-last flex min-w-0 basis-full flex-wrap items-center gap-x-2.5 @max-3xl:pl-11 @3xl:order-none @3xl:basis-auto"
          >
            <EnvironmentTag environment={conn.environment} />
            {readOnly && <ProtectedTag />}
          </div>
        )}
        <div className="flex shrink-0 items-center gap-2">
          <OpenContents compact />
          <ConnectPopover />
          <DatabaseVerbs />
        </div>
      </div>
    </div>
  )
}
