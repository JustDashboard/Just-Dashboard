"use client"

import Link from "next/link"
import { Archive, ArrowUpRight, Copy, Download, Eye, FolderOpen, Trash } from "@/components/icons"
import { Fact } from "@/components/fact-line"
import { ForgeFace } from "@/components/git/marks"
import { IdentityHeader } from "@/components/identity-header"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { VerbMenu, type VerbSpec } from "@/components/verbs"
import { useRepoActs } from "@/components/github/repo/acts"
import { useNow } from "@/hooks/use-now"
import { roleWord } from "@/components/github/repo/model"
import { useActReason, useRepo } from "@/components/github/repo/shared"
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
 * it in Local Git once it is there; until Local Git has said which, its
 * place is held rather than offering Clone for a repository that may well be
 * here already. Every other verb is behind `⋯`, Delete
 * last in the destructive ink. A verb the repository's abilities hold back
 * stays in the menu, off, with the reason on hover and focus, so the reader
 * learns what is missing rather than wondering where the verb went.
 */
export function RepoIdentity({
  checkouts,
  checkoutsLoading = false,
  onClone,
}: {
  /** This repository's checkouts on this server, matched by remote. */
  checkouts: GitRepo[]
  /** Local Git's list is still being read, so neither Open nor Clone is known yet. */
  checkoutsLoading?: boolean
  onClone: () => void
}) {
  const { repo, controlReason } = useRepo()
  const acts = useRepoActs()
  const pushed = repo.pushedAt ?? repo.updatedAt
  const now = useNow(60_000)
  const local = checkouts[0]
  return (
    <IdentityHeader
      label={`About ${repo.fullName}`}
      slot="github-repo-identity"
      // The views strip under it draws the rule, so the line draws none of its own.
      className="animate-rise border-b-0 pb-0"
      logo={
        <ForgeFace
          login={repo.owner.login}
          provider="github"
          className="size-10 rounded-lg max-sm:size-8"
        />
      }
      title={
        <span className="inline-flex min-w-0 items-baseline gap-1">
          <span className="truncate font-normal text-muted-foreground max-sm:hidden">
            {repo.owner.login}/
          </span>
          <span className="truncate">{repo.name}</span>
        </span>
      }
      facts={
        <>
          {repo.archived && <Fact className="text-warning">archived</Fact>}
          <Fact className={cn(repo.visibility !== "public" && "text-foreground")}>
            {repo.visibility}
          </Fact>
          {repo.parent && (
            <Fact className="max-sm:hidden" title={`Forked from ${repo.parent.fullName}`}>
              fork of <span className="font-mono">{repo.parent.fullName}</span>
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
          <Skeleton
            data-waiting="command"
            className="h-(--control-compact) w-[4.5rem] rounded-md max-sm:size-8"
          />
        ) : local ? (
          <Button asChild size="sm" aria-label="Open in Local Git">
            <Link href={localGitHref(local.path)}>
              <FolderOpen className="size-3.5" />
              Open
            </Link>
          </Button>
        ) : controlReason ? undefined : (
          <Button size="sm" aria-label="Clone to server" onClick={onClone}>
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
  const administer = useActReason("administer")
  const remove = useActReason("delete", { destructive: true })
  const visibility = useActReason("administer", { destructive: true })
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
