"use client"

import { useId, useState, type ReactNode } from "react"
import { get, post } from "@/lib/api"
import { comparisonProblem, githubRequestPlan } from "@/lib/git-request"
import { notify } from "@/lib/toast"
import type { GitBranch, GitComparison, GitHubRepo, GitPullRequest, GitRemote } from "@/lib/types"
import { usePoll } from "@/hooks/use-poll"
import { Field, OptionList, OptionRow } from "@/components/form"
import { Modal } from "@/components/modal"
import { ErrorState } from "@/components/state"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Select, SelectItem } from "@/components/ui/select"
import { Textarea } from "@/components/ui/textarea"

export function RequestDialog({
  open,
  onClose,
  pushes = false,
  ready,
  onSubmit,
  children,
}: {
  open: boolean
  onClose: () => void
  pushes?: boolean
  ready: boolean
  onSubmit: (values: { title: string; body: string; draft: boolean }) => Promise<void>
  children: ReactNode
}) {
  const id = useId()
  const [title, setTitle] = useState("")
  const [body, setBody] = useState("")
  const [draft, setDraft] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<Error>()
  const allowed = ready && !!title.trim() && !busy
  const close = () => {
    if (busy) return
    setError(undefined)
    onClose()
  }
  const submit = async () => {
    if (!allowed) return
    setBusy(true)
    setError(undefined)
    try {
      await onSubmit({ title: title.trim(), body, draft })
      setTitle("")
      setBody("")
      setDraft(false)
      onClose()
    } catch (err) {
      setError(err as Error)
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal
      open={open}
      onOpenChange={(next) => !next && close()}
      title={pushes ? "New pull request" : "New request"}
      initialFocus="body"
      footer={
        <>
          <Button variant="ghost" onClick={close} disabled={busy}>
            Cancel
          </Button>
          <Button form={id} type="submit" disabled={!allowed} pending={busy}>
            {pushes ? "Push and open" : "Open request"}
          </Button>
        </>
      }
    >
      <form
        id={id}
        onSubmit={(event) => {
          event.preventDefault()
          void submit()
        }}
      >
        <fieldset disabled={busy} className="min-w-0 space-y-3">
          {children}
          {error && <ErrorState error={error} />}
          <Field label="Title">
            <Input
              aria-label={pushes ? undefined : "Request title"}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              maxLength={pushes ? undefined : 255}
              placeholder="What does this change?"
              required
            />
          </Field>
          <Field label="Description" hint="What a reviewer needs to know. Markdown works.">
            <Textarea
              aria-label={pushes ? undefined : "Request description"}
              rows={4}
              value={body}
              maxLength={pushes ? undefined : 60000}
              onChange={(e) => setBody(e.target.value)}
              className="text-body"
            />
          </Field>
          <OptionList>
            <OptionRow
              title="Open as a draft"
              hint={
                pushes ? "Nobody is asked to review it yet." : "Adds Draft: to the request title."
              }
              checked={draft}
              onCheckedChange={setDraft}
            />
          </OptionList>
        </fieldset>
      </form>
    </Modal>
  )
}

export function CreatePullDialog({
  open,
  onOpenChange,
  repoPath,
  branch,
  revision,
  login,
  onCreated,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  repoPath: string
  branch: string
  revision?: string
  login?: string
  onCreated: () => void
}) {
  const [chosen, setChosen] = useState<string>()
  const [round, setRound] = useState(0)
  const refresh = () => setRound((n) => n + 1)
  const query = { path: repoPath }
  // Re-read the remote, permissions and current checkout together. A request
  // is a push, even when gh ultimately refuses the pull request.
  const info = usePoll(
    async (signal) => {
      const [repo, branches, remotes] = await Promise.all([
        get<GitHubRepo>("/git/github/repo", query, signal),
        get<GitBranch[]>("/git/branches", query, signal),
        get<GitRemote[]>("/git/remotes", query, signal),
      ])
      return { repo, ...githubRequestPlan(repo, branches, remotes, branch, login) }
    },
    0,
    [open, repoPath, branch, revision, login, round],
    { enabled: open },
  )
  const plan = info.data
  const head = plan?.head
  const target = chosen ? plan?.targets.find((t) => t.name === chosen) : plan?.targets[0]
  // The full pair, including the recheck generation, scopes the result. Even
  // A → B → A must wait for A's new answer before enabling the push.
  const compare = usePoll(
    (signal) =>
      get<GitComparison>("/git/compare", { ...query, base: target?.ref, head: head?.ref }, signal),
    0,
    [plan, target],
    { enabled: !!(head && target && !plan?.problem) },
  )
  const result = compare.data
  const problem =
    plan?.problem ??
    (plan && !target
      ? "Choose an available target branch."
      : result && head && target
        ? comparisonProblem(result, head, target)
        : undefined)
  const failure = info.error ?? compare.error
  const ready = !!(target && head && result && !problem && !failure)
  return (
    <RequestDialog
      open={open}
      onClose={() => {
        setChosen(undefined)
        onOpenChange(false)
      }}
      pushes
      ready={ready}
      onSubmit={async (values) => {
        if (!ready || !target || !head) return
        const pr = await post<GitPullRequest>(
          "/git/github/pulls",
          { ...values, base: target.name, head: head.name, headOwner: plan?.headOwner },
          { query },
        )
        notify.success("Pull request opened", { description: pr.url })
        onCreated()
      }}
    >
      <div className="space-y-1 text-hint wrap-anywhere text-muted-foreground">
        <p>
          Push{" "}
          <span className="font-mono text-foreground">
            {plan?.source && plan.source + ":"}
            {branch || "detached HEAD"}
          </span>{" "}
          first, then open on {plan?.repo.nameWithOwner ?? "GitHub"}
          {login && " as @" + login}.
        </p>
      </div>
      <Field label="Merge into">
        <Select
          value={target?.name ?? ""}
          onValueChange={setChosen}
          disabled={!plan?.targets.length}
          className="w-full"
          placeholder={
            info.loading
              ? "Reading branches…"
              : plan?.targets.length
                ? "Choose a branch"
                : "No target branch"
          }
        >
          {plan?.targets.map((b) => (
            <SelectItem key={b.name} value={b.name}>
              {b.name}
              {b.name === plan.repo.defaultBranch ? " · default" : ""}
            </SelectItem>
          ))}
        </Select>
      </Field>
      {failure ? (
        <ErrorState error={failure} onRetry={refresh} retryable />
      ) : (
        <div
          role="status"
          className="flex min-h-6 flex-wrap items-center gap-2 text-hint wrap-anywhere text-muted-foreground"
        >
          {problem ? (
            <>
              <span className="min-w-0 flex-1">{problem}</span>
              <Button type="button" variant="outline" size="xs" onClick={refresh}>
                Check again
              </Button>
            </>
          ) : result && target ? (
            <span>
              Into <span className="font-mono text-foreground">{target.name}</span> · {result.ahead}{" "}
              commit{result.ahead === 1 ? "" : "s"} · {result.files} file
              {result.files === 1 ? "" : "s"}
            </span>
          ) : target ? (
            "Checking changes into " + target.name + "…"
          ) : (
            "Checking branches…"
          )}
        </div>
      )}
    </RequestDialog>
  )
}
