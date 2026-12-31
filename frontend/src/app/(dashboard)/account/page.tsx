"use client"

import Link from "@/components/link"
import { calendarDate, plural, relativeTime } from "@/lib/format"
import { parseAgent } from "@/lib/clients"
import { useAuth } from "@/hooks/use-auth"
import { IdentityHeader } from "@/components/identity-header"
import { Fact } from "@/components/fact-line"
import { Page, PageContext, PageState } from "@/components/page"
import { Status } from "@/components/status-dot"
import { SaveBarProvider } from "@/components/settings/save-bar"
import { SettingSection } from "@/components/settings/setting-card"
import { SettingsColumn } from "@/components/settings/settings-column"
import { RoleTag } from "@/components/account/role"
import { SignedIn } from "@/components/account/signed-in"
import { ProfileSection } from "@/components/account/profile-panel"
import { RoleLadder } from "@/components/account/role-ladder"
import { AvatarRun, UserAvatar, displayNameOf } from "@/components/user-avatar"
import { NetworkFact } from "@/components/client-mark"
import { useSessions } from "@/components/account/sessions"
import { useApiKeys } from "@/components/account/api-keys"
import { useDashboardUsers } from "@/components/account/dashboard-users"

/**
 * The header identifies the saved account. In the settings column, the
 * profile and its live preview come first, before the lists read from the
 * server. A slow key or session reading must never move a field being edited.
 */
export default function ProfilePage() {
  return (
    <SaveBarProvider guard="page">
      <Profile />
    </SaveBarProvider>
  )
}

function Profile() {
  const { status, can } = useAuth()
  const user = status?.user
  const admin = can("system.admin")
  const sessions = useSessions()
  const keys = useApiKeys()
  const users = useDashboardUsers(admin)

  // While the account is read the page is already its own shape: the identity
  // line with bones in its boxes, not a framed table that the line replaces.
  if (!user) return <PageState title="Profile" skeleton={<IdentityHeader loading state />} />

  const name = displayNameOf(user)
  const twoFactor = user.totpEnabled
  const current = sessions.data?.find((s) => s.current)
  const agent = current && parseAgent(current.userAgent)
  const people = users.data ?? []

  return (
    <Page rise>
      <PageContext title={name} />

      <IdentityHeader
        logo={<UserAvatar key={user.avatarVersion} user={user} size="lg" />}
        title={
          <span className="inline-flex max-w-full min-w-0 flex-wrap items-center gap-x-2.5 align-middle">
            <span className="truncate font-id">@{user.username}</span>
            <RoleTag
              role={user.role}
              className="@max-3xs/identity:tracking-normal @max-3xs/identity:normal-case"
            />
          </span>
        }
        facts={
          <>
            {/* What guards the account while it has no second factor: whether
                this install will make it enrol, or a password alone opens it. */}
            {!twoFactor && (
              <Fact>{status?.require2fa ? "enrolment required" : "password only"}</Fact>
            )}
            <Fact>member since {calendarDate(user.createdAt)}</Fact>
            <Fact>signed in {user.lastLoginAt ? relativeTime(user.lastLoginAt) : "just now"}</Fact>
            {current && agent && (
              <>
                <Fact product={agent.product} className="truncate">
                  {agent.client}
                  {agent.os && ` on ${agent.os}`}
                </Fact>
                <Fact>
                  <NetworkFact ip={current.ip} />
                </Fact>
              </>
            )}
            {admin && people.length > 0 && (
              <Fact>
                <Link
                  href="/account/users"
                  className="inline-flex items-center gap-1.5 rounded-sm focus-ring hover:text-foreground"
                >
                  <AvatarRun users={people} />
                  {plural(people.length, "account")}
                </Link>
              </Fact>
            )}
          </>
        }
        state={
          <Status
            verdict={twoFactor ? "ok" : status?.require2fa ? "warning" : "notice"}
            label={twoFactor ? "two-factor on" : "two-factor off"}
          />
        }
      />

      <SettingsColumn>
        <ProfileSection user={user} />
        <SignedIn
          sessions={sessions.data && (keys.data || keys.error) ? sessions.data : undefined}
          // An administrator is handed everyone's keys; only this account's act as it.
          keys={keys.data?.filter((k) => k.userId === user.id)}
        />
        {/* The role comparison explains a missing page in the sidebar. */}
        <SettingSection title="What this account can do">
          <RoleLadder role={user.role} can={can} />
        </SettingSection>
      </SettingsColumn>
    </Page>
  )
}
