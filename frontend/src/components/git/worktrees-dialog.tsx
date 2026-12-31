"use client"

import { useState } from "react"
import Link from "@/components/link"
import { errorMessage, get, post } from "@/lib/api"
import { notify } from "@/lib/toast"
import type { GitRepo, GitWorktree } from "@/lib/types"
import { usePoll } from "@/hooks/use-poll"
import type { ConfirmRequest } from "@/components/confirm-dialog"
import { Modal } from "@/components/modal"
import { Field, FieldRow } from "@/components/form"
import { EmptyState, ErrorState, Notice } from "@/components/state"
import { LoadingRows } from "@/components/loading"
import { SourceBranch } from "@/components/git/glyphs"
import { Tag } from "@/components/tag"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Checkbox } from "@/components/ui/checkbox"
import { VerbMenu, type MenuVerb } from "@/components/verbs"
import { RepositoryEntry } from "@/components/git/repository-entry"
import { checkoutFromWorktree } from "@/components/git/remove-checkout"
import { MonoValue } from "@/components/wire/mono-value"

export function WorktreesDialog({
  checkouts,
  open,
  onOpenChange,
  repoPath,
  canControl,
  canDestruct,
  canTerminal,
  confirm,
  onChanged,
  onDelete,
}: {
  checkouts: GitRepo[]
  open: boolean
  onOpenChange: (open: boolean) => void
  repoPath: string
  canControl: boolean
  canDestruct: boolean
  canTerminal: boolean
  confirm: (request: ConfirmRequest) => void
  onChanged: () => void
  /** Deletes a worktree with whatever is uncommitted in it, after saying what that loses. */
  onDelete?: (tree: GitRepo) => void
}) {
  const [parent, setParent] = useState(repoPath.slice(0, repoPath.lastIndexOf("/")) || "/")
  const [name, setName] = useState("")
  const [branch, setBranch] = useState("")
  const [from, setFrom] = useState("HEAD")
  const [create, setCreate] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const trees = usePoll(
    (signal) => get<GitWorktree[]>("/git/worktrees", { path: repoPath }, signal),
    0,
    [repoPath],
    { enabled: open },
  )
  const add = async () => {
    setBusy(true)
    setError(undefined)
    try {
      await post(
        "/git/worktree",
        {
          parent: parent.trim(),
          name: name.trim(),
          branch: branch.trim(),
          from: from.trim(),
          create,
        },
        { query: { path: repoPath } },
      )
      notify.success("Worktree created")
      setName("")
      setBranch("")
      trees.refresh()
      onChanged()
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }
  const remove = (tree: GitWorktree) =>
    confirm({
      title: `Remove ${tree.branch || "detached worktree"}`,
      description: (
        <p>
          The checkout at <MonoValue value={tree.path} /> on{" "}
          <span className="font-id wrap-anywhere">{tree.branch || tree.head}</span> is removed. The
          branch and commits are kept. Git refuses if the checkout contains uncommitted work — use
          Delete for one whose changes you mean to throw away.
        </p>
      ),
      confirmLabel: "Remove worktree",
      action: async () => {
        await post("/git/worktree/remove", { path: tree.path }, { query: { path: repoPath } })
        trees.refresh()
        onChanged()
      },
    })
  return (
    <Modal
      open={open}
      onOpenChange={(next) => !busy && onOpenChange(next)}
      title="Worktrees"
      size="lg"
      footer={
        <Button variant="outline" disabled={busy} onClick={() => onOpenChange(false)}>
          Close
        </Button>
      }
    >
      <div className="space-y-4">
        {trees.error && <ErrorState error={trees.error} />}
        {trees.loading && !trees.data && <LoadingRows rows={3} />}
        {trees.data?.length === 0 && <EmptyState icon={SourceBranch} title="No worktrees" />}
        <ul className="divide-y divide-hairline">
          {trees.data?.map((tree) => {
            const checkout = checkouts.find((r) => r.path === tree.path)
            const dirty = checkout?.dirty
            const actions: MenuVerb[] = []
            if (tree.accessible && canTerminal)
              actions.push({
                key: "terminal",
                label: "Terminal",
                href: `/terminal?cwd=${encodeURIComponent(tree.path)}`,
                internal: true,
              })
            if (tree.accessible && canDestruct && !tree.main && !tree.current && !tree.locked) {
              actions.push({
                key: "remove",
                label: "Remove",
                danger: true,
                disabled: busy || dirty,
                reason: dirty
                  ? "Commit or stash changes before removing this worktree."
                  : undefined,
                run: () => remove(tree),
              })
              if (onDelete)
                actions.push({
                  key: "delete",
                  label: "Delete…",
                  danger: true,
                  disabled: busy,
                  run: () => {
                    onOpenChange(false)
                    onDelete(checkoutFromWorktree(repoPath, tree, dirty))
                  },
                })
            }
            const canOpen = tree.accessible && !tree.current
            return (
              <RepositoryEntry
                key={tree.path}
                name={tree.branch || "detached HEAD"}
                actions={
                  (canOpen || actions.length > 0) && (
                    <>
                      {canOpen && (
                        <Button size="xs" variant="outline" asChild>
                          <Link
                            href={`/git?repo=${encodeURIComponent(tree.path)}`}
                            onClick={() => onOpenChange(false)}
                          >
                            Open
                          </Link>
                        </Button>
                      )}
                      {actions.length > 0 && (
                        <VerbMenu label={`Actions for ${tree.path}`} verbs={actions} />
                      )}
                    </>
                  )
                }
              >
                <p className="font-id">{tree.path}</p>
                <div className="flex flex-wrap items-center gap-1.5 empty:hidden">
                  {tree.current && <Tag>current</Tag>}
                  {tree.main && <Tag>main checkout</Tag>}
                  {tree.locked && <Tag>locked</Tag>}
                  {dirty && <Tag tone="warning">uncommitted changes</Tag>}
                  {!tree.accessible && <Tag>outside roots or missing</Tag>}
                </div>
              </RepositoryEntry>
            )
          })}
        </ul>
        {canControl && (
          <form
            className="space-y-3 pt-2"
            onSubmit={(e) => {
              e.preventDefault()
              void add()
            }}
          >
            {error && (
              <Notice tone="danger" title="Could not create the worktree">
                {error}
              </Notice>
            )}
            <Field
              label="Parent folder"
              htmlFor="worktree-parent"
              hint="An existing directory within the configured Git roots."
            >
              <Input
                id="worktree-parent"
                value={parent}
                onChange={(e) => setParent(e.target.value)}
                required
                className="font-id"
              />
            </Field>
            <FieldRow>
              <Field label="Folder name" htmlFor="worktree-name">
                <Input
                  id="worktree-name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  required
                  placeholder="hotfix"
                  className="font-id"
                />
              </Field>
              <Field label="Branch" htmlFor="worktree-branch">
                <Input
                  id="worktree-branch"
                  value={branch}
                  onChange={(e) => setBranch(e.target.value)}
                  required
                  placeholder="fix/the-thing"
                  className="font-id"
                />
              </Field>
            </FieldRow>
            <label className="flex items-center gap-2 text-body pointer-coarse:min-h-11">
              <Checkbox
                checked={create}
                onCheckedChange={(checked) => setCreate(checked === true)}
              />
              Create a new branch
            </label>
            {create && (
              <Field label="Start from" htmlFor="worktree-from">
                <Input
                  id="worktree-from"
                  value={from}
                  onChange={(e) => setFrom(e.target.value)}
                  required
                  className="font-id"
                />
              </Field>
            )}
            <Button
              size="sm"
              type="submit"
              disabled={
                busy || !parent.trim() || !name.trim() || !branch.trim() || (create && !from.trim())
              }
              pending={busy}
            >
              Create worktree
            </Button>
          </form>
        )}
      </div>
    </Modal>
  )
}
