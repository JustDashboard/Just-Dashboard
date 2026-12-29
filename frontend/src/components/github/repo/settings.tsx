"use client"

import { useEffect, useState } from "react"
import { Field, FieldRow } from "@/components/form"
import { DangerRow, DangerRows } from "@/components/settings/danger-row"
import { SaveBarProvider } from "@/components/settings/save-bar"
import { SettingForm, SettingSection, settingStatus } from "@/components/settings/setting-card"
import { SettingsColumn, SwitchRow, SwitchRows } from "@/components/settings/settings-column"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Select, SelectItem } from "@/components/ui/select"
import { useRepoActs } from "@/components/github/repo/acts"
import {
  archivedReason,
  changeCount,
  checkoutsMovedWords,
  draftOf,
  nameProblem,
  parseTopics,
  settingsChanges,
  topicProblem,
  type SettingsDraft,
} from "@/components/github/repo/model"
import { useActReason, useRepo } from "@/components/github/repo/shared"
import { useAuth } from "@/hooks/use-auth"
import { usePoll } from "@/hooks/use-poll"
import { ApiError, get, patch, post } from "@/lib/api"
import { checkoutMoves } from "@/lib/github"
import { notify } from "@/lib/toast"
import type { GitRepo } from "@/lib/types"
import type {
  GitHubBranchPage,
  GitHubRepositoryDetail,
  GitHubRepositorySettings,
} from "@/lib/github-types"

type Toggle = { key: keyof GitHubRepositorySettings; title: string; info: string }

const FEATURES: Toggle[] = [
  {
    key: "hasIssues",
    title: "Issues",
    info: "Off, the Issues view is gone for everyone.",
  },
  { key: "hasWiki", title: "Wiki", info: "Pages anyone with access can read." },
  { key: "hasProjects", title: "Projects", info: "Boards for planning work in this repository." },
  { key: "hasDiscussions", title: "Discussions", info: "A forum for questions and ideas." },
]

const MERGING: Toggle[] = [
  {
    key: "allowMergeCommit",
    title: "Merge commits",
    info: "Keeps every commit and adds one that merges them.",
  },
  {
    key: "allowSquashMerge",
    title: "Squash merging",
    info: "Folds a pull request into one commit.",
  },
  {
    key: "allowRebaseMerge",
    title: "Rebase merging",
    info: "Replays each commit on the base branch.",
  },
  {
    key: "allowAutoMerge",
    title: "Auto-merge",
    info: "A pull request merges by itself once its requirements are met.",
  },
  {
    key: "deleteBranchOnMerge",
    title: "Delete head branches",
    info: "A merged pull request's branch is deleted.",
  },
  {
    key: "allowUpdateBranch",
    title: "Suggest updating branches",
    info: "Offers to bring a pull request's branch up to date with its base.",
  },
]

/**
 * The repository's settings as a form you read (D8): one narrow column,
 * one floating save bar that sends only what changed. Only the settings
 * GitHub stated are drawn; it states the merging ones only to people who
 * may change them. Without the right to change them, every value is still
 * read, in its control's place, with the reason at the form's foot.
 *
 * A rename moves the page to the repository's new address, and this
 * server's checkouts of it with it (`moveCheckouts`). The danger zone is
 * last: archiving, visibility and deletion, each asking first.
 */
export function RepoSettings({
  onRenamed,
  checkouts,
  onDirty,
}: {
  onRenamed: (name: string) => void
  /** This repository's checkouts on this server, or undefined while Local Git has not said. */
  checkouts?: GitRepo[]
  /** Told whether an edit waits unsaved, so the page can mark the view that holds it. */
  onDirty?: (dirty: boolean) => void
}) {
  const { repo } = useRepo()
  return (
    <SaveBarProvider guard="page">
      <SettingsColumn>
        {/* Keyed on what GitHub said, so a save that lands starts a fresh draft. */}
        <SettingsForm
          key={JSON.stringify(draftOf(repo))}
          onRenamed={onRenamed}
          checkouts={checkouts}
          onDirty={onDirty}
        />
        <DangerZone />
      </SettingsColumn>
    </SaveBarProvider>
  )
}

/**
 * Points this server's checkouts of a renamed repository at its new name,
 * through Local Git's own remote change (`POST /git/remote/update`, audited,
 * `service.control` as the save itself), so the page, which knows them by
 * their remote, lists them again at the new address. Each is changed from the
 * address Local Git listed, which the backend holds to: a remote set to
 * another meanwhile, or listed through the account's `insteadOf`, is left.
 * GitHub sends the old name on, so one left behind still fetches; the words
 * say which, by folder. Without the right, or for a remote this cannot
 * rewrite, they stay as they are. Undefined when the repository has no
 * checkout here.
 */
async function moveCheckouts(
  known: GitRepo[] | undefined,
  from: string,
  to: string,
  allowed: boolean,
): Promise<string | undefined> {
  // The rename itself has landed: nothing here may turn it into a refusal.
  try {
    const plan = checkoutMoves(known ?? (await get<{ repos?: GitRepo[] }>("/git/")).repos, from, to)
    const moves = allowed ? plan.moves : []
    const stuck = allowed ? plan.stuck : [...plan.moves.flatMap((m) => m.checkouts), ...plan.stuck]
    // One at a time: two spellings of one repository's path would race for its config.
    const moved: GitRepo[] = []
    const failed: GitRepo[] = []
    for (const move of moves) {
      try {
        await post(
          "/git/remote/update",
          { name: "origin", url: move.url, from: move.from },
          { query: { path: move.path } },
        )
        moved.push(...move.checkouts)
      } catch {
        failed.push(...move.checkouts)
      }
    }
    return checkoutsMovedWords({
      moved: moved.length,
      stuck: [...failed, ...stuck].map((checkout) => checkout.path),
      from,
      to,
    })
  } catch {
    return undefined
  }
}

function SettingsForm({
  onRenamed,
  checkouts,
  onDirty,
}: {
  onRenamed: (name: string) => void
  checkouts?: GitRepo[]
  onDirty?: (dirty: boolean) => void
}) {
  const { repo, path, refresh } = useRepo()
  const { can } = useAuth()
  const administer = useActReason("administer")
  // The archive's own sentence, as Access and the backend say it.
  const held = administer ?? (repo.archived ? archivedReason(repo.fullName) : undefined)
  const canEdit = !held
  const [draft, setDraft] = useState<SettingsDraft>(() => draftOf(repo))
  const [topicsText, setTopicsText] = useState((repo.topics ?? []).join(", "))
  const [saving, setSaving] = useState(false)
  const [renamedRepo, setRenamedRepo] = useState<GitHubRepositoryDetail>()
  // What a refused save sent, so an edit made after it is not marked refused.
  const [refused, setRefused] = useState<{ message: string; field?: string; sent: string[] }>()
  const branches = usePoll(
    (signal) => get<GitHubBranchPage>(path("/branches"), { page: 1 }, signal),
    0,
    [repo.fullName],
    { enabled: canEdit },
  )
  const set = (patchDraft: Partial<SettingsDraft>) => setDraft((d) => ({ ...d, ...patchDraft }))
  const changes = settingsChanges(renamedRepo ?? repo, draft)
  const count = changeCount(changes)
  const dirty = count > 0
  // Once another view is open the bar still says an edit waits, but not
  // where; the page marks the Settings view for as long as it does.
  useEffect(() => {
    onDirty?.(dirty)
  }, [dirty, onDirty])
  const errors = {
    name: draft.name !== repo.name ? nameProblem(draft.name) : undefined,
    topics: draft.topics.map(topicProblem).find(Boolean),
  }
  const branchNames = [
    repo.defaultBranch,
    ...(branches.data?.branches ?? [])
      .map((b) => b.name)
      .filter((name) => name !== repo.defaultBranch),
  ]
  const stated = (list: Toggle[]) =>
    list.filter((toggle) => typeof repo.settings[toggle.key] === "boolean")
  const merging = stated(MERGING)
  const signoff = typeof repo.settings.webCommitSignoffRequired === "boolean"

  const discard = () => {
    setDraft(draftOf(repo))
    setTopicsText((repo.topics ?? []).join(", "))
    setRefused(undefined)
  }
  const save = async () => {
    setSaving(true)
    setRefused(undefined)
    try {
      const saved = await patch<GitHubRepositoryDetail>(path(), changes)
      const renamed = Boolean(changes.name) && saved.name !== repo.name
      // The rename is already on GitHub. While the checkouts catch up, only
      // edits made since that save should stop the reader leaving the page.
      if (renamed) setRenamedRepo(saved)
      // Before the page moves, so the new address reads the checkouts there.
      const description = renamed
        ? await moveCheckouts(checkouts, repo.fullName, saved.fullName, can("service.control"))
        : undefined
      notify.success("Saved", description ? { description } : undefined)
      if (renamed) onRenamed(saved.name)
      else refresh()
      return true
    } catch (err) {
      setRefused({
        message: err instanceof Error ? err.message : String(err),
        field: err instanceof ApiError ? err.field : undefined,
        sent: Object.keys(changes),
      })
      // The form says it at its foot, screens below the field being saved, and
      // GitHub's refusals name no field: the reader is told where they are.
      notify.error("GitHub did not save the settings", err)
      return false
    } finally {
      setSaving(false)
    }
  }
  // A refused save marks only the sections holding a change it sent: GitHub
  // names no field, and a section nothing was sent from was refused nothing.
  const sectionStatus = (keys: string[]) => {
    const edited = keys.filter((key) => key in changes)
    return settingStatus({
      dirty: edited.length > 0,
      refused: Boolean(
        refused &&
        edited.some((key) => refused.sent.includes(key)) &&
        (!refused.field || keys.includes(refused.field)),
      ),
    })
  }

  return (
    <SettingForm
      name="Repository settings"
      canEdit={canEdit}
      dirty={dirty}
      changes={count}
      saving={saving}
      invalid={Boolean(errors.name || errors.topics)}
      onSave={save}
      onDiscard={discard}
      applies="immediately"
      error={refused?.message}
      note={held}
    >
      <SettingSection
        title="General"
        status={sectionStatus([
          "name",
          "description",
          "homepage",
          "topics",
          "defaultBranch",
          "isTemplate",
        ])}
      >
        <FieldRow>
          <Field
            label="Name"
            htmlFor="repo-name"
            error={errors.name}
            info="GitHub sends the old address on to the new one."
          >
            <Input
              id="repo-name"
              className="font-mono"
              autoComplete="off"
              spellCheck={false}
              value={draft.name}
              disabled={!canEdit}
              onChange={(e) => set({ name: e.target.value })}
            />
          </Field>
          <Field label="Default branch" htmlFor="repo-default-branch">
            <Select
              value={draft.defaultBranch}
              onValueChange={(defaultBranch) => set({ defaultBranch })}
              disabled={!canEdit}
              id="repo-default-branch"
              className="w-full font-mono"
            >
              {branchNames.map((name) => (
                <SelectItem key={name} value={name} className="font-mono">
                  {name}
                </SelectItem>
              ))}
            </Select>
          </Field>
        </FieldRow>
        <Field label="Description" htmlFor="repo-description">
          <Input
            id="repo-description"
            value={draft.description}
            disabled={!canEdit}
            onChange={(e) => set({ description: e.target.value })}
          />
        </Field>
        <FieldRow>
          <Field label="Homepage" htmlFor="repo-homepage">
            <Input
              id="repo-homepage"
              className="font-mono"
              inputMode="url"
              value={draft.homepage}
              disabled={!canEdit}
              onChange={(e) => set({ homepage: e.target.value })}
            />
          </Field>
          <Field
            label="Topics"
            htmlFor="repo-topics"
            error={errors.topics}
            info="Separated by commas or spaces."
          >
            <Input
              id="repo-topics"
              value={topicsText}
              disabled={!canEdit}
              onChange={(e) => {
                setTopicsText(e.target.value)
                set({ topics: parseTopics(e.target.value) })
              }}
            />
          </Field>
        </FieldRow>
        <SwitchRows>
          <SwitchRow
            title="Template repository"
            info="People with access can make new repositories from it."
            checked={draft.isTemplate}
            disabled={!canEdit}
            onCheckedChange={(isTemplate) => set({ isTemplate })}
          />
        </SwitchRows>
      </SettingSection>

      <SettingSection title="Features" status={sectionStatus(FEATURES.map((t) => t.key))}>
        <Toggles toggles={stated(FEATURES)} draft={draft} set={set} disabled={!canEdit} />
      </SettingSection>

      {merging.length > 0 && (
        <SettingSection title="Pull requests" status={sectionStatus(merging.map((t) => t.key))}>
          <Toggles toggles={merging} draft={draft} set={set} disabled={!canEdit} />
        </SettingSection>
      )}

      {signoff && (
        <SettingSection title="Commits" status={sectionStatus(["webCommitSignoffRequired"])}>
          <SwitchRows>
            <SwitchRow
              title="Require sign-off on web commits"
              info="Commits made on GitHub's website must be signed off by their author."
              checked={Boolean(draft.webCommitSignoffRequired)}
              disabled={!canEdit}
              onCheckedChange={(webCommitSignoffRequired) => set({ webCommitSignoffRequired })}
            />
          </SwitchRows>
        </SettingSection>
      )}
    </SettingForm>
  )
}

function Toggles({
  toggles,
  draft,
  set,
  disabled,
}: {
  toggles: Toggle[]
  draft: SettingsDraft
  set: (patch: Partial<SettingsDraft>) => void
  disabled: boolean
}) {
  return (
    <SwitchRows>
      {toggles.map((toggle) => (
        <SwitchRow
          key={toggle.key}
          title={toggle.title}
          info={toggle.info}
          checked={Boolean(draft[toggle.key])}
          disabled={disabled}
          onCheckedChange={(on) => set({ [toggle.key]: on })}
        />
      ))}
    </SwitchRows>
  )
}

function DangerZone() {
  const { repo } = useRepo()
  const acts = useRepoActs()
  const { archive: administer, visibility, remove } = acts.reasons
  return (
    <SettingSection title="Danger zone" tone="danger">
      <DangerRows>
        <DangerRow
          title={repo.archived ? "Unarchive" : "Archive"}
          sentence={
            administer ??
            (repo.archived
              ? "Takes pushes, issues and pull requests again."
              : "Read-only for everyone until unarchived. Nothing is deleted.")
          }
          action={
            !administer && (
              <Button variant="outline" size="sm" onClick={acts.archive}>
                {repo.archived ? "Unarchive" : "Archive"}
              </Button>
            )
          }
        />
        <DangerRow
          title={acts.goingPublic ? "Make public" : "Make private"}
          sentence={
            visibility ??
            (acts.goingPublic
              ? "Everyone will see its code and history."
              : "Others lose their stars and watches; public forks may be detached.")
          }
          facts={<>Now {repo.visibility}</>}
          action={
            !visibility && (
              <Button variant="outline" size="sm" onClick={acts.visibility}>
                {acts.goingPublic ? "Make public" : "Make private"}
              </Button>
            )
          }
        />
        <DangerRow
          title="Delete"
          sentence={
            remove ?? "With its issues, pull requests and wiki. Cannot be undone from here."
          }
          action={
            !remove && (
              <Button variant="destructive" size="sm" onClick={acts.remove}>
                Delete
              </Button>
            )
          }
        />
      </DangerRows>
    </SettingSection>
  )
}
