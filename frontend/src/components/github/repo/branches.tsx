"use client"

import { useEffect, useRef, useState } from "react"
import { BranchPlus, Copy, GitBranch, ShieldCheck, Trash } from "@/components/icons"
import { Field } from "@/components/form"
import { Modal } from "@/components/modal"
import { PaneHeader } from "@/components/panel"
import { RowActions } from "@/components/icon-action"
import { Spinner } from "@/components/loading"
import { Stale } from "@/components/stale"
import { EmptyNote, ErrorState } from "@/components/state"
import { Tag } from "@/components/tag"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Skeleton } from "@/components/ui/skeleton"
import { VerbMenu, type VerbSpec } from "@/components/verbs"
import { branchProblem, branchRows, countSoFar } from "@/components/github/repo/model"
import {
  AbilityButton,
  ShowMore,
  useActReason,
  usePages,
  useRepo,
} from "@/components/github/repo/shared"
import { usePoll } from "@/hooks/use-poll"
import { del, errorMessage, get, post } from "@/lib/api"
import { copyText } from "@/lib/clipboard"
import { notify } from "@/lib/toast"
import { cn } from "@/lib/utils"
import type { GitHubBranch, GitHubBranchPage, GitHubBranchProtection } from "@/lib/github-types"

/** A branch row's height: one line, a finger's height under a finger. */
const BRANCH_ROW = "h-9 pointer-coarse:h-11"

/** The two panes' head strips, one height so their hairlines meet as one rule. */
export const COMMITS_HEAD = "h-11 min-h-11 gap-2 px-3"

/** A branch's page on GitHub: its tree, or (`commits`) its history. */
export function branchHref(htmlUrl: string, branch: string, kind: "tree" | "commits" = "tree") {
  return `${htmlUrl}/${kind}/${branch.split("/").map(encodeURIComponent).join("/")}`
}

/**
 * Rows standing where a list's rows will land, at the rows' own height, so
 * the pane holds still while its first page is read (D11).
 */
export function CommitsRowsSkeleton({ rows, rowClass }: { rows: number; rowClass: string }) {
  return (
    <ul aria-hidden data-slot="rows-skeleton" className="min-w-0">
      {Array.from({ length: rows }, (_, index) => (
        <li key={index} className={cn("flex items-center gap-3 px-3", rowClass)}>
          <Skeleton className="h-3 w-2/3" />
        </li>
      ))}
    </ul>
  )
}

/**
 * The repository's branches as the workbench's side column: the default
 * first, the protected ones with their shield (the rules in a popover, read
 * when it opens), the head's sha where there is room, and **New branch**.
 * The picked branch is the accent fill; the rest of a row's verbs (Copy
 * name, Open on GitHub, Delete) are words behind its `⋯`. The default
 * branch is never offered for deletion, nor is a protected one: GitHub
 * refuses both, and a protected one was refused only after its confirm.
 * A protection that allows deletions is the rare exception, and only an
 * admin may read it, so a protected one is sent to GitHub rather than asked
 * about first; the reason does not say its protection must go.
 */
export function RepoBranchesPane({
  picked,
  onPick,
}: {
  picked: string
  /** A press on a branch, or a branch just made. */
  onPick: (branch: string) => void
}) {
  const { repo, path, confirm, round } = useRepo()
  const pages = usePages<GitHubBranch, GitHubBranchPage>(path("/branches"), {}, (p) => p.branches, {
    round,
    keepRows: true,
  })
  const [creating, setCreating] = useState(false)
  const pushReason = useActReason("push", { destructive: true })
  const branches = branchRows(pages.items)
  // A repository with no commit has nothing to start a branch from.
  const empty =
    !pages.loading && !pages.error && !pages.hasMore && pages.items.length === 0
      ? "The repository has no commits yet."
      : undefined

  // Where the keyboard lands once the list has been read again after a
  // change: on the branch picked after it. A deleted branch's row went, and
  // with it the keyboard, to the page's top; a new branch's row was not there
  // to be on. Not held in the list read (a later page), it lands nowhere.
  const list = useRef<HTMLUListElement>(null)
  const landing = useRef<{ on: string; gone?: string; before: GitHubBranch[] } | null>(null)
  useEffect(() => {
    const land = landing.current
    if (!land || pages.loading || pages.items === land.before) return
    if (land.gone && pages.items.some((b) => b.name === land.gone)) return
    landing.current = null
    list.current
      ?.querySelector<HTMLButtonElement>(`[data-branch="${CSS.escape(land.on)}"] > button`)
      ?.focus()
  }, [pages.items, pages.loading])

  const remove = (branch: GitHubBranch) =>
    confirm({
      title: `Delete ${branch.name}`,
      confirmLabel: "Delete",
      description: <p>Deletes it on GitHub. An open pull request from it closes.</p>,
      action: async () => {
        await del(path("/branches"), { query: { name: branch.name } })
        const next = branch.name === picked ? repo.defaultBranch : picked
        landing.current = { on: next, gone: branch.name, before: pages.items }
        if (branch.name === picked) onPick(repo.defaultBranch)
        pages.reload()
      },
    })

  const verbsOf = (branch: GitHubBranch): VerbSpec[] => {
    const reason = branch.default
      ? "The default branch cannot be deleted. Choose another in Settings first."
      : (pushReason ??
        (branch.protected
          ? "It is protected. Delete it on GitHub if its rules allow that."
          : undefined))
    return [
      {
        key: "copy",
        label: "Copy name",
        icon: Copy,
        run: () => void copyText(branch.name, "Branch name copied"),
      },
      {
        key: "github",
        label: "Open on GitHub",
        icon: GitBranch,
        href: branchHref(repo.htmlUrl, branch.name),
      },
      {
        key: "delete",
        label: "Delete",
        icon: Trash,
        danger: true,
        disabled: Boolean(reason),
        reason,
        run: () => remove(branch),
      },
    ]
  }

  return (
    <>
      <PaneHeader className={COMMITS_HEAD}>
        <h2 className="text-body font-semibold">Branches</h2>
        {pages.items.length > 0 && (
          <span className="numeric text-hint text-muted-foreground">
            {countSoFar(branches.length, pages.hasMore)}
          </span>
        )}
        {/* The edge is held by this box, not the button: a held button sits
            inside its reason's wrapper, where its own margin moved nothing. */}
        <div className="ml-auto flex">
          <AbilityButton
            ability="push"
            disabledReason={empty}
            size="xs"
            variant="outline"
            onClick={() => setCreating(true)}
          >
            <BranchPlus />
            New branch
          </AbilityButton>
        </div>
      </PaneHeader>
      <Stale form="strip" error={pages.stale} subject="the branches" onRetry={pages.reload} />
      <div className="min-h-0 flex-1 overflow-y-auto">
        {pages.error && pages.items.length === 0 ? (
          <ErrorState error={pages.error} onRetry={pages.reload} retryable className="m-3" />
        ) : pages.loading && pages.items.length === 0 ? (
          <div className="p-1.5">
            <CommitsRowsSkeleton rows={6} rowClass={BRANCH_ROW} />
          </div>
        ) : branches.length === 0 ? (
          <EmptyNote dense>No branches yet.</EmptyNote>
        ) : (
          <ul
            ref={list}
            aria-label="Branches"
            data-slot="github-branches"
            className="@container min-w-0 space-y-0.5 p-1.5"
          >
            {branches.map((branch) => (
              <BranchRow
                key={branch.name}
                branch={branch}
                here={branch.name === picked}
                verbs={verbsOf(branch)}
                onPick={() => onPick(branch.name)}
              />
            ))}
          </ul>
        )}
        <div className="pb-3">
          <ShowMore pages={pages} />
        </div>
      </div>
      {creating && (
        <NewBranch
          branches={branches}
          from={picked}
          onClose={() => setCreating(false)}
          onCreated={(name) => {
            setCreating(false)
            landing.current = { on: name, before: pages.items }
            pages.reload()
            onPick(name)
          }}
        />
      )}
    </>
  )
}

function BranchRow({
  branch,
  here,
  verbs,
  onPick,
}: {
  branch: GitHubBranch
  here: boolean
  verbs: VerbSpec[]
  onPick: () => void
}) {
  return (
    <li
      data-branch={branch.name}
      data-current={here || undefined}
      className={cn(
        "group flex min-w-0 items-center gap-1.5 rounded-md pr-1 transition-colors",
        BRANCH_ROW,
        here ? "bg-accent" : "hover:bg-row-hover",
      )}
    >
      <button
        type="button"
        aria-current={here || undefined}
        onClick={onPick}
        className={cn(
          "flex h-full min-w-0 flex-1 items-center gap-2 rounded-md pl-2.5 text-left focus-ring-inset",
          here ? "text-foreground" : "text-muted-foreground hover:text-foreground",
        )}
      >
        <span className="min-w-0 truncate font-mono text-body" title={branch.name}>
          {branch.name}
        </span>
        {branch.default && <Tag className="shrink-0 text-brand">default</Tag>}
        <span className="ml-auto hidden shrink-0 font-mono text-micro text-faint @md:inline">
          {branch.sha.slice(0, 7)}
        </span>
      </button>
      {branch.protected && <Protection branch={branch.name} />}
      <RowActions>
        <VerbMenu verbs={verbs} label={`More for ${branch.name}`} />
      </RowActions>
    </li>
  )
}

/**
 * A protected branch's rules, read when its shield is pressed: classic
 * protection (which GitHub states only to admins; otherwise it says why)
 * and the rulesets that apply to it.
 */
function Protection({ branch }: { branch: string }) {
  const [open, setOpen] = useState(false)
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={`Protection of ${branch}`}
          title="Protected"
          className="inline-flex size-6 shrink-0 items-center justify-center rounded-sm text-success focus-ring pointer-coarse:size-9"
        >
          <ShieldCheck aria-hidden className="size-3.5" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-80">
        {open && <ProtectionBody branch={branch} />}
      </PopoverContent>
    </Popover>
  )
}

function ProtectionBody({ branch }: { branch: string }) {
  const { path } = useRepo()
  const read = usePoll(
    (signal) => get<GitHubBranchProtection>(path("/branches/protection"), { name: branch }, signal),
    0,
    [branch],
  )
  const data = read.data
  if (!data) {
    return read.error ? (
      <p className="text-body text-destructive">{errorMessage(read.error)}</p>
    ) : (
      <div className="flex items-center gap-2 text-body text-muted-foreground">
        <Spinner /> Reading the rules…
      </div>
    )
  }
  const p = data.protection
  const lines = p
    ? [
        p.requiredReviews !== undefined &&
          `${p.requiredReviews} approving ${p.requiredReviews === 1 ? "review" : "reviews"} before merging`,
        p.requireCodeOwnerReviews && "Code owners must review",
        p.dismissStaleReviews && "New pushes dismiss approvals",
        p.requiredChecks.length > 0 && `Checks must pass: ${p.requiredChecks.join(", ")}`,
        p.strictChecks && "Up to date before merging",
        p.conversationResolution && "Conversations resolved",
        p.linearHistory && "Linear history",
        p.enforceAdmins && "Administrators too",
        p.allowForcePushes && "Force pushes allowed",
        p.allowDeletions && "Deletion allowed",
      ].filter(Boolean)
    : []
  return (
    <div className="space-y-3 text-body" data-slot="github-protection">
      <p className="truncate font-mono font-medium">{data.branch}</p>
      <section className="space-y-1">
        <h3 className="text-hint font-medium text-muted-foreground">Protection</h3>
        {!data.protectionReadable ? (
          <p className="text-muted-foreground">{data.protectionMessage}</p>
        ) : lines.length === 0 ? (
          <p className="text-muted-foreground">None</p>
        ) : (
          <ul className="list-disc space-y-0.5 pl-4">
            {lines.map((line) => (
              <li key={String(line)}>{line}</li>
            ))}
          </ul>
        )}
      </section>
      <section className="space-y-1">
        <h3 className="text-hint font-medium text-muted-foreground">Rulesets</h3>
        {!data.rulesReadable ? (
          <p className="text-muted-foreground">{data.rulesMessage}</p>
        ) : data.rules.length === 0 ? (
          <p className="text-muted-foreground">None</p>
        ) : (
          <ul className="space-y-0.5">
            {data.rules.map((rule, index) => (
              <li key={`${rule.type}-${index}`}>
                {rule.summary}
                {rule.rulesetName && (
                  <span className="text-muted-foreground"> · {rule.rulesetName}</span>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  )
}

/** **New branch**: a name, and the branch it starts from (the one picked, unless changed). */
function NewBranch({
  branches,
  from: initial,
  onClose,
  onCreated,
}: {
  branches: GitHubBranch[]
  from: string
  onClose: () => void
  onCreated: (name: string) => void
}) {
  const { path } = useRepo()
  const [name, setName] = useState("")
  const [from, setFrom] = useState(initial)
  const [busy, setBusy] = useState(false)
  const [refused, setRefused] = useState<string>()
  const trimmed = name.trim()
  const problem = name ? branchProblem(name) : undefined
  const taken = branches.some((b) => b.name === trimmed)
  const error = problem ?? (taken ? "That name is taken." : undefined)
  const names = branches.some((b) => b.name === initial)
    ? branches.map((b) => b.name)
    : [initial, ...branches.map((b) => b.name)]

  const create = async () => {
    if (!trimmed || error || busy) return
    setBusy(true)
    setRefused(undefined)
    try {
      await post<GitHubBranch>(path("/branches"), { name: trimmed, from })
      notify.success(`Created ${trimmed}`)
      onCreated(trimmed)
    } catch (err) {
      setRefused(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      open
      onOpenChange={(open) => !open && !busy && onClose()}
      title="New branch"
      size="sm"
      footer={
        <>
          <Button variant="outline" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button onClick={create} disabled={!trimmed || Boolean(error)} pending={busy}>
            Create
          </Button>
        </>
      }
    >
      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault()
          void create()
        }}
      >
        <Field label="Name" htmlFor="branch-name" error={error ?? refused}>
          <Input
            id="branch-name"
            className="font-mono"
            autoComplete="off"
            spellCheck={false}
            value={name}
            onChange={(event) => {
              setName(event.target.value)
              // GitHub's refusal was of the name as it was; a new one is unasked.
              setRefused(undefined)
            }}
          />
        </Field>
        <Field label="From" htmlFor="branch-from">
          <Select value={from} onValueChange={setFrom}>
            <SelectTrigger id="branch-from" className="w-full font-mono">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {names.map((branch) => (
                <SelectItem key={branch} value={branch} className="font-mono">
                  {branch}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
      </form>
    </Modal>
  )
}
