"use client"

import { useRouter } from "next/navigation"
import { ForgeFace } from "@/components/git/marks"
import { FormFact } from "@/components/form"
import { repoActReasons } from "@/components/github/repo/model"
import { useRepo } from "@/components/github/repo/shared"
import { useHubSession } from "@/components/network/hub-session"
import { del, post } from "@/lib/api"
import type { GitHubRepositoryDetail } from "@/lib/github-types"

/**
 * The three acts that change what a repository is, offered from the
 * identity line's `⋯` and from the Settings view's danger zone, so both ask
 * the same question in the same words.
 *
 * Each says what it does in plain words and only what GitHub documents:
 * archiving is undone by unarchiving; a visibility change is undone by the
 * opposite change, except what it took with it (stars, watchers, forks);
 * deleting cannot be undone from here, so it asks for the repository's full
 * name, which the server checks again (`X-Confirm`).
 *
 * `reasons` holds each act back where the backend or GitHub would refuse it
 * (`repoActReasons`): an archived repository or a fork keeps its visibility,
 * and a session Just Hub opened may not delete.
 */
export function useRepoActs() {
  const router = useRouter()
  const { repo, path, refresh, confirm, connection, controlReason, destructiveReason } = useRepo()
  const hub = useHubSession()
  const reasons = repoActReasons(repo, { controlReason, destructiveReason, hub })
  const subject = {
    mark: <ForgeFace login={repo.owner.login} provider="github" />,
    name: <span className="font-id">{repo.fullName}</span>,
    facts: (
      <>
        <FormFact label="Visibility">{repo.visibility}</FormFact>
        {repo.archived && <FormFact label="State">archived</FormFact>}
      </>
    ),
  }

  const archive = () =>
    confirm({
      title: repo.archived ? `Unarchive ${repo.name}` : `Archive ${repo.name}`,
      confirmLabel: repo.archived ? "Unarchive" : "Archive",
      tone: repo.archived ? "command" : undefined,
      subject,
      description: repo.archived ? (
        <p>It takes pushes, issues, pull requests and settings changes again.</p>
      ) : (
        <p>
          It becomes read-only for everyone until it is unarchived: no pushes, issues, pull
          requests, comments or settings changes. Nothing in it is deleted.
        </p>
      ),
      action: async () => {
        await post<GitHubRepositoryDetail>(path("/archive"), { archived: !repo.archived })
        refresh()
      },
    })

  const goingPublic = repo.visibility !== "public"
  const visibility = () =>
    confirm({
      title: goingPublic ? `Make ${repo.name} public` : `Make ${repo.name} private`,
      confirmLabel: goingPublic ? "Make public" : "Make private",
      subject,
      description: goingPublic ? (
        <p>Everyone will see its code and its whole history, and anyone can fork it.</p>
      ) : (
        <p>
          Only people with access will see it. The stars and watches of everyone else are removed
          for good, and its public forks may be detached.
        </p>
      ),
      action: async () => {
        await post<GitHubRepositoryDetail>(path("/visibility"), {
          visibility: goingPublic ? "public" : "private",
        })
        refresh()
      },
    })

  const remove = () =>
    confirm({
      title: `Delete ${repo.fullName}`,
      confirmLabel: "Delete",
      subject,
      phrase: repo.fullName,
      description: (
        <p>
          It is deleted on GitHub with its code, issues, pull requests and wiki. This cannot be
          undone from here. Checkouts on this server stay.
        </p>
      ),
      action: async (typed) => {
        await del(path(), { confirm: typed })
      },
      onDone: () => router.push(`/github?account=${connection}`),
    })

  return { archive, visibility, remove, goingPublic, reasons }
}
