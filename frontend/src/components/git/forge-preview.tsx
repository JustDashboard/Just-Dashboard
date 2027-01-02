"use client"

import { useId, useState } from "react"
import { Tabs as TabsPrimitive } from "radix-ui"
import { ViewTabs } from "@/components/tabs"
import { CommentCard } from "@/components/git/github-review"
import { MERGE_LABEL } from "@/components/git/merge-pull-dialog"
import { ApiError, get, post, errorMessage } from "@/lib/api"
import { openWhenRead } from "@/lib/opening"
import { notify } from "@/lib/toast"
import { useReadSession } from "@/hooks/use-auth"
import { usePoll } from "@/hooks/use-poll"
import {
  checkForgeAccount,
  readForgeAccount,
  reviewChoice,
  type ForgeAccount,
  type ForgeChoice,
} from "@/components/git/forge-target"
import type { PreviewContext } from "@/components/git/preview-panel"
import { PreviewHeader } from "@/components/git/preview-header"
import { HistoryPaging } from "@/components/git/inspect-panels"
import { Field } from "@/components/form"
import { EmptyNote, ErrorState } from "@/components/state"
import { LoadingRows } from "@/components/loading"
import { Button } from "@/components/ui/button"
import { forgeFieldError, forgeRequestProblem } from "@/lib/git-request"
import { RequestDialog } from "@/components/git/request-dialog"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { FilterChip } from "@/components/chips"
import { DiffView } from "@/components/diff-view"
import { Modal } from "@/components/modal"
import { Select, SelectItem } from "@/components/ui/select"
import { MonoValue } from "@/components/wire/mono-value"

type AccountSetup = Pick<ForgeAccount, "kind" | "url" | "project"> & { token: string }

type Request = {
  number: number
  title: string
  body: string
  state: string
  head: string
  base: string
  sha: string
  url: string
  author: string
  draft: boolean
}

export function ForgePreview({ ctx, onClose }: { ctx: PreviewContext; onClose: () => void }) {
  const session = useReadSession()
  const [generation, setGeneration] = useState(0)
  const account = usePoll(
    (signal) => readForgeAccount(ctx.repoPath, signal),
    0,
    [ctx.repoPath, generation],
    { remember: false },
  )
  const a = account.loading || account.error ? undefined : account.data
  const [setup, setSetup] = useState<ForgeAccount>()
  const [creating, setCreating] = useState(false)
  const [number, setNumber] = useState<number | null>(null)
  const [state, setState] = useState("open")
  const [page, setPage] = useState(1)
  const list = usePoll(
    (signal) =>
      get<{ requests: Request[]; hasMore: boolean }>(
        "/git/forge/requests",
        { path: ctx.repoPath, expectedAccount: a?.revision, state, page },
        signal,
      ),
    60000,
    [ctx.repoPath, state, page, a?.revision, a?.kind, a?.url, a?.project, a?.login],
    { enabled: !!a?.configured, remember: !!a?.revision },
  )
  // A refresh of the same poll retains its last answer. After a change there
  // is no longer an account on which it is safe to open a form.
  const reloadAccount = () => {
    setSetup(undefined)
    setNumber(null)
    setCreating(false)
    setGeneration((n) => n + 1)
  }
  const changeAccount = async (target: ForgeAccount, settings?: AccountSetup) => {
    try {
      await checkForgeAccount(ctx.repoPath, target, session, "write")
      await post(settings ? "/git/forge/account" : "/git/forge/disconnect", settings ?? {}, {
        query: { path: ctx.repoPath, expectedAccount: target.revision },
        signal: session,
      })
    } catch (error) {
      if (error instanceof ApiError && error.code === "forge_account_changed") {
        reloadAccount()
        if (settings) notify.error("Could not save the account", error)
      }
      throw error
    }
    reloadAccount()
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PreviewHeader
        title={
          a?.configured
            ? `${a.kind === "gitlab" ? "GitLab" : "Gitea"} · ${a.project}`
            : "GitLab and Gitea"
        }
        mono={false}
        subtitle={
          a && (a.configured ? `Signed in as ${a.login}` : "Connect an account for this repository")
        }
        onClose={onClose}
      />
      <div className="min-h-0 flex-1 overflow-auto">
        {account.error && (
          <ErrorState
            what="this repository's account"
            error={account.error}
            onRetry={account.refresh}
            className="m-3"
          />
        )}
        {account.loading && !account.data && <LoadingRows className="p-3" rows={3} />}
        <div className="flex flex-wrap gap-2 p-3 pointer-coarse:gap-y-4">
          {ctx.canAdmin && a && (
            <Button
              size="xs"
              variant="outline"
              onClick={() =>
                openWhenRead(
                  () =>
                    checkForgeAccount(ctx.repoPath, a, session, "editor").catch((error) => {
                      if (error instanceof ApiError && error.code === "forge_account_changed")
                        reloadAccount()
                      throw error
                    }),
                  setSetup,
                )
              }
            >
              {a.configured ? "Change account" : "Connect account"}
            </Button>
          )}
          {ctx.canAdmin && a?.configured && (
            <Button
              size="xs"
              variant="ghost"
              onClick={() =>
                ctx.confirm({
                  title: "Disconnect @" + a.login + "?",
                  description: `Remove the saved token for ${a.project} on ${a.url} from ${ctx.repoPath}.`,
                  confirmLabel: "Disconnect",
                  restsOn: account,
                  action: () => changeAccount(a),
                })
              }
            >
              Disconnect
            </Button>
          )}
          {ctx.canControl && a?.configured && (
            <Button size="xs" variant="outline" onClick={() => setCreating(true)}>
              New request
            </Button>
          )}
        </div>
        {a && !a.configured && (
          <p className="px-3 pb-3 text-hint text-muted-foreground">
            {ctx.canAdmin
              ? "Connect a GitLab or Gitea token to read requests, comment, approve and merge. Git pushes continue to use the checkout owner's existing SSH keys or credential helper."
              : "An administrator can connect a GitLab or Gitea account here."}
          </p>
        )}
        {a?.configured &&
          (number ? (
            <ForgeRequest
              key={`${a.revision}:${a.kind}:${a.url}:${a.project}:${a.login}:${number}`}
              number={number}
              config={a}
              ctx={ctx}
              onBack={() => setNumber(null)}
            />
          ) : (
            <>
              <div className="flex flex-wrap gap-1 px-3 py-1.5 pointer-coarse:gap-y-4 pointer-coarse:py-2">
                {["open", "closed", "all"].map((v) => (
                  <FilterChip
                    key={v}
                    selected={state === v}
                    onClick={() => {
                      setState(v)
                      setPage(1)
                    }}
                  >
                    {v[0].toUpperCase() + v.slice(1)}
                  </FilterChip>
                ))}
              </div>
              {list.error && <ErrorState error={list.error} className="m-3" />}
              {list.loading && !list.data && <LoadingRows className="p-3" rows={3} />}
              <ul className="divide-y divide-hairline px-1.5">
                {list.data?.requests.map((r) => (
                  <li key={r.number}>
                    <button
                      type="button"
                      className="w-full space-y-1 rounded-lg px-1.5 py-2 text-left wrap-anywhere focus-ring-inset hover:bg-row-hover pointer-coarse:min-h-11"
                      onClick={() => setNumber(r.number)}
                    >
                      <span className="block text-xs">{r.title}</span>
                      <span className="block text-hint text-muted-foreground">
                        #{r.number} · {r.head} → {r.base} · {r.state}
                        {r.author && ` · ${r.author}`}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
              {list.data && (
                <>
                  {list.data.requests.length === 0 && (
                    <EmptyNote dense>No requests in this view.</EmptyNote>
                  )}
                  {/* Nothing to page through: the note has said so. */}
                  {(list.data.requests.length > 0 || page > 1) && (
                    <HistoryPaging
                      start={(page - 1) * 50}
                      count={list.data.requests.length}
                      hasMore={list.data.hasMore}
                      busy={list.loading}
                      onPrevious={() => setPage(page - 1)}
                      onNext={() => setPage(page + 1)}
                    />
                  )}
                </>
              )}
            </>
          ))}
      </div>
      {setup && ctx.canAdmin && (
        <ForgeSetup
          ctx={ctx}
          config={setup}
          onClose={() => setSetup(undefined)}
          onSave={(settings) => changeAccount(setup, settings)}
        />
      )}
      {creating && ctx.canControl && a?.configured && (
        <ForgeCreate
          ctx={ctx}
          config={a}
          onClose={() => setCreating(false)}
          onCreated={(r) => {
            setCreating(false)
            list.refresh()
            setNumber(r.number)
          }}
        />
      )}
    </div>
  )
}

function ForgeSetup({
  ctx,
  config,
  onClose,
  onSave,
}: {
  ctx: PreviewContext
  config: ForgeAccount
  onClose: () => void
  onSave: (settings: AccountSetup) => Promise<void>
}) {
  const form = useId()
  const [kind, setKind] = useState(config.configured ? config.kind : "gitlab")
  const [url, setURL] = useState(config.configured ? config.url : "https://gitlab.com")
  const [project, setProject] = useState(config.configured ? config.project : "")
  const [token, setToken] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<Error>()
  const ready = !!(token.trim() && project.trim() && url.trim())
  return (
    <Modal
      open
      onOpenChange={(o) => !o && !busy && onClose()}
      title="Connect GitLab or Gitea"
      footer={
        <>
          <Button variant="outline" disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button form={form} type="submit" disabled={busy || !ready} pending={busy}>
            Connect account
          </Button>
        </>
      }
      description="The token is encrypted on this server and scoped to this checkout and its Linux owner."
    >
      <form
        id={form}
        className="space-y-3"
        onSubmit={async (e) => {
          e.preventDefault()
          if (busy || !ready) return
          setBusy(true)
          setError(undefined)
          try {
            await onSave({ kind, url, project, token })
            setToken("")
          } catch (e) {
            setError(new Error(errorMessage(e)))
          } finally {
            setBusy(false)
          }
        }}
      >
        <p className="text-hint wrap-anywhere text-muted-foreground">
          The encrypted token is scoped to{" "}
          <span className="font-id text-foreground">{ctx.repoPath}</span> and its Linux owner.
        </p>
        <Field label="Provider">
          <Select
            value={kind}
            onValueChange={(next) => {
              setToken("")
              setKind(next)
            }}
            aria-label="Git provider"
          >
            <SelectItem value="gitlab">GitLab</SelectItem>
            <SelectItem value="gitea">Gitea</SelectItem>
          </Select>
        </Field>
        <Field label="Server URL">
          <Input
            aria-label="Provider server URL"
            value={url}
            onChange={(e) => {
              setToken("")
              setURL(e.target.value)
            }}
            placeholder="https://git.example.com"
          />
        </Field>
        <Field label="Project">
          <Input
            aria-label="Provider project"
            value={project}
            onChange={(e) => setProject(e.target.value)}
            placeholder="owner/repository"
          />
        </Field>
        <Field label="Access token">
          <Input
            aria-label="Provider access token"
            type="password"
            autoComplete="new-password"
            value={token}
            onChange={(e) => setToken(e.target.value)}
          />
        </Field>
        <p className="text-hint text-muted-foreground">
          {kind === "gitlab"
            ? "Use a token with api permission and access to the project."
            : "Use a token with repository and issue write permissions, plus user read permission."}{" "}
          Git clone and push keep using the existing Git credentials.
        </p>
        {error && <ErrorState error={error} />}
      </form>
    </Modal>
  )
}

function ForgeCreate({
  ctx,
  config,
  onClose,
  onCreated,
}: {
  ctx: PreviewContext
  config: ForgeAccount
  onClose: () => void
  onCreated: (r: Request) => void
}) {
  const [source, setSource] = useState(ctx.branch === "HEAD" ? "" : ctx.branch)
  const [target, setTarget] = useState(config.defaultBranch ?? "")
  const head = source.trim()
  const base = target.trim()
  const headError = forgeFieldError("head", head)
  const baseError = forgeFieldError("base", base)
  const problem =
    headError || baseError || forgeRequestProblem(config.kind, config.project, head, base)
  return (
    <RequestDialog
      open
      onClose={onClose}
      ready={!problem}
      onSubmit={async (values) => {
        if (problem) return
        onCreated(
          await post<Request>(
            "/git/forge/requests",
            { ...values, head, base },
            { query: { path: ctx.repoPath, expectedAccount: config.revision } },
          ),
        )
      }}
    >
      <p className="text-hint wrap-anywhere text-muted-foreground">
        Open on <span className="font-id text-foreground">{config.project}</span> as @{config.login}
        . Push the source branch first. This form uses the branches already on{" "}
        {config.kind === "gitlab" ? "GitLab" : "Gitea"}.
      </p>
      <Field label="Source branch" error={headError}>
        <Input
          aria-label="Request source branch"
          value={source}
          onChange={(e) => setSource(e.target.value)}
          required
        />
      </Field>
      <Field label="Target branch" error={baseError}>
        <Input
          aria-label="Request target branch"
          value={target}
          onChange={(e) => setTarget(e.target.value)}
          required
        />
      </Field>
      {!headError && !baseError && (
        <p role="status" className="text-hint wrap-anywhere text-muted-foreground">
          {problem ?? (
            <>
              {head} into {base}. The provider checks both branches when you open the request.
            </>
          )}
        </p>
      )}
    </RequestDialog>
  )
}

function ForgeRequest({
  ctx,
  config,
  number,
  onBack,
}: {
  ctx: PreviewContext
  config: ForgeAccount
  number: number
  onBack: () => void
}) {
  const query = { path: ctx.repoPath, expectedAccount: config.revision }
  // A checkout path and request number can refer to an entirely different
  // project after reconnecting. Older servers have no account revision.
  const request = usePoll(
    (signal) => get<Request>(`/git/forge/requests/${number}`, query, signal),
    0,
    [ctx.repoPath, config.revision, number],
    { remember: !!config.revision },
  )
  const [tab, setTab] = useState<"files" | "conversation">("files")
  const [filePage, setFilePage] = useState(1)
  const [conversationPage, setConversationPage] = useState(1)
  const [file, setFile] = useState<string | null>(null)
  const [choice, setChoice] = useState<ForgeChoice>({ action: "comment", sha: "" })
  const [method, setMethod] = useState<keyof typeof MERGE_LABEL>("merge")
  const [body, setBody] = useState("")
  const r = request.data
  const current = r ? reviewChoice(choice, r.sha) : choice
  if (current !== choice) {
    setChoice(current)
    setFile(null)
    setFilePage(1)
    setMethod("merge")
  }
  const { action } = current
  // GitLab approvals and merges do not post a comment. Never submit a
  // hidden draft with one of those actions or clear it on their success.
  const sendsComment = action !== "merge" && !(action === "approve" && config.kind === "gitlab")
  const provider = config.kind === "gitlab" ? "GitLab" : "Gitea"
  const decision =
    action === "merge"
      ? MERGE_LABEL[method]
      : action === "approve"
        ? "Approve"
        : action === "request_changes"
          ? "Request changes"
          : "Comment"
  const files = usePoll(
    (signal) =>
      get<{
        files: { path: string; previous?: string; diff: string; omitted: boolean }[]
        body?: string
        hasMore: boolean
      }>(`/git/forge/requests/${number}/files`, { ...query, head: r?.sha, page: filePage }, signal),
    0,
    [ctx.repoPath, config.revision, number, r?.sha, filePage],
    { enabled: !!r?.sha && tab === "files", remember: !!config.revision },
  )
  const conversation = usePoll(
    (signal) =>
      get<{
        comments: { id: number; body: string; author: string; at: string }[]
        hasMore: boolean
      }>(
        `/git/forge/requests/${number}/conversation`,
        { ...query, page: conversationPage },
        signal,
      ),
    0,
    [ctx.repoPath, config.revision, number, conversationPage],
    { enabled: tab === "conversation", remember: !!config.revision },
  )
  const selected = files.data?.files.find((f) => f.path === file)
  return (
    <div>
      <div className="flex flex-wrap gap-2 p-3 pointer-coarse:gap-y-4">
        <Button size="xs" variant="ghost" className="-ml-2" onClick={onBack}>
          Back to requests
        </Button>
        <Button
          size="xs"
          variant="ghost"
          onClick={() => {
            request.refresh()
            files.refresh()
            conversation.refresh()
          }}
        >
          Reload
        </Button>
        {r && (
          <Button size="xs" variant="ghost" asChild>
            <a href={r.url} target="_blank" rel="noreferrer">
              Open on {provider}
            </a>
          </Button>
        )}
      </div>
      {request.error && <ErrorState error={request.error} className="m-3" />}
      {request.loading && !request.data && <LoadingRows className="p-3" rows={3} />}
      {r && (
        <>
          <div className="space-y-2 px-3 pb-3 wrap-anywhere">
            <p className="text-sm font-medium">{r.title}</p>
            <p className="text-hint text-muted-foreground">
              #{number} · {r.head} → {r.base} · {r.state} ·{" "}
              <span className="font-mono">{r.sha.slice(0, 7)}</span>
            </p>
            <CommentCard
              provider={config.kind}
              author={r.author}
              action="opened this request"
              body={r.body}
              empty="No description."
            />
          </div>
          <ViewTabs
            label={`Views of #${number}`}
            value={tab}
            onValueChange={setTab}
            size="sm"
            className="px-2.5"
            views={[
              { key: "files", label: "Changed files" },
              { key: "conversation", label: "Conversation" },
            ]}
          >
            <TabsPrimitive.Content value={tab} className="focus-ring-inset pointer-coarse:pt-2">
              {tab === "files" ? (
                <>
                  {files.error && <ErrorState error={files.error} className="m-3" />}
                  {files.loading && !files.data && <LoadingRows className="p-3" rows={3} />}
                  {files.data &&
                    !files.loading &&
                    !files.error &&
                    !files.data.body &&
                    !files.data.files.length && (
                      <p className="p-3 text-hint text-muted-foreground">
                        No changed files on this page.
                      </p>
                    )}
                  {files.data?.body && <DiffView body={files.data.body} lineNumbers />}
                  <ul className="divide-y divide-hairline">
                    {files.data?.files.map((f) => (
                      <li key={f.path}>
                        <button
                          type="button"
                          className="w-full px-3 py-2 text-left font-id text-hint wrap-anywhere focus-ring-inset hover:bg-row-hover pointer-coarse:min-h-11"
                          aria-pressed={file === f.path}
                          onClick={() => setFile(file === f.path ? null : f.path)}
                        >
                          <MonoValue value={f.path} />
                        </button>
                      </li>
                    ))}
                  </ul>
                  {selected &&
                    (selected.omitted ? (
                      <p className="p-3 text-hint text-muted-foreground">
                        The provider omitted this file&apos;s text diff. Open it on the provider to
                        inspect it.
                      </p>
                    ) : (
                      <DiffView body={selected.diff} lineNumbers singleFile />
                    ))}
                  {files.data && config.kind === "gitlab" && (
                    <HistoryPaging
                      start={(filePage - 1) * 50}
                      count={files.data.files.length}
                      hasMore={files.data.hasMore}
                      busy={files.loading}
                      onPrevious={() => setFilePage(filePage - 1)}
                      onNext={() => setFilePage(filePage + 1)}
                    />
                  )}
                </>
              ) : (
                <>
                  {conversation.error && <ErrorState error={conversation.error} className="m-3" />}
                  {conversation.loading && !conversation.data && (
                    <LoadingRows className="p-3" rows={3} />
                  )}
                  {conversation.data &&
                    !conversation.error &&
                    !conversation.loading &&
                    !conversation.data.comments.length && (
                      <p className="p-3 text-hint text-muted-foreground">
                        No comments on this page.
                      </p>
                    )}
                  <ul className="space-y-2 p-3">
                    {conversation.data?.comments.map((c) => (
                      <li key={c.id}>
                        <CommentCard
                          provider={config.kind}
                          author={c.author}
                          action="commented"
                          at={c.at}
                          body={c.body}
                        />
                      </li>
                    ))}
                  </ul>
                  {conversation.data && (
                    <HistoryPaging
                      start={(conversationPage - 1) * 50}
                      count={conversation.data.comments.length}
                      hasMore={conversation.data.hasMore}
                      busy={conversation.loading}
                      onPrevious={() => setConversationPage(conversationPage - 1)}
                      onNext={() => setConversationPage(conversationPage + 1)}
                    />
                  )}
                </>
              )}
            </TabsPrimitive.Content>
          </ViewTabs>
          {ctx.canControl && ["open", "opened"].includes(r.state) && (
            <div className="space-y-3 p-3">
              <p className="text-hint wrap-anywhere text-muted-foreground">
                {provider} · {config.project} #{number} · as @{config.login}
              </p>
              <Field label="Request action">
                <Select
                  key={r.sha}
                  value={action}
                  placeholder="Choose an action"
                  onValueChange={(action) => setChoice({ action, sha: r.sha })}
                  aria-label="Provider request action"
                >
                  <SelectItem value="comment">Comment</SelectItem>
                  <SelectItem value="approve">Approve</SelectItem>
                  {config.kind === "gitea" && (
                    <SelectItem value="request_changes">Request changes</SelectItem>
                  )}
                  <SelectItem value="merge">Merge</SelectItem>
                </Select>
              </Field>
              {!action && (
                <p role="status" className="text-hint text-muted-foreground">
                  The request changed. Review commit {r.sha.slice(0, 7)} and choose an action again.
                </p>
              )}
              {action === "merge" ? (
                <Field label="Merge method">
                  <Select
                    value={method}
                    onValueChange={(v) => setMethod(v as keyof typeof MERGE_LABEL)}
                    aria-label="Provider merge method"
                  >
                    <SelectItem value="merge">{MERGE_LABEL.merge}</SelectItem>
                    <SelectItem value="squash">{MERGE_LABEL.squash}</SelectItem>
                    {config.kind === "gitea" && (
                      <SelectItem value="rebase">{MERGE_LABEL.rebase}</SelectItem>
                    )}
                  </Select>
                </Field>
              ) : !sendsComment ? (
                <p className="text-hint text-muted-foreground">
                  GitLab publishes approval on its own. Choose Comment to send a message.
                </p>
              ) : (
                <Field label="Comment">
                  <Textarea
                    aria-label="Provider comment"
                    value={body}
                    onChange={(e) => setBody(e.target.value)}
                    maxLength={60000}
                  />
                </Field>
              )}
              <Button
                size="sm"
                variant="outline"
                disabled={
                  !!ctx.busy ||
                  request.loading ||
                  !!request.error ||
                  !action ||
                  !r.sha ||
                  (action !== "comment" && tab === "files" && (files.loading || !!files.error)) ||
                  (["comment", "request_changes"].includes(action) && !body.trim()) ||
                  (action === "merge" && r.draft)
                }
                onClick={() =>
                  ctx.confirm({
                    title: `${action === "merge" ? "Merge" : "Publish review on"} #${number}?`,
                    description: (
                      <span className="block wrap-anywhere">
                        <span className="block font-medium">
                          {decision} · {r.title}
                        </span>
                        {provider} · {config.project} #{number} · as @{config.login}
                        <span className="block font-id">
                          {r.head} into {r.base}
                        </span>
                        <span className="block font-mono select-all">{r.sha}</span>
                      </span>
                    ),
                    confirmLabel: action === "merge" ? "Merge request" : "Publish review",
                    tone: "command",
                    restsOn: request,
                    action: async () => {
                      await ctx.run("Request updated", () =>
                        post(
                          `/git/forge/requests/${number}/action`,
                          {
                            action,
                            method,
                            body: sendsComment ? body : "",
                            sha: action === "comment" ? r.sha : current.sha,
                          },
                          { query },
                        ).then(() => ({ command: "Provider request", ok: true, output: "" })),
                      )
                      if (sendsComment) setBody("")
                      request.refresh()
                      conversation.refresh()
                    },
                  })
                }
              >
                {action === "merge" ? "Merge request" : "Publish review"}
              </Button>
            </div>
          )}
        </>
      )}
    </div>
  )
}
