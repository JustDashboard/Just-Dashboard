"use client"

import Link from "@/components/link"
import { Archive, ArrowUpRight, Copy, Download, Eye, FolderOpen, Trash } from "@/components/icons"
import { Fact } from "@/components/fact-line"
import { ForgeFace } from "@/components/git/marks"
import { IdentityHeader } from "@/components/identity-header"
import { TILE } from "@/components/tile"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { VerbMenu, type VerbSpec } from "@/components/verbs"
import { useRepoActs } from "@/components/github/repo/acts"
import { useNow } from "@/hooks/use-now"
import { roleWord } from "@/components/github/repo/model"
import { useRepo } from "@/components/github/repo/shared"
import { copyText } from "@/lib/clipboard"
import { ago, timestamp } from "@/lib/format"
import { localGitHref } from "@/lib/github"
import type { GitRepo } from "@/lib/types"
import { cn } from "@/lib/utils"

/**
 * The line the repository page opens on: the owner's face, the name, and
 * after it only the facts that are not the expected answer (as a
 * container's line says, 8 Dec 2026): archived first, because it changes
 * what can be done, then its visibility, the repository it was forked from,
 * the reader's role where it is less than admin, and when it was last
 * pushed to. Its language, stars and default branch are the Overview's
 * About.
 *
 * The command is getting the code onto this server (**Clone**), or opening
 * it in Local Git once it is there. It is grey over a view whose pane has a
 * command of its own (Merge, Run, Save), so one thing is blue at a time.
 * Until Local Git has said which of the two it is, its
 * place is held rather than offering Clone for a repository that may well be
 * here already. Every other verb is behind `⋯`, Delete
 * last in the destructive ink. A verb the repository's abilities hold back
 * stays in the menu, off, with the reason on hover and focus, so the reader
 * learns what is missing rather than wondering where the verb went.
 */
export function RepoIdentity({
  checkouts,
  checkoutsLoading = false,
  quiet = false,
  onClone,
}: {
  /** This repository's checkouts on this server, matched by remote. */
  checkouts: GitRepo[]
  /** The view under it has the page's command. */
  quiet?: boolean
  /** Local Git's list is still being read, so neither Open nor Clone is known yet. */
  checkoutsLoading?: boolean
  onClone: () => void
}) {
  const { repo, controlReason } = useRepo()
  const acts = useRepoActs()
  const pushed = repo.pushedAt ?? repo.updatedAt
  const now = useNow(60_000)
  const local = checkouts[0]
  const face = quiet ? "outline" : "default"
  return (
    <IdentityHeader
      label={`About ${repo.fullName}`}
      slot="github-repo-identity"
      // The views strip under it draws the rule, so the line draws none of its own. className="animate-rise"
      logo={<OwnerFace login={repo.owner.login} />}
      title={<RepoName owner={repo.owner.login} name={repo.name} />}
      facts={
        <>
          {ownerOnPhone(repo.owner.login)}
          {repo.archived && <Fact className="text-warning">archived</Fact>}
          <Fact className={cn(repo.visibility !== "public" && "text-foreground")}>
            {repo.visibility}
          </Fact>
          {repo.parent && (
            <Fact className="max-sm:hidden" title={`Forked from ${repo.parent.fullName}`}>
              fork of <span className="font-id">{repo.parent.fullName}</span>
            </Fact>
          )}
          {repo.role !== "admin" && <Fact>{roleWord(repo.role)}</Fact>}
          {pushed && (
            <Fact className="numeric max-sm:hidden" title={timestamp(pushed)}>
              pushed {ago(new Date(pushed).getTime(), now)}
            </Fact>
          )}
        </>
      }
      command={
        checkoutsLoading ? (
          <CommandWaiting />
        ) : local ? (
          <Button asChild size="sm" variant={face} aria-label="Open in Local Git">
            <Link href={localGitHref(local.path)}>
              <FolderOpen className="size-3.5" />
              Open
            </Link>
          </Button>
        ) : controlReason ? undefined : (
          <Button size="sm" variant={face} aria-label="Clone to server" onClick={onClone}>
            <Download className="size-3.5" />
            Clone
          </Button>
        )
      }
      menu={<RepoMenu acts={acts} cloneable={!controlReason} onClone={onClone} />}
    />
  )
}

function RepoMenu({
  acts,
  cloneable,
  onClone,
}: {
  acts: ReturnType<typeof useRepoActs>
  cloneable: boolean
  onClone: () => void
}) {
  const { repo, controlReason } = useRepo()
  const { archive: administer, visibility, remove } = acts.reasons
  const held = (reason: string | undefined) => ({ disabled: Boolean(reason), reason })
  const verbs: VerbSpec[] = [
    { key: "github", label: "Open on GitHub", icon: ArrowUpRight, href: repo.htmlUrl },
    {
      key: "clone",
      label: "Clone to server",
      icon: Download,
      run: onClone,
      ...held(cloneable ? undefined : controlReason),
    },
    {
      key: "copy",
      label: "Copy clone URL",
      icon: Copy,
      run: () => void copyText(repo.cloneUrl, "Clone URL copied"),
    },
    {
      key: "archive",
      label: repo.archived ? "Unarchive" : "Archive",
      icon: Archive,
      group: "Repository",
      run: acts.archive,
      ...held(administer),
    },
    {
      key: "visibility",
      label: acts.goingPublic ? "Make public" : "Make private",
      icon: Eye,
      group: "Repository",
      run: acts.visibility,
      ...held(visibility),
    },
    {
      key: "delete",
      label: "Delete",
      icon: Trash,
      group: "Repository",
      danger: true,
      run: acts.remove,
      ...held(remove),
    },
  ]
  return <VerbMenu verbs={verbs} label={`More actions for ${repo.fullName}`} />
}

function OwnerFace({ login }: { login: string }) {
  return <ForgeFace login={login} provider="github" className={cn(TILE.md, "max-sm:size-8")} />
}

function RepoName({ owner, name }: { owner: string; name: string }) {
  return (
    <span
      className="inline-flex max-w-full min-w-0 items-baseline gap-1"
      title={owner + "/" + name}
    >
      <span className="truncate font-normal text-muted-foreground max-sm:hidden">{owner}/</span>
      <span className="truncate">{name}</span>
    </span>
  )
}

// FactLine needs the Fact as a direct child so that it owns its separator.
// Reserve enough room for visibility and the archived state on the phone.
function ownerOnPhone(owner: string) {
  return (
    <Fact className="sm:hidden" title={owner}>
      <span className="inline-block max-w-[10rem] truncate align-top">{owner}</span>
    </Fact>
  )
}

function CommandWaiting() {
  return (
    <Skeleton
      data-waiting="command"
      className="h-(--control-compact) w-[4.5rem] rounded-full max-sm:size-8"
    />
  )
}

export function RepoIdentityWaiting({ fullName }: { fullName: string }) {
  const [owner, name] = fullName.split("/")
  return (
    <IdentityHeader
      loading
      slot="github-repo-identity-waiting"
      logo={<OwnerFace login={owner} />}
      title={<RepoName owner={owner} name={name} />}
      facts={
        <>
          {ownerOnPhone(owner)}
          <Fact>
            <Skeleton className="inline-block h-3 w-28 rounded-sm align-middle" />
          </Fact>
        </>
      }
      command={<CommandWaiting />}
      menu={<Skeleton className="size-(--control-compact) rounded-full max-sm:size-8" />}
    />
  )
}
