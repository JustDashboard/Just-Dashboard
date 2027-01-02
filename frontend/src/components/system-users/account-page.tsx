"use client"

import { TextLink } from "@/components/inline-link"
import { PageViewsWaiting } from "@/components/page-views"
import Link from "@/components/link"
import { useParams, useRouter } from "next/navigation"
import { createContext, useContext, useState } from "react"
import { FolderOpen, LockClosed, LockOpen, Logout, Terminal, Trash } from "@/components/icons"
import { useConfirm } from "@/components/confirm-dialog"
import { DetailPage, useDetailTab } from "@/components/detail-page"
import { Fact } from "@/components/fact-line"
import { IdentityHeader } from "@/components/identity-header"
import { Address } from "@/components/security/marks"
import { EmptyState, Notice } from "@/components/state"
import { LoadingRows } from "@/components/loading"
import { Status } from "@/components/status-dot"
import { partnerOf, signInSummary } from "@/components/system-users/access"
import { ActivityPanel, HistoryPanel } from "@/components/system-users/account-activity"
import { RemoveAccountDialog } from "@/components/system-users/account-removal"
import { RootPanel } from "@/components/system-users/account-root"
import { AccountSettings } from "@/components/system-users/account-settings"
import { SignInPanel } from "@/components/system-users/account-sign-in"
import { AccountMark, shellProduct } from "@/components/system-users/marks"
import { ReadFailed } from "@/components/system-users/read-state"
import { Button } from "@/components/ui/button"
import { ViewTabList, type TabView } from "@/components/tabs"
import { Tabs, TabsContent } from "@/components/ui/tabs"
import { TextShimmer } from "@/components/ui/text-shimmer"
import { Skeleton } from "@/components/ui/skeleton"
import { VerbMenu, type Verb } from "@/components/verbs"
import { usePoll } from "@/hooks/use-poll"
import { ApiError, del, get, patch } from "@/lib/api"
import { bytes, relativeTime } from "@/lib/format"
import { holdNavigation } from "@/lib/link-guard"
import { notify } from "@/lib/toast"
import type { BackupKeptPeer, SystemUserDetail } from "@/lib/types"
import { cn } from "@/lib/utils"
import { decodeSegment } from "@/lib/route-params"

type AccountContextValue = {
  user: SystemUserDetail
  /** The account's path, ready to have a route appended. */
  path: string
  /** Sent with every write: says a system account's editing was turned on. */
  query?: { allowSystem: true }
  readOnly: boolean
  refresh: () => void
  /** The account as the host has it now, for a change that writes a whole list of it. */
  fresh: () => Promise<SystemUserDetail>
  /** When the account was last asked for and answered (`PollState.asked`). */
  asked?: number
  /** The host has said something of it since the page opened: a form may be filled from it. */
  answered: boolean
}

const AccountContext = createContext<AccountContextValue | null>(null)

export function useAccount() {
  const value = useContext(AccountContext)
  if (!value) throw new Error("useAccount outside an account page")
  return value
}

// The third slot holds actions. Give them their own line before they
// squeeze the password, key or root explanation out of reach.
export const ACCESS_ROW = cn(
  "[&_.truncate:has([data-slot=explain])]:overflow-visible",
  "@max-3xs/access:mx-0! @max-3xs/access:grid @max-3xs/access:grid-cols-start-main @max-3xs/access:gap-y-2 @max-3xs/access:px-4!",
  "@max-3xs/access:*:nth-3:col-span-full @max-3xs/access:*:nth-3:compact-toolbar @max-3xs/access:*:nth-3:justify-end",
  "@max-3xs/access:[&_.truncate]:wrap-anywhere @max-3xs/access:[&_.truncate]:whitespace-normal",
)

const TABS = ["overview", "settings", "history"] as const
type Tab = (typeof TABS)[number]

const BACK = { href: "/system-users", label: "System users" }

/**
 * One account, from its access to its history and settings.
 *
 * It was one long page until 0.8.7: how it gets in, how far it reaches, what
 * it is doing, what it has done, and three folded boxes of settings at the
 * foot, each with a Save of its own. The sections an operator opens an account
 * for stay together on the first view (a key is usually changed by somebody
 * about to look at what that key could do), and the two that are read apart
 * from them have views of their own: Settings, a form in one column saved by
 * one bar, and History. The view is in the address, so a link can open an
 * account's settings.
 *
 * Deleting is a verb and not a view, because it is rare and it opens its own
 * reading of what would go.
 */
export function AccountPage() {
  const params = useParams<{ name: string }>()
  const name = decodeSegment(params.name)
  const [tab, setTab] = useDetailTab(TABS, { remember: "system-users.account.tab" })
  const path = `/system-users/${encodeURIComponent(name)}`
  const account = usePoll((signal) => get<SystemUserDetail>(path, undefined, signal), 30000, [path])

  // Keyed, so another account opens on its own state: no edit allowed on a
  // system account carries over, and its settings are read when first opened.
  return (
    <AccountMain key={name} name={name} path={path} account={account} tab={tab} setTab={setTab} />
  )
}

function AccountFrame({
  refresh,
  title,
  identity,
  children,
}: {
  refresh: () => void
  title: string
  identity?: React.ReactNode
  children: React.ReactNode
}) {
  return (
    <DetailPage
      name="Account"
      stateKey="system-users.account.page"
      refresh={refresh}
      back={BACK}
      title={title}
      identity={identity}
    >
      {children}
    </DetailPage>
  )
}

function AccountMain({
  name,
  path,
  account,
  tab,
  setTab,
}: {
  name: string
  path: string
  account: ReturnType<typeof usePoll<SystemUserDetail>>
  tab: Tab
  setTab: (tab: string) => void
}) {
  const router = useRouter()
  const { confirm, dialog } = useConfirm()
  const [editing, setEditing] = useState(false)
  const [removing, setRemoving] = useState(false)
  const partner = usePartner(name)
  // The settings are read when their view is first opened and then stay: an
  // edit made there is still held, and its bar still up, while another view
  // is looked at.
  const [settingsOpened, setSettingsOpened] = useState(tab === "settings")
  if (tab === "settings" && !settingsOpened) setSettingsOpened(true)
  const { data: user, error, refresh, fresh, asked } = account
  const answered = !account.loading
  const { data: disk } = usePoll(
    (signal) => get<{ bytes: number }>(`${path}/disk`, undefined, signal),
    0,
    [path],
    { enabled: Boolean(user) },
  )
  if (!user) {
    if (error) {
      const missing = error instanceof ApiError && [400, 404].includes(error.status)
      return (
        <AccountFrame refresh={refresh} title="Account">
          {missing ? (
            <EmptyState
              mark={<AccountMark user={{ username: name, system: false, uid: -1 }} size="lg" />}
              title={`No account named ${name || "that"} on this host`}
              description="It may have been deleted or renamed. Pick another from the list."
              action={
                <Button size="sm" variant="outline" asChild>
                  <Link href="/system-users">Back to the accounts</Link>
                </Button>
              }
            />
          ) : (
            <ReadFailed error={error} onRetry={refresh} />
          )}
        </AccountFrame>
      )
    }
    return (
      <AccountFrame
        refresh={refresh}
        title={name}
        identity={
          // The line's final shape while the account is read, its command's
          // and menu's places held, so nothing under it moves when it lands.
          <IdentityHeader
            loading
            logo={<AccountMark user={{ username: name, system: false, uid: -1 }} size="md" />}
            title={<span className="font-id">{name}</span>}
            facts={<TextShimmer>{`Reading ${name}…`}</TextShimmer>}
            state
            command
            menu={<Skeleton className="size-(--control-compact) rounded-full max-sm:size-8" />}
          />
        }
      >
        <PageViewsWaiting>
          <LoadingRows />
        </PageViewsWaiting>
      </AccountFrame>
    )
  }

  const isDaemon = Boolean(user.system && user.uid !== 0)
  const readOnly = (isDaemon && !editing) || Boolean(partner)
  const query = editing ? ({ allowSystem: true } as const) : undefined

  const setDisabled = (disabled: boolean) => {
    if (!disabled) {
      void (async () => {
        try {
          await patch(path, { disabled: false }, { query })
          notify.success(`${name} can sign in again`)
          refresh()
        } catch (err) {
          notify.error("Could not enable the account", err)
        }
      })()
      return
    }
    confirm({
      title: `Disable ${name}`,
      confirmLabel: "Disable",
      description: (
        <p>
          Closes every way in, SSH keys included, and ends what it is running now. Nothing is
          deleted, and enabling it brings everything back.
        </p>
      ),
      action: async () => {
        await patch(path, { disabled: true, endSessions: true }, { query })
        refresh()
      },
    })
  }

  const endSessions = () =>
    confirm({
      title: `End everything ${name} is running`,
      confirmLabel: "End sessions",
      description: <p>Signs it out everywhere and stops every process it owns.</p>,
      action: async (typed) => {
        await del(`${path}/sessions`, { confirm: typed, query })
        refresh()
      },
    })

  const go = (href: string) => {
    if (!holdNavigation(href)) router.push(href)
  }
  const terminal = () => go(`/terminal?as=${encodeURIComponent(name)}`)
  const files = () => go(`/files?path=${encodeURIComponent(user.home)}`)
  // One command stands on the line: a terminal as the account where it has a
  // shell, its files where it has none. Everything else is a word in the menu.
  const verbs: Verb[] = [
    ...(user.canLogin ? [{ key: "files", label: "Files", icon: FolderOpen, run: files }] : []),
    ...(readOnly || user.protected
      ? []
      : [
          {
            key: "disable",
            label: user.disabled ? "Enable" : "Disable",
            icon: user.disabled ? LockOpen : LockClosed,
            run: () => setDisabled(!user.disabled),
          },
          { key: "end", label: "End sessions", icon: Logout, run: endSessions },
          {
            key: "delete",
            label: "Delete",
            icon: Trash,
            danger: true,
            run: () => setRemoving(true),
          },
        ]),
  ]

  const state = signInSummary(user)
  const views: TabView<Tab>[] = [
    { key: "overview", label: "Overview" },
    { key: "settings", label: "Settings" },
    { key: "history", label: "History" },
  ]

  return (
    <AccountContext.Provider
      value={{ user, path, query, readOnly, refresh, fresh, asked, answered }}
    >
      <AccountFrame
        refresh={refresh}
        title={name}
        identity={
          <>
            <IdentityHeader
              className="animate-rise"
              logo={<AccountMark user={user} size="md" />}
              title={
                <span className="flex min-w-0 flex-wrap items-baseline gap-x-2">
                  <span className="font-id">{user.username}</span>
                  {user.comment && user.comment !== user.username && (
                    <span className="text-body font-normal text-muted-foreground">
                      {user.comment}
                    </span>
                  )}
                </span>
              }
              state={<Status tone={state.tone} label={state.label} />}
              facts={
                <>
                  <Fact className="numeric">uid {user.uid}</Fact>
                  <Fact product={shellProduct(user.shell)} mono>
                    {user.shell}
                  </Fact>
                  <Fact mono>
                    {user.home}
                    {disk && disk.bytes > 0 && (
                      <span className="numeric ml-2 font-sans">{bytes(disk.bytes)}</span>
                    )}
                  </Fact>
                  {user.lastLogin ? (
                    <Fact>
                      <span className="inline-flex min-w-0 items-center gap-1.5">
                        <span className="numeric shrink-0">{relativeTime(user.lastLogin)}</span>
                        {user.lastLoginFrom && (
                          <Address ip={user.lastLoginFrom} className="min-w-0" />
                        )}
                      </span>
                    </Fact>
                  ) : (
                    <Fact>never signed in</Fact>
                  )}
                </>
              }
              command={
                user.canLogin ? (
                  <Button size="sm" onClick={terminal}>
                    <Terminal className="size-4" />
                    Terminal
                  </Button>
                ) : (
                  <Button size="sm" onClick={files}>
                    <FolderOpen className="size-4" />
                    Files
                  </Button>
                )
              }
              menu={
                verbs.length > 0 ? <VerbMenu verbs={verbs} label={`More for ${name}`} /> : false
              }
            />
            {partner && (
              <Notice title="Just Dashboard's own, for a backup partner">
                It keeps the backups of {partner} and can only use SFTP inside its folder. It
                changes only with that pairing, in Just Hub or under{" "}
                <TextLink href="/backups">Backups</TextLink>.
              </Notice>
            )}
            {isDaemon && !editing && !partner && (
              <Notice title="This account belongs to the system">
                <span className="flex flex-wrap items-center justify-between gap-2">
                  A package made it and expects it as it left it, so it is read-only here.
                  <Button size="xs" variant="outline" onClick={() => setEditing(true)}>
                    Allow changes
                  </Button>
                </span>
              </Notice>
            )}
          </>
        }
      >
        <Tabs pageViews value={tab} onValueChange={setTab}>
          <ViewTabList label={`Views of ${name}`} views={views} value={tab} />

          <TabsContent value="overview">
            <div className="flex min-w-0 flex-col gap-8 pb-6">
              <div className="grid min-w-0 gap-x-10 gap-y-8 2xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
                <SignInPanel />
                <RootPanel />
              </div>
              <ActivityPanel />
            </div>
          </TabsContent>

          <TabsContent value="settings" forceMount hidden={tab !== "settings"}>
            {settingsOpened &&
              (answered ? (
                <AccountSettings onReveal={() => setTab("settings")} />
              ) : (
                <LoadingRows />
              ))}
          </TabsContent>

          <TabsContent value="history">{tab === "history" && <HistoryPanel />}</TabsContent>
        </Tabs>
        {removing && <RemoveAccountDialog onClose={() => setRemoving(false)} />}
        {dialog}
      </AccountFrame>
    </AccountContext.Provider>
  )
}

/**
 * The sender this account keeps backups for, when it is a backup partner's:
 * asked of the Backups page's list only for a `jdpeer-` name, so every other
 * account costs no request.
 */
function usePartner(name: string) {
  const candidate = name.startsWith("jdpeer-")
  const kept = usePoll(
    (signal) => get<{ kept: BackupKeptPeer[] }>("/backups/peers", undefined, signal),
    60_000,
    [name],
    { enabled: candidate },
  )
  return candidate ? partnerOf(name, kept.data?.kept) : undefined
}
