"use client"

import { PageViewsWaiting } from "@/components/page-views"
import Link from "@/components/link"
import { useParams, useRouter } from "next/navigation"
import { useState } from "react"
import { Trash, Users } from "@/components/icons"
import { useConfirm } from "@/components/confirm-dialog"
import { SaveBarProvider, useSaveBarEntry } from "@/components/settings/save-bar"
import { SettingSection } from "@/components/settings/setting-card"
import { Field, FieldRow, FormSections, OptionList, OptionRow } from "@/components/form"
import { DetailPage, useDetailTab } from "@/components/detail-page"
import { Fact } from "@/components/fact-line"
import { IdentityHeader } from "@/components/identity-header"
import { SearchInput } from "@/components/search-input"
import { RowList } from "@/components/row-list"
import { Section } from "@/components/section"
import { Detail, DetailList } from "@/components/detail-list"
import { ChoiceList } from "@/components/choice-row"
import { EmptyNote, EmptyState, ErrorState, Notice } from "@/components/state"
import { LoadingRows } from "@/components/loading"
import { Status } from "@/components/status-dot"
import { accountHref } from "@/components/system-users/access"
import { AccountCard } from "@/components/system-users/account-card"
import { GroupMark, useGroups } from "@/components/system-users/group-parts"
import {
  groupHref,
  groupPeople,
  groupReach,
  validGid,
  type GroupReach,
} from "@/components/system-users/groups"
import { AccountMark } from "@/components/system-users/marks"
import { ReadFailed } from "@/components/system-users/read-state"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { ViewTabList, type TabView } from "@/components/tabs"
import { Tabs, TabsContent } from "@/components/ui/tabs"
import { TextShimmer } from "@/components/ui/text-shimmer"
import { Skeleton } from "@/components/ui/skeleton"
import { VerbMenu, type Verb } from "@/components/verbs"
import { usePoll, type PollState } from "@/hooks/use-poll"
import { del, get, patch } from "@/lib/api"
import { currentRow, reapply, type CurrentRow } from "@/lib/current-row"
import { plural } from "@/lib/format"
import { notify } from "@/lib/toast"
import type { SystemGroup, SystemUser } from "@/lib/types"
import { decodeSegment } from "@/lib/route-params"

const TABS = ["overview", "members", "settings"] as const
type Tab = (typeof TABS)[number]

/** A list of accounts longer than this gets a box to find one in. */
const SEARCH_FROM = 9

const BACK = { href: "/system-users/groups", label: "Groups" }

/**
 * One group, as a place of its own.
 *
 * It was a sheet over the Groups list until 0.8.7: its members as a column of
 * switches and its name and number under them, in a drawer's width. What a
 * group is opened to find out (what being in it hands over, and through which
 * rule) was one grey line there. So a group is a destination with a way back,
 * on the shape a service's page has (`procs/service-page.tsx`): its identity
 * line and its views as a list with the current view in the address.
 *
 * Membership, name and number are still one write, saved by the one bar at the
 * foot of the page whichever view the edit was made in.
 */
export function GroupPage() {
  const params = useParams<{ name: string }>()
  const name = decodeSegment(params.name)
  const [tab, setTab] = useDetailTab(TABS, { remember: "system-users.group.tab" })
  const groups = useGroups()
  const group = groups.data?.find((g) => g.name === name)

  // Keyed, so another group opens with no edit of this one's held.
  return (
    <SaveBarProvider key={name} guard="page">
      <GroupMain
        name={name}
        group={group}
        current={currentRow(
          groups,
          (all) => all,
          (one) => one.name,
        )}
        loading={groups.loading}
        error={groups.error}
        refresh={groups.refresh}
        tab={tab}
        setTab={setTab}
      />
    </SaveBarProvider>
  )
}

function GroupFrame({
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
      name="Group"
      stateKey="system-users.group.page"
      refresh={refresh}
      back={BACK}
      title={title}
      identity={identity}
    >
      {children}
    </DetailPage>
  )
}

function GroupMain({
  name,
  group,
  current,
  loading,
  error,
  refresh,
  tab,
  setTab,
}: {
  name: string
  group?: SystemGroup
  current: CurrentRow<SystemGroup>
  loading: boolean
  error?: Error
  refresh: () => void
  tab: Tab
  setTab: (tab: string) => void
}) {
  if (!group) {
    if (loading) {
      return (
        <GroupFrame
          refresh={refresh}
          title={name}
          identity={
            // The line's final shape while the group is read, its menu's
            // place held, so nothing under it moves when it lands (D11).
            <IdentityHeader
              loading
              fallback={Users}
              title={<span className="font-id">{name}</span>}
              facts={<TextShimmer>{`Reading ${name}…`}</TextShimmer>}
              state
              menu={<Skeleton className="size-(--control-compact) rounded-full max-sm:size-8" />}
            />
          }
        >
          <PageViewsWaiting>
            <LoadingRows />
          </PageViewsWaiting>
        </GroupFrame>
      )
    }
    return (
      <GroupFrame refresh={refresh} title="Group">
        {error ? (
          <ReadFailed error={error} onRetry={refresh} />
        ) : (
          <EmptyState
            icon={Users}
            title={`No group named ${name || "that"} on this host`}
            description="It may have been deleted or renamed. Pick another from the list."
            action={
              <Button size="sm" variant="outline" asChild>
                <Link href="/system-users/groups">Back to the groups</Link>
              </Button>
            }
          />
        )}
      </GroupFrame>
    )
  }
  return <GroupViews group={group} current={current} refresh={refresh} tab={tab} setTab={setTab} />
}

function GroupViews({
  group,
  current,
  refresh,
  tab,
  setTab,
}: {
  group: SystemGroup
  /** The group as the host has it now: its members are written as one list. */
  current: CurrentRow<SystemGroup>
  refresh: () => void
  tab: Tab
  setTab: (tab: string) => void
}) {
  const router = useRouter()
  const { confirm, dialog } = useConfirm()
  // What the form holds apart from the host: nothing, until something is
  // changed. The host's own answer shows through an untouched field, so a
  // refresh that brings somebody else's change is not read as an edit here.
  const [chosen, setChosen] = useState<{ before: string[]; members: string[] } | null>(null)
  const [nameDraft, setNameDraft] = useState<string | null>(null)
  const [gidDraft, setGidDraft] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  // Who is in a package's group is the operator's to say. What it is called and
  // numbered is not, until they say they mean it: the package finds it by both.
  const [allowed, setAllowed] = useState(false)
  const query = allowed ? { allowSystem: true } : undefined
  const editable = !group.protected && (!group.system || allowed)
  const accounts = usePoll(
    (signal) => get<SystemUser[]>("/system-users/", undefined, signal),
    0,
    [],
  )
  const users = accounts.data

  // Whoever somebody else put in or took out meanwhile is shown so, and is no edit made here.
  const members = chosen ? reapply(chosen.before, chosen.members, group.members) : group.members
  const name = nameDraft ?? group.name
  const gid = gidDraft ?? String(group.gid)
  const path = `/system-accounts/groups/${encodeURIComponent(group.name)}`
  const toggled = [
    ...members.filter((m) => !group.members.includes(m)),
    ...group.members.filter((m) => !members.includes(m)),
  ].length
  const renamed = name !== group.name
  const renumbered = gid !== String(group.gid)
  const dirty = toggled > 0 || renamed || renumbered
  const invalid = (renamed && name.trim() === "") || (renumbered && !validGid(gid))
  const [form, setForm] = useState<HTMLFormElement | null>(null)
  const reach = groupReach(group)
  const people = groupPeople(group)

  const discard = () => {
    setChosen(null)
    setNameDraft(null)
    setGidDraft(null)
  }

  const save = async () => {
    setBusy(true)
    try {
      // What was changed here, on the members it has now: untouched, they are left as they are.
      const { members: now } = await current(group)
      const wanted = chosen ? reapply(chosen.before, chosen.members, now) : now
      await patch(
        path,
        {
          members: wanted,
          ...(renumbered ? { gid: Number(gid) } : {}),
          ...(renamed ? { newName: name } : {}),
        },
        { query },
      )
      notify.success("Group saved")
      refresh()
      // A renamed group lives at another address; the form there starts clean.
      if (renamed) router.replace(groupHref(name, tab))
      else {
        // What was changed while it was saved stays, as a change to what the switches said then.
        setChosen((later) => {
          if (later === chosen) return null
          if (!later || !chosen) return later
          return { ...later, before: reapply(chosen.before, chosen.members, later.before) }
        })
        setNameDraft((later) => (later === nameDraft ? null : later))
        setGidDraft((later) => (later === gidDraft ? null : later))
      }
      return true
    } catch (err) {
      notify.error("The group was not changed", err)
      return false
    } finally {
      setBusy(false)
    }
  }

  const saveAll = useSaveBarEntry(
    true,
    {
      name:
        [toggled > 0 && "Members", (renamed || renumbered) && "Name and number"]
          .filter(Boolean)
          .join(", ") || "Group",
      dirty,
      changes: toggled + Number(renamed) + Number(renumbered),
      saving: busy,
      invalid,
      applies: "immediately",
      form,
    },
    { save, discard },
  )

  const remove = () =>
    confirm({
      title: `Delete the group ${group.name}`,
      confirmLabel: "Delete",
      description: <p>Files it owns keep its number, with no name behind it.</p>,
      action: async (typed) => {
        await del(path, { confirm: typed, query })
        refresh()
        router.push("/system-users/groups")
      },
    })

  const verbs: Verb[] = editable
    ? [{ key: "delete", label: "Delete group", icon: Trash, danger: true, run: remove }]
    : []

  const views: TabView<Tab>[] = [
    { key: "overview", label: "Overview" },
    { key: "members", label: "Members", count: people.length },
    { key: "settings", label: "Settings" },
  ]

  return (
    <GroupFrame
      refresh={refresh}
      title={group.name}
      identity={
        <IdentityHeader
          className="animate-rise @max-3xs/identity:[&_[data-slot=identity-facts]]:h-auto"
          logo={<GroupMark group={group} size="md" />}
          title={<span className="truncate font-id">{group.name}</span>}
          state={
            reach.label ? (
              <Status
                tone={REACH_DOT[reach.tone]}
                label={reach.label}
                className="@max-3xs/identity:text-balance @max-3xs/identity:whitespace-normal"
              />
            ) : (
              <Status tone="unknown" label="Hands nothing over" />
            )
          }
          facts={
            <>
              <Fact className="numeric" mono>
                gid {group.gid}
              </Fact>
              <Fact className="numeric">
                {people.length === 0 ? "nobody in it" : plural(people.length, "account")}
              </Fact>
              {(group.system || group.protected) && (
                <Fact>{group.protected ? "the system depends on it" : "made by a package"}</Fact>
              )}
            </>
          }
          menu={
            verbs.length > 0 ? <VerbMenu verbs={verbs} label={`More for ${group.name}`} /> : false
          }
        />
      }
    >
      <Tabs pageViews value={tab} onValueChange={setTab}>
        <ViewTabList label={`Views of ${group.name}`} views={views} value={tab} />

        <TabsContent value="overview">
          <GroupOverview
            group={group}
            reach={reach}
            people={people}
            users={users}
            onMembers={() => setTab("members")}
          />
        </TabsContent>

        <TabsContent value="members">
          {tab === "members" && (
            <div className="settings-column animate-rise pb-(--form-foot)">
              <MembersForm
                group={group}
                accounts={accounts}
                members={members}
                onChange={(next) => setChosen({ before: group.members, members: next })}
                changed={toggled}
              />
            </div>
          )}
        </TabsContent>

        <TabsContent value="settings">
          {tab === "settings" && (
            <form
              ref={setForm}
              aria-label="Name and number"
              onSubmit={(event) => {
                event.preventDefault()
                void saveAll?.()
              }}
              className="settings-column animate-rise pb-(--form-foot)"
            >
              {/* What Enter in a field presses: Save stands in the page's bar. */}
              <button type="submit" hidden />
              <FormSections>
                <SettingSection
                  title="Name and number"
                  state={
                    <span className="font-id">
                      {group.name} · gid {group.gid}
                    </span>
                  }
                  status={
                    renamed || renumbered ? (
                      <Status tone="warning" label="Unsaved changes" className="animate-rise" />
                    ) : undefined
                  }
                >
                  {group.protected ? (
                    <Notice title="The system depends on this group">
                      Its name and number stay as they are. Who is in it is yours to say.
                    </Notice>
                  ) : (
                    group.system &&
                    !allowed && (
                      <Notice title="A package made this group">
                        <span className="flex flex-wrap items-center justify-between gap-2">
                          It finds the group by name and number, so both are held here.
                          <Button
                            type="button"
                            size="xs"
                            variant="outline"
                            onClick={() => setAllowed(true)}
                          >
                            Allow changes
                          </Button>
                        </span>
                      </Notice>
                    )
                  )}
                  <FieldRow>
                    <Field
                      label="Name"
                      htmlFor="group-name"
                      error={renamed && name.trim() === "" ? "A group needs a name." : undefined}
                    >
                      <Input
                        id="group-name"
                        className="font-id"
                        autoComplete="off"
                        value={name}
                        disabled={!editable}
                        onChange={(e) => setNameDraft(e.target.value)}
                      />
                    </Field>
                    <Field
                      label="Number"
                      htmlFor="group-gid"
                      info="Files the group owns keep the old number."
                      error={
                        renumbered && !validGid(gid) ? "A whole number, 0 or more." : undefined
                      }
                    >
                      <Input
                        id="group-gid"
                        type="number"
                        min={0}
                        className="numeric"
                        value={gid}
                        disabled={!editable}
                        onChange={(e) => setGidDraft(e.target.value)}
                      />
                    </Field>
                  </FieldRow>
                </SettingSection>
                {!group.protected && (
                  <SettingSection
                    title="Delete group"
                    tone="danger"
                    state="Files it owns keep its number, with no name behind it."
                    actions={
                      <Button
                        type="button"
                        size="sm"
                        variant="danger"
                        disabled={!editable}
                        onClick={remove}
                      >
                        <Trash className="size-4" />
                        Delete group
                      </Button>
                    }
                  />
                )}
              </FormSections>
            </form>
          )}
        </TabsContent>
      </Tabs>
      {dialog}
    </GroupFrame>
  )
}

const REACH_DOT = {
  danger: "danger",
  warning: "warning",
  default: "notice",
  muted: "unknown",
} as const

const REACH_INK: Record<GroupReach["tone"], string | undefined> = {
  danger: "text-destructive",
  warning: "text-warning",
  default: undefined,
  muted: undefined,
}

/** Members listed on the Overview before the rest are one press to the Members tab. */
const MEMBERS_SHOWN = 5

/**
 * What the group is for, in words: what being in it reaches, and by which
 * way — sudo, or a group that is root without it — and who is in it. Under
 * it, the rules that say so, each with the file it is in.
 */
function GroupOverview({
  group,
  reach,
  people,
  users,
  onMembers,
}: {
  group: SystemGroup
  reach: GroupReach
  people: string[]
  users?: SystemUser[]
  onMembers: () => void
}) {
  const known = new Map((users ?? []).map((user) => [user.username, user]))
  // An account the people's list does not hold is one a package made.
  const face = (username: string) =>
    known.get(username) ?? { username, system: Boolean(users), uid: -1 }
  const rule = group.sudoRules[0]
  const way = rule ? "through sudo" : group.rootEquivalent ? "without sudo" : undefined
  const hidden = people.length - MEMBERS_SHOWN

  return (
    <div className="flex min-w-0 animate-rise flex-col gap-8 pb-6">
      <Section label="What it gives" title="What it gives" grouped>
        <DetailList ruled size="body" labelWidth="fixed" stackOnNarrow className="px-5 py-2">
          <Detail label="Reaches">
            {reach.label ? (
              <>
                <span className={REACH_INK[reach.tone]}>{reach.label}</span>
                {way && <span className="text-muted-foreground"> · {way}</span>}
                {reach.detail && (
                  <span className="block text-hint break-words text-muted-foreground">
                    {reach.detail}
                  </span>
                )}
              </>
            ) : (
              <span className="text-muted-foreground">Nothing beyond the files it owns.</span>
            )}
          </Detail>
        </DetailList>
      </Section>

      <Section
        label="Members"
        title="Members"
        count={people.length}
        actions={
          hidden > 0 && (
            <Button size="xs" variant="outline" onClick={onMembers}>
              {plural(hidden, "more account")}
            </Button>
          )
        }
      >
        {people.length === 0 ? (
          <EmptyNote>Nobody is in this group.</EmptyNote>
        ) : (
          <ChoiceList aria-label="Members">
            {people.slice(0, MEMBERS_SHOWN).map((username) => (
              <AccountCard
                key={username}
                user={face(username)}
                trailing={
                  group.primary.includes(username) && (
                    <span className="text-hint text-muted-foreground">its main group</span>
                  )
                }
              />
            ))}
          </ChoiceList>
        )}
      </Section>

      {group.sudoRules.length > 0 && (
        <Section label="Rules" title="Rules" count={plural(group.sudoRules.length, "rule")} grouped>
          <RowList>
            {group.sudoRules.map((sudoRule) => (
              <li
                key={sudoRule.id}
                data-slot="group-rule"
                className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-6 gap-y-1 px-5 py-2.5"
              >
                <span className="min-w-0 font-mono text-body break-words">{sudoRule.text}</span>
                <span className="min-w-0 truncate font-id text-hint text-muted-foreground">
                  {sudoRule.file}:{sudoRule.line}
                </span>
              </li>
            ))}
          </RowList>
        </Section>
      )}
    </div>
  )
}

/**
 * Who is in the group, as a switch each. An account the group is the main one
 * of is in it by its own setting, so it is said and not offered. The switches
 * are staged: nothing is sent until the page's Save.
 */
function MembersForm({
  group,
  accounts,
  members,
  onChange,
  changed,
}: {
  group: SystemGroup
  accounts: Pick<PollState<SystemUser[]>, "data" | "error" | "refresh">
  members: string[]
  onChange: (members: string[]) => void
  changed: number
}) {
  const users = accounts.data
  const [search, setSearch] = useState("")
  const known = new Map((users ?? []).map((user) => [user.username, user]))
  // The people of this host, and whoever is in the group already that the
  // people's list does not hold (a package's account): otherwise a member
  // nobody can see could never be taken out.
  const names = [
    ...group.members.filter((member) => !known.has(member)),
    ...(users ?? []).map((user) => user.username),
  ].filter((username) => !group.primary.includes(username))
  const q = search.trim().toLowerCase()
  const shown = names.filter((username) => !q || username.toLowerCase().includes(q))
  const set = (username: string, on: boolean) =>
    onChange(on ? [...members, username] : members.filter((m) => m !== username))

  return (
    <FormSections>
      <SettingSection
        title="Members"
        state={
          <span className="numeric">
            {members.length === 0 ? "Nobody" : plural(members.length, "account")}
            {group.primary.length > 0 &&
              ` · the main group of ${group.primary.length === 1 ? group.primary[0] : plural(group.primary.length, "account")}`}
          </span>
        }
        status={
          changed > 0 ? (
            <Status tone="warning" label="Unsaved changes" className="animate-rise" />
          ) : undefined
        }
      >
        {names.length >= SEARCH_FROM && (
          <SearchInput
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Find an account"
            aria-label="Find an account"
            containerClassName="sm:w-64"
          />
        )}
        {!users &&
          (accounts.error ? (
            <ErrorState
              what="this host's accounts"
              error={accounts.error}
              onRetry={accounts.refresh}
            />
          ) : (
            <LoadingRows rows={4} />
          ))}
        {users && (
          <OptionList data-slot="group-members">
            {group.primary.map((username) => (
              <div
                key={`primary:${username}`}
                className="flex min-h-11 min-w-0 items-center justify-between gap-6 py-2 sm:pointer-fine:min-h-9"
              >
                <MemberName user={known.get(username) ?? { username, system: true, uid: -1 }} />
                <Link
                  href={`${accountHref(username)}?tab=settings`}
                  className="hit-area shrink-0 rounded-sm text-hint text-muted-foreground focus-ring hover:text-foreground"
                >
                  its main group
                </Link>
              </div>
            ))}
            {shown.map((username) => (
              <OptionRow
                key={username}
                title={
                  <MemberName user={known.get(username) ?? { username, system: true, uid: -1 }} />
                }
                checked={members.includes(username)}
                onCheckedChange={(on) => set(username, on)}
              />
            ))}
          </OptionList>
        )}
        {users && shown.length === 0 && group.primary.length === 0 && (
          <p className="text-body text-muted-foreground">
            {q ? "No account matches." : "This host has no accounts to add."}
          </p>
        )}
      </SettingSection>
    </FormSections>
  )
}

function MemberName({ user }: { user: Pick<SystemUser, "username" | "system" | "uid"> }) {
  return (
    <span className="flex min-w-0 items-center gap-2.5">
      <AccountMark user={user} />
      <span className="min-w-0 truncate font-id">{user.username}</span>
    </span>
  )
}
