"use client"

import { useState } from "react"
import { useSessionState } from "@/lib/view-state"
import {
  Archive,
  Check,
  CloudUpload,
  Minus,
  Plus,
  RotateCounterClockwise,
  Trash,
  Warning,
} from "@/components/icons"
import { notify } from "@/lib/toast"
import { post } from "@/lib/api"
import { relativeTime } from "@/lib/format"
import { cn } from "@/lib/utils"
import { describeChange, gitLetter, gitStyle, gitTone, type GitSide } from "@/lib/git-status"
import type { GitFileChange, GitResult, GitStash, GitStatus } from "@/lib/types"
import { useReadSession } from "@/hooks/use-auth"
import type { PollState } from "@/hooks/use-poll"
import { useConfirm, type ConfirmRequest } from "@/components/confirm-dialog"
import {
  checkChanges,
  checkoutHead,
  commitTarget,
  currentCheckout,
  discardFiles,
  discardTarget,
  pushTarget,
  stageTarget,
  type Discard,
} from "@/components/git/change-target"
import { SourceCommit } from "@/components/git/glyphs"
import { FileIcon } from "@/components/file-icon"
import { Disclosure, FormNote } from "@/components/form"
import { GitExplain } from "@/components/git/help"
import { applyStash } from "@/components/git/stash-place"
import { IdentityDialog } from "@/components/git/identity-dialog"
import type { GitPreview } from "@/components/git/preview-panel"
import type { GitRun } from "@/components/git/run"
import { EmptyState, ErrorState } from "@/components/state"
import { LoadingRows } from "@/components/loading"
import { rowChosen } from "@/components/row-list"
import { DimActions, IconAction } from "@/components/icon-action"
import { VerbMenu } from "@/components/verbs"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Textarea } from "@/components/ui/textarea"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { MonoValue } from "@/components/wire/mono-value"

/**
 * Who the commit is recorded as, a line of hint text that opens the identity
 * dialog. The press box is 24px under a mouse and 44 under a finger
 * (`hit-area`) without making the commit line any taller; the words are cut
 * inside it, because a button that cuts its own text clips its press box too.
 */
const IDENTITY =
  "hit-area flex min-w-0 rounded-sm text-left text-hint text-muted-foreground focus-ring hover:text-foreground hover:underline"

// Give each action its own full touch target. Expanding a small icon over
// its neighbours would put a file's menu under the same thumb as Stage.
const ROW_ACTION =
  "text-muted-foreground hover:text-foreground max-sm:size-11 pointer-coarse:size-control-regular"

/**
 * A file staged and then edited again appears in both lists, once per side,
 * so the second edit stays visible. The file opens its diff, Stage and
 * Unstage work inline, and only the file menu offers Discard or Delete.
 */
export function ChangesPanel({
  repoPath,
  status,
  stashes,
  busy,
  canControl,
  canDestruct,
  commitNext,
  run,
  onSelect,
  active,
  onChanged,
}: {
  repoPath: string
  status: PollState<GitStatus>
  stashes: GitStash[]
  busy?: string
  canControl: boolean
  canDestruct: boolean
  /** Committing is the next step here, so Commit is the page's one blue command. */
  commitNext: boolean
  run: GitRun
  onSelect: (p: GitPreview) => void
  /** What the preview column is showing, so the row that opened it reads as chosen. */
  active?: string
  onChanged: () => void
}) {
  const [message, setMessage] = useSessionState(`git.${repoPath}.commit.message`, "")
  const session = useReadSession()
  const [amendAt, setAmendAt] = useState<string>()
  const amend = amendAt !== undefined
  const current = currentCheckout(repoPath, status)
  const head = status.data && checkoutHead(status.data.repo)
  const amendChanged = amend && amendAt !== head
  const [identityOpen, setIdentityOpen] = useState(false)
  const q = { path: repoPath }
  const { discard, discardAll, dialog } = useDiscard(repoPath, status, onChanged)

  const showDiff = (file: GitFileChange, side: GitSide) => {
    onSelect(
      file.label === "conflicted"
        ? { kind: "conflict", file: file.path }
        : { kind: "partial", file: file.path, staged: side === "staged" },
    )
  }

  // Fire-and-forget: `run` already reports failures, so the rejection is
  // swallowed here rather than left to surface as an unhandled one.
  const stage = (staged: boolean, file?: string) =>
    void run(staged ? "Unstaged" : "Staged", async () => {
      const query = await checkChanges(repoPath, status, session, (now) =>
        stageTarget(now, staged, file),
      )
      const files = file === undefined ? [] : [file]
      return post<GitResult>(staged ? "/git/unstage" : "/git/stage", { files }, { query })
    }).catch(() => {})

  const commit = async (thenPush: boolean) => {
    const msg = message.trim()
    if (!msg && !amend) {
      notify.error("Write a short message describing your changes first")
      return
    }
    try {
      await run("Committed", async () => {
        await checkChanges(repoPath, status, session, (now) => commitTarget(now, thenPush))
        return post<GitResult>("/git/commit", { message: msg, amend }, { query: q })
      })
      setMessage("")
      setAmendAt(undefined)
      if (thenPush)
        await run("Pushed", async () => {
          const query = await checkChanges(repoPath, status, session, pushTarget)
          return post<GitResult>("/git/push", undefined, { query })
        })
    } catch {
      /* run already surfaced it */
    }
  }

  // A question that is open stays open, and the same one, while a round of the reading fails.
  const unread = status.error ? (
    <ErrorState error={status.error} className="m-3" />
  ) : status.loading && !status.data ? (
    <LoadingRows className="p-3" rows={5} />
  ) : null
  if (unread)
    return (
      <>
        {unread}
        {dialog}
      </>
    )

  const files = status.data?.files ?? []
  const staged = files.filter((f) => f.staged)
  const unstaged = files.filter((f) => f.unstaged)
  const conflicts = files.filter((f) => f.label === "conflicted").length
  const identity = status.data?.identity
  const hasIdentity = Boolean(identity?.name && identity?.email)
  const canCommit =
    current &&
    !amendChanged &&
    (staged.length > 0 || (amend && !status.data?.repo.empty)) &&
    (message.trim().length > 0 || amend) &&
    conflicts === 0 &&
    !status.data?.operation &&
    hasIdentity

  return (
    <>
      <div
        data-slot="changes-panel"
        className="[container-type:size] flex min-h-0 flex-1 flex-col overflow-auto"
      >
        {/* A short pane scrolls as one. Pinning the form below the list can
            leave only enough room for the sticky heading, hiding every file. */}
        <div className="min-h-0 flex-1 overflow-auto [@container(max-height:24rem)]:contents">
          {stashes.length > 0 && (
            <Group label="Set aside" explain="stash" count={stashes.length}>
              {stashes.map((s) => (
                <StashRow
                  key={s.sha}
                  stash={s}
                  active={active === `stash:${s.sha}`}
                  onClick={() => onSelect({ kind: "stash", stash: s })}
                  actions={
                    canControl && (
                      <IconAction
                        size="icon-xs"
                        className={ROW_ACTION}
                        label="Pop this stash"
                        disabled={!!busy || !current}
                        onClick={() =>
                          void run("Stash popped", () =>
                            applyStash(repoPath, status, session, s, "pop"),
                          ).catch(() => {})
                        }
                      >
                        <RotateCounterClockwise className="size-3.5" />
                      </IconAction>
                    )
                  }
                />
              ))}
            </Group>
          )}

          {files.length === 0 ? (
            <div className="p-4">
              <EmptyState
                icon={Check}
                title="Nothing to commit"
                description="You have no uncommitted changes. Edit a file — here or in a terminal — and it will show up ready to stage."
              />
            </div>
          ) : (
            <>
              {staged.length > 0 && (
                <Group
                  label="Ready to commit"
                  explain="stage"
                  count={staged.length}
                  action={
                    canControl && (
                      <GroupAction
                        disabled={!!busy || !current}
                        hint="Take every staged file back out of the next commit"
                        onClick={() => stage(true)}
                      >
                        Unstage all
                      </GroupAction>
                    )
                  }
                >
                  {staged.map((f) => (
                    <FileRow
                      key={"s" + f.path}
                      file={f}
                      side="staged"
                      active={active === `staged:${f.path}`}
                      onClick={() => showDiff(f, "staged")}
                      actions={
                        canControl && (
                          <IconAction
                            size="icon-xs"
                            className={ROW_ACTION}
                            label="Unstage"
                            disabled={!!busy || !current}
                            onClick={() => stage(true, f.path)}
                          >
                            <Minus className="size-3.5" />
                          </IconAction>
                        )
                      }
                    />
                  ))}
                </Group>
              )}

              {unstaged.length > 0 && (
                <Group
                  label="Changes"
                  explain="changes"
                  count={unstaged.length}
                  action={
                    <>
                      {canDestruct && (
                        <VerbMenu
                          trigger={
                            <Button size="xs" variant="danger" disabled={!!busy}>
                              Discard all
                            </Button>
                          }
                          verbs={[
                            {
                              key: "tracked",
                              icon: RotateCounterClockwise,
                              label: "Discard tracked changes",
                              run: () => discardAll(false),
                            },
                            {
                              key: "everything",
                              icon: Trash,
                              label: "Discard everything",
                              danger: true,
                              run: () => discardAll(true),
                            },
                          ]}
                        />
                      )}
                      {canControl && (
                        <GroupAction
                          disabled={!!busy || !current}
                          hint="Stage every change in the working tree"
                          onClick={() => stage(false)}
                        >
                          Stage all
                        </GroupAction>
                      )}
                    </>
                  }
                >
                  {unstaged.map((f) => (
                    <FileRow
                      key={"u" + f.path}
                      file={f}
                      side="unstaged"
                      active={active === `unstaged:${f.path}`}
                      onClick={() => showDiff(f, "unstaged")}
                      actions={
                        f.label !== "conflicted" && (
                          <>
                            {canControl && (
                              <IconAction
                                size="icon-xs"
                                className={ROW_ACTION}
                                label="Stage"
                                disabled={!!busy || !current}
                                onClick={() => stage(false, f.path)}
                              >
                                <Plus className="size-3.5" />
                              </IconAction>
                            )}
                            {canDestruct && (
                              <VerbMenu
                                label={`Actions for ${f.path}`}
                                verbs={[
                                  {
                                    key: "discard",
                                    icon: f.label === "untracked" ? Trash : RotateCounterClockwise,
                                    label: f.label === "untracked" ? "Delete" : "Discard",
                                    danger: true,
                                    disabled: !!busy,
                                    run: () => discard(f),
                                  },
                                ]}
                              />
                            )}
                          </>
                        )
                      }
                    />
                  ))}
                </Group>
              )}
            </>
          )}
        </div>

        {canControl && (
          <div className="shrink-0 space-y-2 p-3">
            {amendChanged && (
              <FormNote tone="warning" role="status">
                The previous commit changed. Clear Amend and review the new commit first.
              </FormNote>
            )}
            {conflicts > 0 && (
              <FormNote tone="danger" role="status">
                <Warning aria-hidden className="message-mark" />
                {conflicts} conflicted file{conflicts === 1 ? "" : "s"}. Select each file to resolve
                it.
              </FormNote>
            )}
            <Textarea
              aria-label={amend ? "Amended commit message" : "Commit message"}
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && !e.nativeEvent.isComposing) {
                  e.preventDefault()
                  if (!busy && !e.repeat && canCommit) void commit(false)
                }
              }}
              placeholder={
                amend
                  ? "New message — leave empty to keep the old one"
                  : "Describe what you changed…"
              }
              rows={3}
              className="max-h-32 resize-none"
            />
            <div className="flex min-w-0 flex-wrap items-center justify-end gap-2">
              {/* A phone's column is wider than the narrow desk one, and still has
                  no room for a name beside both buttons. */}
              <div className="flex min-w-0 flex-1 items-center gap-2 max-sm:min-h-11 max-sm:basis-full @max-sm:min-h-11 @max-sm:basis-full">
                <label className="flex shrink-0 cursor-pointer items-center gap-1.5 text-hint text-muted-foreground">
                  <Checkbox
                    checked={amend}
                    disabled={!!busy || !current || (!amend && !status.data?.repo.head)}
                    onCheckedChange={(v) => setAmendAt(v ? head : undefined)}
                    aria-label="Amend the previous commit"
                    className="size-3.5"
                  />
                  Amend
                </label>
                {/* Who the commit is recorded as. Missing is said plainly, with
                  the fix beside it, because git's own refusal arrives after
                  the message is written — the worst moment to learn it. */}
                {hasIdentity ? (
                  <button
                    type="button"
                    onClick={() => setIdentityOpen(true)}
                    className={IDENTITY}
                    title={`${identity?.name} <${identity?.email}> — change who commits are recorded as`}
                  >
                    <span className="truncate">as {identity?.name}</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => setIdentityOpen(true)}
                    className={cn(IDENTITY, "text-warning hover:text-warning")}
                  >
                    <span className="truncate">git has no name and address here — set them</span>
                  </button>
                )}
              </div>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={!!busy || !canCommit}
                    onClick={() => void commit(true)}
                  >
                    <CloudUpload className="size-3.5" />
                    Commit &amp; push
                  </Button>
                </TooltipTrigger>
                <TooltipContent>
                  Commit the staged changes, then push them to the remote
                </TooltipContent>
              </Tooltip>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    size="sm"
                    variant={commitNext ? "default" : "outline"}
                    disabled={!!busy || !canCommit}
                    pending={busy === "Committed"}
                    onClick={() => void commit(false)}
                  >
                    <SourceCommit className="size-3.5" />
                    Commit
                  </Button>
                </TooltipTrigger>
                <TooltipContent>Commit the staged changes (Ctrl+Enter)</TooltipContent>
              </Tooltip>
            </div>
            {staged.length === 0 && files.length > 0 && (
              <p className="text-hint text-muted-foreground">
                Stage at least one change above before committing.
              </p>
            )}
          </div>
        )}
        <IdentityDialog
          open={identityOpen}
          onOpenChange={setIdentityOpen}
          repoPath={repoPath}
          identity={identity}
          onSaved={onChanged}
        />
      </div>
      {dialog}
    </>
  )
}

/** Both kinds of discard follow the checkout while the question is open. */
function useDiscard(repoPath: string, status: PollState<GitStatus>, onChanged: () => void) {
  const session = useReadSession()
  const { confirm, dialog } = useConfirm(status, status)
  const review = (now: PollState<GitStatus>, what: Discard) => {
    const target = (reading: GitStatus) => discardTarget(reading, what)
    const comesTo = now.data?.repo.path === repoPath ? target(now.data) : undefined
    return {
      comesTo,
      held: !comesTo || now.loading || !!now.error,
      action: async (typed: string) => {
        await checkChanges(repoPath, now, session, target)
        const options = { confirm: typed, query: { path: repoPath } }
        if (typeof what === "object") await post("/git/discard", what, options)
        else
          await post(
            "/git/reset",
            { ref: "HEAD", hard: true, clean: what === "everything" },
            options,
          )
        onChanged()
      },
    }
  }

  const discard = (row: GitFileChange) =>
    confirm((now): ConfirmRequest => {
      const file = now.data?.files.find((one) => one.path === row.path) ?? row
      const untracked = file.label === "untracked"
      const name = file.path.split("/").pop() ?? file.path
      const question = review(now, { file: file.path })
      return {
        ...question,
        title: untracked ? `Delete ${name}` : `Discard changes to ${name}`,
        confirmLabel: untracked ? "Delete" : "Discard",
        subject: {
          mark: <FileIcon entry={{ name, isDir: false, isSymlink: false }} className="size-6" />,
          name,
          facts: <MonoValue value={file.path} />,
        },
        description: !question.comesTo ? (
          <p>These changes are no longer available to discard.</p>
        ) : (
          <div className="space-y-2">
            <Checkout status={now.data} />
            <p>
              {untracked ? (
                <>
                  <MonoValue value={file.path} /> has never been committed, so discarding it deletes
                  it. It is not recoverable.
                </>
              ) : (
                <>
                  Restores <MonoValue value={file.path} /> to{" "}
                  {file.staged ? "the version you staged" : "the last committed version"}. The
                  unstaged edits are not recoverable.
                </>
              )}
            </p>
          </div>
        ),
      }
    })

  const discardAll = (clean: boolean) =>
    confirm((now) => {
      const what = clean ? "everything" : "tracked"
      const question = review(now, what)
      return {
        ...question,
        title: clean ? "Discard everything" : "Discard tracked changes",
        confirmLabel: "Discard all",
        description: (
          <div className="space-y-2">
            <Checkout status={now.data?.repo.path === repoPath ? now.data : undefined} />
            {!question.comesTo || !now.data ? (
              <p>These changes are no longer available to discard.</p>
            ) : (
              <>
                <p>
                  All staged and unstaged changes to tracked files are reset to the last commit.{" "}
                  {clean
                    ? "Untracked files are deleted as well."
                    : "Untracked files are left alone."}{" "}
                  This cannot be undone.
                </p>
                <DiscardFiles files={discardFiles(now.data, what)} />
              </>
            )}
          </div>
        ),
      }
    })

  return { discard, discardAll, dialog }
}

function DiscardFiles({ files }: { files: GitFileChange[] }) {
  const [open, setOpen] = useState(false)
  return (
    <Disclosure quiet summary="Affected files" facts={files.length} onOpenChange={setOpen}>
      {open && (
        <ul className="space-y-2 text-hint wrap-anywhere">
          {files.map((file) => (
            <li key={file.path}>
              <MonoValue value={file.path} className="block" />
              {file.staged && file.unstaged
                ? [describeChange(file, "staged"), describeChange(file, "unstaged")].join(" / ")
                : describeChange(file)}
            </li>
          ))}
        </ul>
      )}
    </Disclosure>
  )
}

export function Checkout({ status }: { status?: GitStatus }) {
  const repo = status?.repo
  if (!repo) return <p>The checkout is unavailable.</p>
  return (
    <p>
      <MonoValue value={repo.path} className="block" />
      <MonoValue value={repo.branch} />
      {!repo.detached && repo.head && (
        <>
          {" "}
          · <MonoValue value={repo.head} />
        </>
      )}
    </p>
  )
}

/**
 * A titled run of rows. The title is an eyebrow with its count and its
 * definition one hover away; the tone that used to sit in a dot before it
 * said nothing the title did not.
 */
function Group({
  label,
  explain,
  count,
  action,
  children,
}: {
  label: string
  explain: string
  count: number
  action?: React.ReactNode
  children: React.ReactNode
}) {
  return (
    <div>
      {/* A two-line heading needs to scroll away with the files on a short screen. */}
      <div
        className={cn(
          "flex items-center gap-1.5 bg-card px-3 @3xs:sticky @3xs:top-0 @3xs:z-raised @3xs:h-8 @3xs:max-sm:h-11 @3xs:pointer-coarse:h-control-regular",
          "@max-3xs:compact-toolbar @max-3xs:flex-wrap @max-3xs:justify-end @max-3xs:gap-y-0",
        )}
      >
        <span className="eyebrow @max-3xs:min-w-0 @max-3xs:flex-1">{label}</span>
        <span className="numeric text-hint text-muted-foreground">{count}</span>
        <GitExplain name={explain} className="@max-3xs:m-0 @max-3xs:pointer-coarse:m-0" />
        <span className="flex-1 @max-3xs:basis-full" />
        {action}
      </div>
      <div className="px-1.5">{children}</div>
    </div>
  )
}

/**
 * One changed file: its status letter in the status's own colour, and its
 * path in the ordinary ink. The row used to carry a tinted band and a coloured
 * edge as well as the coloured letter and a coloured path — four ways of
 * saying "modified" on a list in which every row is, by definition, modified.
 */
function FileRow({
  file,
  side,
  active,
  onClick,
  actions,
}: {
  file: GitFileChange
  side: GitSide
  active?: boolean
  onClick: () => void
  actions?: React.ReactNode
}) {
  const tone = gitTone(file, side)
  return (
    <div
      className={cn(
        "group flex min-w-0 items-center gap-2 rounded-lg pl-1.5 transition-colors hover:bg-row-hover @max-3xs:gap-1 @max-3xs:pl-0",
        active && rowChosen,
      )}
      style={gitStyle(tone)}
    >
      <Tooltip>
        <TooltipTrigger asChild>
          <span className="w-3 shrink-0 text-center font-id text-micro font-medium text-(--git-colour)">
            {gitLetter(file, side)}
          </span>
        </TooltipTrigger>
        <TooltipContent>{describeChange(file, side)}</TooltipContent>
      </Tooltip>
      {/* No tooltip on the name: the row is a list of paths and clicking one
          to see its diff is the only thing it does. */}
      <button
        data-workspace-item={`${side}:${file.path}`}
        data-workspace-name={file.path}
        type="button"
        onClick={onClick}
        aria-pressed={active}
        title={file.path}
        className="flex min-h-8 min-w-0 flex-1 items-center gap-2 text-left focus-ring-inset max-sm:min-h-11 @max-3xs:flex-col @max-3xs:items-start @max-3xs:justify-center @max-3xs:gap-0 pointer-coarse:min-h-11"
      >
        {/* The name, then where it lives: cut from the end, a whole path keeps
            the part every file has in common and loses the part that differs. */}
        <span
          className={cn(
            "max-w-full shrink-0 truncate text-body group-hover:underline",
            file.label === "deleted" && "text-muted-foreground line-through",
            file.label === "conflicted" && "text-(--git-colour)",
          )}
        >
          {file.path.split("/").pop()}
        </span>
        <span className="max-w-full min-w-0 truncate text-hint text-muted-foreground">
          {file.path.split("/").slice(0, -1).join("/")}
        </span>
      </button>
      <DimActions className="gap-1 @max-3xs:compact-toolbar @max-3xs:[&>button]:size-11">
        {actions}
      </DimActions>
    </div>
  )
}

function StashRow({
  stash,
  active,
  onClick,
  actions,
}: {
  stash: GitStash
  active?: boolean
  onClick: () => void
  actions?: React.ReactNode
}) {
  return (
    <div
      className={cn(
        "group flex min-w-0 items-center gap-2 rounded-lg pl-1.5 transition-colors hover:bg-row-hover",
        active && rowChosen,
      )}
    >
      <Archive className="size-3 shrink-0 text-muted-foreground" aria-hidden />
      <button
        type="button"
        onClick={onClick}
        aria-pressed={active}
        className="min-h-8 min-w-0 flex-1 truncate text-left text-xs focus-ring-inset hover:underline max-sm:min-h-11 pointer-coarse:min-h-11"
      >
        {stash.message}
        <span className="text-muted-foreground">
          {stash.branch ? ` · ${stash.branch}` : ""}
          {stash.at ? ` · ${relativeTime(stash.at)}` : ""}
        </span>
      </button>
      <DimActions>{actions}</DimActions>
    </div>
  )
}

/**
 * A whole-group action. The visible label is the verb; the tooltip is the
 * scope, which is the half that decides whether you meant to press it.
 */
function GroupAction({
  disabled,
  hint,
  onClick,
  children,
}: {
  disabled?: boolean
  hint: string
  onClick: () => void
  children: React.ReactNode
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          size="xs"
          variant="ghost"
          disabled={disabled}
          onClick={onClick}
          className="font-normal text-muted-foreground hover:text-foreground"
        >
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent>{hint}</TooltipContent>
    </Tooltip>
  )
}
