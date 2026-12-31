"use client"

import { useMemo, useState } from "react"
import { CloudDownload, GitHubMark } from "@/components/icons"
import { errorMessage, get, post } from "@/lib/api"
import { notify } from "@/lib/toast"
import { relativeTime } from "@/lib/format"
import { cn } from "@/lib/utils"
import type { GitHubRepoSummary, GitHubStatus, GitResult } from "@/lib/types"
import { usePoll } from "@/hooks/use-poll"
import { Modal } from "@/components/modal"
import { Disclosure, Field, FieldRow, FormNote } from "@/components/form"
import { Textarea } from "@/components/ui/textarea"
import { SearchInput } from "@/components/search-input"
import { EmptyNote, ErrorState, Notice } from "@/components/state"
import { Spinner } from "@/components/loading"
import { rowChosen } from "@/components/row-list"
import { Tag } from "@/components/tag"
import { ViewTabs } from "@/components/tabs"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { CloneDestination } from "@/components/git/clone-destination"
import { cloneFolderProblem } from "@/components/github/list-model"
import { MonoValue } from "@/components/wire/mono-value"

type Mode = "clone" | "init"

/**
 * Getting a repository onto this server.
 *
 * The list page can only show what is already checked out, and until this
 * existed the way to add something was a shell. A clone lands in one of the
 * configured roots — that is the boundary the page works inside, and a
 * checkout outside it would be one the page could then not operate on — and
 * with a GitHub account signed in the repository is picked from a list rather
 * than transcribed. The second tab starts an empty repository in a folder
 * that already exists, for a project that began on this server.
 */
type CloneDialogProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  github?: GitHubStatus
  /** The new repository's path. */
  onDone: (path: string) => void
}

export function CloneDialog(props: CloneDialogProps) {
  // A fresh body per opening: a failed attempt's error and a half-typed URL
  // do not come back the next time the dialog opens.
  return <CloneDialogBody key={String(props.open)} {...props} />
}

function CloneDialogBody({ open, onOpenChange, github, onDone }: CloneDialogProps) {
  const [mode, setMode] = useState<Mode>("clone")
  const [url, setUrl] = useState("")
  const [parent, setParent] = useState("")
  const [name, setName] = useState("")
  const [dir, setDir] = useState("")
  const [query, setQuery] = useState("")
  const [branch, setBranch] = useState("")
  const [depth, setDepth] = useState("")
  const [sparse, setSparse] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()

  const roots = usePoll(
    (signal) => get<{ roots: string[] }>("/git/roots", undefined, signal),
    0,
    [],
    { enabled: open },
  )
  const signedIn = Boolean(github?.available && github.account?.loggedIn)
  const repos = usePoll(
    (signal) => get<GitHubRepoSummary[]>("/git/github/repos", { limit: 200 }, signal),
    0,
    [],
    { enabled: open && signedIn && mode === "clone" },
  )

  // The first root is the destination until another is chosen.
  const rootList = roots.data?.roots ?? []
  const destination = parent || rootList[0] || ""

  // The directory name follows the URL until it is typed over.
  const suggested = useMemo(() => nameFromUrl(url), [url])
  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase()
    const list = repos.data ?? []
    if (!needle) return list.slice(0, 30)
    return list
      .filter(
        (r) =>
          r.nameWithOwner.toLowerCase().includes(needle) ||
          (r.description ?? "").toLowerCase().includes(needle),
      )
      .slice(0, 30)
  }, [repos.data, query])

  const clone = async () => {
    setBusy(true)
    setError(undefined)
    try {
      const res = await post<{ path: string; result: GitResult }>("/git/clone", {
        url: url.trim(),
        parent: destination,
        name: name.trim() || undefined,
        branch: branch.trim() || undefined,
        depth: depth ? Number(depth) : undefined,
        sparse: sparse
          .split("\n")
          .map((line) => line.trim())
          .filter(Boolean),
      })
      notify.success("Cloned", { description: res.path })
      onDone(res.path)
      onOpenChange(false)
      setUrl("")
      setName("")
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  const init = async () => {
    setBusy(true)
    setError(undefined)
    try {
      await post<GitResult>("/git/init", { path: dir.trim() })
      notify.success("Repository initialised", { description: dir.trim() })
      onDone(dir.trim())
      onOpenChange(false)
      setDir("")
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  const validDepth =
    depth === "" ||
    (Number.isInteger(Number(depth)) && Number(depth) >= 1 && Number(depth) <= 100000)
  const folder = name.trim() || suggested
  const problem = folder ? cloneFolderProblem(folder) : undefined
  const canClone =
    url.trim().length > 0 && destination.length > 0 && !problem && validDepth && !busy
  const canInit = rootList.length > 0 && dir.trim().startsWith("/") && !busy

  return (
    <Modal
      open={open}
      onOpenChange={(next) => !busy && onOpenChange(next)}
      title="Add a repository"
      size="md"
      progress={
        busy && { label: mode === "clone" ? "Cloning repository…" : "Initialising repository…" }
      }
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
            Cancel
          </Button>
          {mode === "clone" ? (
            <Button onClick={clone} disabled={!canClone} pending={busy}>
              <CloudDownload className="size-4" />
              Clone
            </Button>
          ) : (
            <Button onClick={init} disabled={!canInit} pending={busy}>
              Initialise
            </Button>
          )}
        </>
      }
    >
      <div className="space-y-3">
        <ViewTabs
          mode="buttons"
          size="sm"
          label="Repository source"
          className="-mx-0.5 -mt-1"
          value={mode}
          onValueChange={(next) => {
            if (!busy) {
              setError(undefined)
              setMode(next)
            }
          }}
          views={[
            { key: "clone", label: "Clone from a URL" },
            { key: "init", label: "Start an empty one" },
          ]}
        />

        {roots.error && <ErrorState error={roots.error} onRetry={roots.refresh} retryable />}
        {roots.data && !rootList.length && (
          <Notice tone="warning" title="No Local Git roots">
            An administrator can set JD_GIT_ROOTS to an existing folder on the server.
          </Notice>
        )}
        {error && (
          <Notice title={mode === "clone" ? "The clone failed" : "git refused"} tone="danger">
            <span className="break-words whitespace-pre-wrap">{error}</span>
          </Notice>
        )}

        {mode === "clone" ? (
          <>
            {signedIn && (
              <div className="space-y-1.5">
                <div className="flex items-center gap-2">
                  <GitHubMark className="size-3.5 shrink-0 text-muted-foreground" />
                  <span className="text-body font-medium">Your repositories</span>
                  {repos.loading && !repos.data && <Spinner className="size-3.5" />}
                </div>
                <SearchInput
                  dense
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Filter by name…"
                  aria-label="Filter repositories"
                  clearable
                  clearLabel="Clear the repository filter"
                  stopEscape
                  containerClassName="w-full sm:w-full"
                />
                {repos.error && <FormNote tone="warning">{errorMessage(repos.error)}</FormNote>}
                {repos.data && (
                  <ul className="max-h-40 divide-y divide-hairline overflow-y-auto rounded-lg border border-transparent bg-row-hover p-1">
                    {visible.map((r) => (
                      <li key={r.nameWithOwner}>
                        <button
                          type="button"
                          onClick={() => {
                            setUrl(r.cloneUrl)
                            setName(r.name)
                          }}
                          className={cn(
                            "flex w-full min-w-0 items-center gap-2 rounded-lg px-2 py-1.5 text-left focus-ring-inset transition-colors hover:bg-row-hover pointer-coarse:min-h-11",
                            url === r.cloneUrl && rowChosen,
                          )}
                        >
                          <span className="min-w-0 flex-1">
                            <span className="block truncate font-id text-body">
                              {r.nameWithOwner}
                            </span>
                            {r.description && (
                              <span className="block truncate text-hint text-muted-foreground">
                                {r.description}
                              </span>
                            )}
                          </span>
                          {r.private && <Tag>private</Tag>}
                          {r.pushedAt && (
                            <span className="shrink-0 text-hint text-muted-foreground">
                              {relativeTime(r.pushedAt)}
                            </span>
                          )}
                        </button>
                      </li>
                    ))}
                    {visible.length === 0 && (
                      <EmptyNote
                        as="li"
                        dense
                        action={{ label: "Clear the search", onClick: () => setQuery("") }}
                      >
                        Nothing matches “{query}”.
                      </EmptyNote>
                    )}
                  </ul>
                )}
              </div>
            )}
            <Field
              label="Repository URL"
              htmlFor="clone-url"
              hint={
                <span className="wrap-anywhere">
                  For example, <span className="font-id">https://github.com/owner/repo.git</span>.
                  SSH and git@host addresses work too. Private HTTPS repositories need GitHub
                  sign-in.
                </span>
              }
            >
              <Input
                id="clone-url"
                autoComplete="off"
                spellCheck={false}
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                className="font-id"
              />
            </Field>
            <CloneDestination
              roots={roots.data?.roots}
              parent={destination}
              onParent={setParent}
              name={name}
              onName={setName}
              problem={problem}
              suggested={suggested}
              disabled={busy}
            />
            <Disclosure
              summary="Clone options"
              facts="Choose a branch, limit history or check out selected folders."
            >
              <div className="space-y-3">
                <FieldRow>
                  <Field
                    label="Branch or tag"
                    htmlFor="clone-branch"
                    hint="Leave empty for the remote’s default branch."
                  >
                    <Input
                      id="clone-branch"
                      value={branch}
                      onChange={(e) => setBranch(e.target.value)}
                      placeholder="main"
                      className="font-id"
                    />
                  </Field>
                  <Field
                    label="History depth"
                    htmlFor="clone-depth"
                    hint="Leave empty for full history. A shallow clone initially fetches one branch."
                    error={!validDepth ? "Enter a whole number from 1 to 100000." : undefined}
                  >
                    <Input
                      id="clone-depth"
                      type="number"
                      min={1}
                      max={100000}
                      value={depth}
                      onChange={(e) => setDepth(e.target.value)}
                      placeholder="Full history"
                    />
                  </Field>
                </FieldRow>
                <Field
                  label="Sparse folders"
                  htmlFor="clone-sparse"
                  hint="Optional: one repository-relative folder per line. Root files are included too."
                >
                  <Textarea
                    id="clone-sparse"
                    rows={3}
                    value={sparse}
                    onChange={(e) => setSparse(e.target.value)}
                    placeholder={"src\npackages/shared"}
                    className="font-mono"
                  />
                </Field>
              </div>
            </Disclosure>
            {destination && !problem && (
              <FormNote>
                Lands at{" "}
                <span className="font-id wrap-anywhere text-foreground">
                  {destination.replace(/\/+$/, "")}/{folder || "…"}
                </span>
                , owned by the account that owns {destination}.
              </FormNote>
            )}
          </>
        ) : (
          <>
            <Field
              label="Folder"
              htmlFor="init-dir"
              hint={
                <span className="wrap-anywhere">
                  Use an existing folder that is not a repository yet.
                  {rootList.length > 0 && (
                    <>
                      {" "}
                      Allowed roots · <span className="font-id">{rootList.join(", ")}</span>
                    </>
                  )}
                </span>
              }
            >
              <Input
                id="init-dir"
                autoComplete="off"
                spellCheck={false}
                value={dir}
                onChange={(e) => setDir(e.target.value)}
                placeholder={rootList[0] ? `${rootList[0]}/my-project` : "/srv/my-project"}
                className="font-id"
              />
            </Field>
            {dir.trim() && (
              <FormNote>
                Initialise <MonoValue value={dir.trim()} className="text-foreground" /> on branch{" "}
                <span className="font-id">main</span>.
              </FormNote>
            )}
          </>
        )}
      </div>
    </Modal>
  )
}

/** What git would call a clone of this URL: the last path element, without .git. */
function nameFromUrl(url: string): string {
  const trimmed = url
    .trim()
    .replace(/\/+$/, "")
    .replace(/\.git$/, "")
  const i = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf(":"))
  return i >= 0 ? trimmed.slice(i + 1) : trimmed
}
