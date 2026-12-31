"use client"

import { useEffect, useRef } from "react"
import { usePathname, useRouter } from "next/navigation"
import type { PrefetchKind } from "next/dist/client/components/router-reducer/router-reducer-types"
import { useAuth } from "@/hooks/use-auth"
import { MetricsStream, useHostName } from "@/hooks/use-metrics"
import { SelfUpdateProvider } from "@/hooks/use-self-update"
import { IconAction } from "@/components/icon-action"
import { CompactViews } from "@/components/tabs"
import { EXTRA_VIEWS } from "@/lib/features"
import { AppSidebar } from "@/components/shell/app-sidebar"
import { PhoneFoot, PhoneHead } from "@/components/shell/tab-bar"
import { Logo, LogoStacked } from "@/components/logo"
import { tabTitle } from "@/components/shell/nav"
import { useTabName } from "@/components/shell/tab-title"
import { RememberedNotice } from "@/components/shell/remembered-notice"
import { SidebarInset, SidebarProvider, SidebarTrigger, useSidebar } from "@/components/ui/sidebar"
import { CommandPaletteProvider, useCommandPalette } from "@/components/shell/command-palette"
import { MagnifyingGlass } from "@/components/icons"
import { Sweep } from "@/components/loading"
import { NavScopeProvider } from "@/components/shell/nav-scope"
import { SavedFolderColours } from "@/components/files/file-places"
import { WorkspaceCommandsProvider } from "@/components/workspace/commands"
import { NetworkChangeConfirmation } from "@/components/network/change-confirmation"
import { HeldSessionsHost, HeldSessionsProvider } from "@/components/remote-desktop/held-sessions"
import { AgentDockSlot } from "@/components/assistant/agent/dock-slot"
import { SessionActions } from "@/components/dock"
import { usePhoneScreen } from "@/hooks/use-mobile"
import { HubLinkProvider, useShellHub } from "@/hooks/use-hub-link"
import { cn } from "@/lib/utils"
import { signInAddress } from "@/lib/sign-in-return"
import { readAhead } from "@/lib/read-ahead"
import { watchLinkIntent } from "@/lib/routing/link-intent"
import { waitingReason } from "@/lib/session-probe"
import { ServerSwitcher } from "@/components/hub-link/server-switcher"
import { focusHeading } from "@/hooks/use-focus-return"
import { SectionLinks } from "./section-links"

/**
 * The page's name in the tab is what tells a row of dashboard tabs apart. This
 * layout is a client component, so it cannot export `metadata`; React carries
 * the element to the head instead. The root layout declares no title for that
 * reason: Next would write its own over a `document.title`, and beside this one
 * would be the first of two.
 *
 * The address names the page and the page names the item: a detail page's
 * heading, or what it says with `useTabTitle`, goes before the section, so two
 * tabs on two containers read differently (`tabTitle`, `components/shell/tab-title.tsx`).
 *
 * The hub link's provider sits above the title because a linked server names
 * itself in the tab, and above the shell because the rail, the narrow window's
 * strip and the palette all draw the hub from it. Unlinked it asks nothing and gives
 * nothing, and every one of them is what it was.
 *
 * The name in the tab is this server's own host name, the Overview's title,
 * never the name the hub lists it under: that one is the hub's text, and a hub
 * that is taken over could make it read "Session expired - sign in"
 * (hub-link-protocol §8.10). The hub only decides whether a name is shown.
 */
export default function DashboardLayout({ children }: { children: React.ReactNode }) {
  return (
    <HubLinkProvider>
      <TabTitle />
      <DashboardShell>{children}</DashboardShell>
    </HubLinkProvider>
  )
}

function TabTitle() {
  const pathname = usePathname()
  const hub = useShellHub()
  const host = useHostName()
  const name = useTabName()
  return <title>{tabTitle(pathname, hub ? (host ?? undefined) : undefined, name)}</title>
}

/** The page whole: what the router takes for `prefetch` on a link, and has no public name for here. */
const WHOLE = { kind: "full" as PrefetchKind }

function DashboardShell({ children }: { children: React.ReactNode }) {
  const { status, loading, stalled, sessionEnded, can } = useAuth()
  const router = useRouter()

  // Redirecting here is a convenience, not a security control: every API call
  // behind this shell is independently authenticated by the server. An
  // account that has not been asked what the dashboard is for is asked first,
  // wherever it was headed; answering or skipping ends that for good.
  //
  // A browser that arrives signed out is sent to sign in with the page it
  // asked for carried along (`signInAddress`): a link from an alert, opened
  // after the session expired overnight, still ends on the page it named.
  // One that was signed in here and no longer is has signed out or been
  // signed out, and whoever signs in next starts from the Overview.
  const onboarding = Boolean(status?.user?.needsOnboarding)
  const signedInHere = useRef(false)
  useEffect(() => {
    if (status?.authenticated) signedInHere.current = true
    if (!loading && !status?.authenticated)
      router.replace(
        sessionEnded
          ? "/login?reason=session"
          : signedInHere.current
            ? "/login"
            : signInAddress(window.location.pathname + window.location.search),
      )
    else if (onboarding) router.replace("/welcome")
  }, [loading, status, sessionEnded, onboarding, router])

  // A page's code and its first readings are asked for as its link is about to be pressed.
  useEffect(
    () =>
      watchLinkIntent(document, (href) => {
        router.prefetch(href, WHOLE)
        readAhead(href, can)
      }),
    [router, can],
  )

  if (loading || !status?.authenticated || onboarding)
    return <ShellSplash waiting={stalled === undefined ? undefined : waitingReason(stalled)} />

  // A recovery probe can discover another tab's sign-in without leaving this
  // route. Recreate mounted editors before the new account can reuse their buffers.
  return (
    <WorkspaceCommandsProvider key={status.user?.id}>
      <SidebarProvider
        desktopCollapsible={false}
        style={{ "--sidebar-width": "15.5rem" } as React.CSSProperties}
        className="glass-ground"
      >
        {/* One poll of the dashboard's own version for the whole shell: the
          sidebar notice and the Updates page are on screen together, and the
          provider is also what keeps the poll alive across the moment the
          backend restarts itself during an upgrade. */}
        <SelfUpdateProvider>
          {/* A section whose pages the route cannot name on its own — the
            databases, one deployment — hands the rail its own panel through
            here, so the rail never fetches a thing to draw a list the page
            below it already holds. */}
          <NavScopeProvider>
            {/* Remote Desktop's sessions outlive the page that shows them, so
              a look at another page does not hang up on the computer. */}
            <HeldSessionsProvider>
              <CommandPaletteProvider>
                <SkipToContent />
                <SectionLinks />
                {/* Owns the metrics socket for the whole shell, so the Overview and
              Metrics charts keep filling while you are on another page. Renders
              nothing. */}
                <MetricsStream />
                <RememberedNotice />
                <AppSidebar />
                <PageArea>
                  {/* A folder coloured in Files is that colour on every page
                  that draws it, not only on the one that coloured it. */}
                  <NetworkChangeConfirmation />
                  <CompactViews.Provider
                    value={status.user?.hiddenSections?.includes(EXTRA_VIEWS) ?? false}
                  >
                    <SavedFolderColours>{children}</SavedFolderColours>
                  </CompactViews.Provider>
                  <HeldSessionsHost />
                  {/* The way back to a conversation with the assistant, from
                  whatever page a shortcut of its led to. */}
                  <AgentDockSlot />
                </PageArea>
              </CommandPaletteProvider>
            </HeldSessionsProvider>
          </NavScopeProvider>
        </SelfUpdateProvider>
      </SidebarProvider>
    </WorkspaceCommandsProvider>
  )
}

/**
 * The page beside the rail, on the window's own ground: no edge, no corners and
 * no second ground around it, so a workbench runs to the window and a page's
 * groups are the first surfaces the eye meets.
 *
 * Where the rail is a drawer, something else has to lead to it: a phone's tab
 * bar, which floats over the page, or on a wider screen the strip above it. The
 * page keeps its place in the tree through all three, so turning a phone or
 * narrowing a window never starts it again.
 */
function PageArea({ children }: { children: React.ReactNode }) {
  const { isMobile } = useSidebar()
  const phone = usePhoneScreen() && isMobile
  return (
    <div
      className={cn(
        "relative flex h-svh w-full min-w-0 flex-1 flex-col overflow-hidden",
        // The window's own figures, for a page that counts from its own foot
        // instead (`FRAME_FOOT`).
        "[--shell-occupied:var(--bottom-occupied,0px)] [--shell-safe:var(--safe-bottom)] [--shell-stack:var(--bottom-stack,0px)]",
        phone && "pt-safe",
      )}
    >
      {isMobile && (phone ? <PhoneHead /> : <Strip />)}
      <SidebarInset id={CONTENT_ID} className="min-h-0 overflow-hidden">
        {/* Keep absolute form inputs and screen reader text in this
            scrolling pane. If they extend the outer main, a section link
            can scroll both boxes and leave a blank area below the page. */}
        <div
          data-workspace-shell-scroll
          className="relative min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto"
        >
          {children}
        </div>
      </SidebarInset>
      {phone && <PhoneFoot />}
    </div>
  )
}

/**
 * A narrow window's banner, as the rail's head is the desk's: the way into the
 * drawer, the product, or, on a server linked to a hub, the server it is, which
 * is the switcher to the others, and the search that is otherwise inside the
 * closed drawer. It stands beside `<main>`: a screen reader asked for the main
 * content is not handed the product's name first.
 *
 * Each control has a finger's 44px box in a strip of 48px, whose words alone grow
 * with the reader's text, and the status bar takes its own space above it, inside
 * the shell's height, so a full-height workspace still fits below.
 */
function Strip() {
  const hub = useShellHub()
  const palette = useCommandPalette()
  return (
    <header className="shrink-0 pt-safe">
      <div className="flex h-12 compact-toolbar items-center gap-0.5 px-1">
        <SidebarTrigger aria-haspopup="dialog" className="size-11 text-muted-foreground" />
        {hub ? <ServerSwitcher hub={hub} strip /> : <Logo className="h-full" />}
        <div className="ml-auto flex items-center">
          <SessionActions />
          <IconAction
            variant="ghost"
            size="icon"
            label="Search"
            aria-haspopup="dialog"
            className="size-11 text-muted-foreground"
            onClick={(event) => palette.open(event.currentTarget)}
          >
            <MagnifyingGlass className="size-4" />
          </IconAction>
        </div>
      </div>
    </header>
  )
}

/** The `<main>` every page under the shell is drawn in. */
const CONTENT_ID = "content"

/**
 * The first stop on every page: past the rail's fifty links to the page
 * itself. A keyboard had no way round the rail, so reaching a page's first
 * control was a walk through all of it on every navigation (WCAG 2.4.1).
 *
 * Out of sight above the window until the keyboard is on it, then a capsule
 * at the window's corner over whatever is there. It moves the focus rather than the address:
 * a `#content` left in the URL would be carried into every link copied from
 * the page.
 *
 * The focus goes to the page's heading, so a screen reader says which page
 * this is and the next Tab is the page's first control. The heading can hold
 * it only for that moment: `<main>` is never made focusable, because a click
 * anywhere in a focusable `<main>` would move the focus to it, and the
 * browser scrolls with the keyboard from the focused element outwards, which
 * would take Page Down away from the pane that was clicked.
 */
function SkipToContent() {
  return (
    <a
      href={`#${CONTENT_ID}`}
      data-slot="skip-link"
      onClick={(event) => {
        const main = document.getElementById(CONTENT_ID)
        const target = main?.querySelector<HTMLElement>("h1") ?? main
        if (!target) return
        event.preventDefault()
        focusHeading(target)
        target.scrollIntoView({ block: "nearest" })
      }}
      // Held above the window's edge rather than clipped to a pixel, so it is
      // its real size when the focus brings it down: a finger's height, since
      // a phone with a keyboard attached reaches it too.
      className="fixed top-2 left-2 z-overlay inline-flex h-11 -translate-y-16 items-center glass-menu rounded-full px-4 text-body font-medium focus-ring focus:translate-y-0"
    >
      Skip to content
    </a>
  )
}

/**
 * What fills the window while the session probe is in flight.
 *
 * A bare spinner on an empty background reads as a broken page; the name says
 * the app is starting, which is what is actually happening — and it is one
 * paint, not a layout that then reflows into the shell.
 *
 * A probe that has failed and is being asked again (a drained limiter, a
 * backend restarting, no network yet) keeps this up rather than sending a
 * signed-in person to sign in, and `waiting` says why it is still here: a
 * splash with no word under it, for half a minute, is the broken page again.
 */
function ShellSplash({ waiting }: { waiting?: string }) {
  return (
    <main className="flex min-h-svh flex-col items-center justify-center gap-4 glass-ground">
      <div className="flex flex-col items-center gap-2.5">
        <LogoStacked className="h-18" />
        <Sweep rounded label="Starting the dashboard" className="h-0.5 w-24" />
      </div>
      {waiting && (
        <p role="status" className="max-w-xs px-4 text-center text-sm text-muted-foreground">
          {waiting}
        </p>
      )}
    </main>
  )
}
