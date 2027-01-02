"use client"

import {
  Building,
  Link as LinkGlyph,
  Location,
  Plus,
  RefreshClockwise,
  Users,
} from "@/components/icons"
import { plural } from "@/lib/format"
import type { GitHubConnection, GitHubInstallation, GitHubProfile } from "@/lib/github-types"
import { PanelHeader } from "@/components/panel"
import { ForgeFace } from "@/components/git/marks"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { blogHref, blogWords } from "@/components/github/home/model"

/** The name, face and login already stand on the page's identity line. */
export function ProfileDetails({
  connection,
  profile,
  loading,
}: {
  connection: GitHubConnection
  profile?: GitHubProfile
  loading: boolean
}) {
  const blog = blogHref(profile?.blog)
  const facts: { key: string; icon: typeof Users; node: React.ReactNode }[] = []
  if (profile?.company)
    facts.push({ key: "company", icon: Building, node: <span>{profile.company}</span> })
  if (profile?.location)
    facts.push({ key: "location", icon: Location, node: <span>{profile.location}</span> })
  if (blog)
    facts.push({
      key: "blog",
      icon: LinkGlyph,
      node: (
        <a
          href={blog}
          target="_blank"
          rel="noopener noreferrer"
          className="hit-area inline-block rounded-sm text-foreground focus-ring hover:underline"
        >
          {blogWords(blog)}
        </a>
      ),
    })

  return (
    <aside
      aria-label={`@${connection.login} on GitHub`}
      data-slot="github-profile"
      className="min-w-0"
    >
      <PanelHeader title="Profile" plain />
      {profile ? (
        <div className="flex min-w-0 flex-col gap-2 text-body leading-5 text-muted-foreground">
          {profile.bio && (
            <p className="text-pretty wrap-anywhere text-foreground">{profile.bio}</p>
          )}
          <p className="numeric flex min-w-0 items-center gap-2">
            <Users aria-hidden className="size-4 shrink-0" />
            <span>
              <span className="font-medium text-foreground">{profile.followers}</span>{" "}
              {profile.followers === 1 ? "follower" : "followers"} ·{" "}
              <span className="font-medium text-foreground">{profile.following}</span> following
            </span>
          </p>
          {facts.map(({ key, icon: Glyph, node }) => (
            <p key={key} className="flex min-w-0 items-center gap-2">
              <Glyph aria-hidden className="size-4 shrink-0" />
              <span className="min-w-0 wrap-anywhere">{node}</span>
            </p>
          ))}
        </div>
      ) : loading ? (
        <div className="space-y-2" aria-hidden>
          <Skeleton className="h-5 w-40" />
          <Skeleton className="h-5 w-28" />
        </div>
      ) : (
        <p className="text-body text-muted-foreground">Profile details unavailable.</p>
      )}
    </aside>
  )
}

/**
 * What the App can reach for this account: each installation as the face of
 * the account it is on, its login, and all or selected repositories, with
 * where that is changed on GitHub. Installing on another account and reading
 * the access again close it.
 */
export function AccessList({
  connection,
  installUrl,
  refreshing,
  onRefresh,
}: {
  connection: GitHubConnection
  installUrl?: string
  refreshing: boolean
  onRefresh: () => void
}) {
  const count = connection.installations.length
  return (
    <section
      role="group"
      aria-label="What the App can reach"
      data-slot="github-access"
      className="min-w-0"
    >
      <PanelHeader title="App access" count={plural(count, "account")} plain />
      {count === 0 ? (
        <p className="text-body text-muted-foreground">Not installed on any account yet</p>
      ) : (
        <ul className="min-w-0 space-y-1">
          {connection.installations.map((installation) => (
            <AccessEntry key={installation.id} installation={installation} />
          ))}
        </ul>
      )}
      <div className="flex flex-wrap items-center gap-1 pt-3">
        {installUrl && (
          <Button size="xs" variant="ghost" asChild>
            <a href={installUrl} target="_blank" rel="noreferrer">
              <Plus className="size-3.5" />
              Install
            </a>
          </Button>
        )}
        <Button size="xs" variant="ghost" onClick={onRefresh} pending={refreshing}>
          <RefreshClockwise className="size-3.5" />
          Refresh access
        </Button>
      </div>
    </section>
  )
}

function AccessEntry({ installation }: { installation: GitHubInstallation }) {
  const all = installation.repositorySelection === "all"
  return (
    <li
      data-slot="github-installation"
      className="flex min-h-8 min-w-0 items-center gap-2.5 text-body pointer-coarse:min-h-11"
    >
      <ForgeFace login={installation.account.login} provider="github" size="md" />
      <span className="min-w-0 truncate font-mono">{installation.account.login}</span>
      <span className="shrink-0 text-hint text-muted-foreground">
        {installation.suspended ? (
          <span className="text-warning">Suspended</span>
        ) : all ? (
          "All"
        ) : (
          "Selected"
        )}
      </span>
      <a
        href={installation.settingsUrl}
        target="_blank"
        rel="noreferrer"
        aria-label={`Change what ${installation.account.login} grants`}
        className="hit-area ml-auto shrink-0 rounded-sm text-hint text-muted-foreground underline-offset-2 focus-ring hover:text-foreground hover:underline"
      >
        Change
      </a>
    </li>
  )
}
