"use client"

import { useState } from "react"
import { useRouter } from "next/navigation"
import { get, post, errorMessage } from "@/lib/api"
import { usePoll } from "@/hooks/use-poll"
import type { GitResult } from "@/lib/types"
import type { PreviewContext } from "@/components/git/preview-panel"
import { RepositoryEntry } from "@/components/git/repository-entry"
import { VerbMenu, type MenuVerb } from "@/components/verbs"
import { PreviewHeader } from "@/components/git/preview-header"
import { Field } from "@/components/form"
import { EmptyNote, ErrorState } from "@/components/state"
import { LoadingRows } from "@/components/loading"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { FilterChip } from "@/components/chips"
import { DiffView } from "@/components/diff-view"
import { Select, SelectItem } from "@/components/ui/select"
import { MonoValue } from "@/components/wire/mono-value"

type Submodule = {
  name: string
  path: string
  url: string
  head?: string
  expected?: string
  initialized: boolean
  dirty: boolean
}
export function SubmodulePreview({ ctx, onClose }: { ctx: PreviewContext; onClose: () => void }) {
  const router = useRouter()
  const rows = usePoll(
    (signal) => get<Submodule[]>("/git/submodules", { path: ctx.repoPath }, signal),
    0,
    [ctx.repoPath],
  )
  const [path, setPath] = useState("")
  const [url, setURL] = useState("")
  const act = async (action: string, path: string, url?: string) => {
    try {
      await ctx.run("Submodule updated", () =>
        post<GitResult>(
          ["remove", "deinit"].includes(action) ? "/git/submodule/remove" : "/git/submodule",
          { action, path, url },
          { query: { path: ctx.repoPath } },
        ),
      )
    } finally {
      rows.refresh()
    }
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PreviewHeader
        title="Submodules"
        mono={false}
        subtitle="Repositories pinned inside this checkout"
        onClose={onClose}
      />
      <div className="min-h-0 flex-1 overflow-auto">
        {rows.error && <ErrorState error={rows.error} className="m-3" />}
        {rows.loading && !rows.data && <LoadingRows className="p-3" rows={3} />}
        {rows.data?.length === 0 && <EmptyNote dense>No submodules.</EmptyNote>}
        <ul className="divide-y divide-hairline">
          {rows.data?.map((r) => {
            const status = !r.initialized
              ? "Not initialized"
              : r.dirty
                ? "Uncommitted changes"
                : r.head === r.expected
                  ? "At the recorded commit"
                  : "Different from the recorded commit"
            const abs = `${ctx.repoPath.replace(/\/$/, "")}/${r.path}`
            const actions: MenuVerb[] = []
            if (ctx.canControl) {
              if (r.initialized)
                actions.push({
                  key: "update",
                  label: "Update to recorded commit",
                  disabled: !!ctx.busy || r.dirty,
                  run: () => void act("update", r.path).catch(() => undefined),
                })
              actions.push({
                key: "sync",
                label: "Sync URL",
                disabled: !!ctx.busy,
                run: () => void act("sync", r.path).catch(() => undefined),
              })
            }
            if (ctx.canDestruct) {
              for (const action of ["deinit", "remove"]) {
                const label = action === "deinit" ? "Deinitialize" : "Remove"
                actions.push({
                  key: action,
                  label,
                  danger: true,
                  disabled: !!ctx.busy || r.dirty || (action === "deinit" && !r.initialized),
                  reason: r.dirty ? "Commit or stash changes first." : undefined,
                  run: () =>
                    ctx.confirm({
                      title: `${label} submodule?`,
                      confirmLabel: label,
                      description: (
                        <div className="space-y-2">
                          <p className="font-id wrap-anywhere">
                            <MonoValue value={abs} />
                          </p>
                          <p>
                            {status}
                            {r.head && (
                              <>
                                {" · "}
                                <span className="font-mono">{r.head.slice(0, 7)}</span>
                              </>
                            )}
                          </p>
                          <p>
                            {action === "deinit"
                              ? "Remove this clean working copy, retaining its Git data and registration for initialization later."
                              : "Stage removal of the submodule and its registration. Its Git data remains available for recovery."}
                          </p>
                        </div>
                      ),
                      action: () => act(action, r.path),
                    }),
                })
              }
            }
            return (
              <RepositoryEntry
                key={r.path}
                name={r.path}
                className="px-3"
                actions={
                  (r.initialized || actions.length > 0) && (
                    <>
                      {r.initialized ? (
                        <Button
                          size="xs"
                          variant="outline"
                          onClick={() => router.push(`/git?repo=${encodeURIComponent(abs)}`)}
                        >
                          Open in Git
                        </Button>
                      ) : (
                        ctx.canControl && (
                          <Button
                            size="xs"
                            variant="outline"
                            disabled={!!ctx.busy || r.dirty}
                            onClick={() => void act("update", r.path).catch(() => undefined)}
                          >
                            Initialize
                          </Button>
                        )
                      )}
                      {actions.length > 0 && (
                        <VerbMenu label={`Actions for ${r.path}`} verbs={actions} />
                      )}
                    </>
                  )
                }
              >
                <p>{r.url}</p>
                <p>
                  {status}
                  {r.head && (
                    <>
                      {" · "}
                      <span className="font-mono">{r.head.slice(0, 7)}</span>
                    </>
                  )}
                </p>
              </RepositoryEntry>
            )
          })}
        </ul>
        {ctx.canControl && (
          <form
            className="space-y-3 p-3"
            onSubmit={(e) => {
              e.preventDefault()
              void act("add", path, url).catch(() => undefined)
            }}
          >
            <Field label="Repository URL">
              <Input
                aria-label="Submodule URL"
                value={url}
                onChange={(e) => setURL(e.target.value)}
                placeholder="https://github.com/owner/library.git"
              />
            </Field>
            <Field label="Directory inside this repository">
              <Input
                aria-label="Submodule directory"
                value={path}
                onChange={(e) => setPath(e.target.value)}
                placeholder="vendor/library"
              />
            </Field>
            <Button
              type="submit"
              size="sm"
              variant="outline"
              disabled={!!ctx.busy || !url.trim() || !path.trim()}
            >
              Add submodule
            </Button>
          </form>
        )}
      </div>
    </div>
  )
}

export function LFSPreview({ ctx, onClose }: { ctx: PreviewContext; onClose: () => void }) {
  const data = usePoll(
    (signal) =>
      get<{
        available: boolean
        version?: string
        status?: string
        files?: string
        patterns?: string
      }>("/git/lfs", { path: ctx.repoPath }, signal),
    0,
    [ctx.repoPath],
  )
  const [pattern, setPattern] = useState("")
  const act = async (action: string) => {
    try {
      await ctx.run("Git LFS updated", () =>
        post<GitResult>("/git/lfs", { action, pattern }, { query: { path: ctx.repoPath } }),
      )
      data.refresh()
    } catch {
      data.refresh()
    }
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PreviewHeader
        title="Git LFS"
        mono={false}
        subtitle={data.data?.version || "Large file storage"}
        onClose={onClose}
      />
      <div className="min-h-0 flex-1 space-y-3 overflow-auto p-3">
        {data.error && <ErrorState error={data.error} />}
        {data.loading && !data.data && <LoadingRows rows={3} />}
        {data.data && !data.data.available && (
          <p className="text-hint text-muted-foreground">
            Git LFS is not installed in this runtime. Install git-lfs to manage large files here.
          </p>
        )}
        {data.data?.available && (
          <>
            {ctx.canControl && ctx.canWrite && (
              <div className="flex flex-wrap items-center gap-3">
                <Button
                  size="xs"
                  variant="outline"
                  disabled={!!ctx.busy}
                  onClick={() => void act("install")}
                >
                  Enable for this repository
                </Button>
              </div>
            )}
            {ctx.canControl && ctx.canWrite && (
              <div className="flex flex-wrap items-center gap-3">
                <Button
                  size="xs"
                  variant="outline"
                  disabled={!!ctx.busy}
                  onClick={() => void act("fetch")}
                >
                  Fetch objects
                </Button>
                <Button
                  size="xs"
                  variant="outline"
                  disabled={!!ctx.busy}
                  onClick={() => void act("pull")}
                >
                  Download working files
                </Button>
              </div>
            )}
            <div className="space-y-1">
              <p className="eyebrow">Status</p>
              <pre className="overflow-auto font-mono text-hint">
                {data.data.status || "No pending LFS changes."}
              </pre>
            </div>
            <div className="space-y-1">
              <p className="eyebrow">Tracked patterns</p>
              <pre className="overflow-auto font-mono text-hint">
                {data.data.patterns || "No patterns."}
              </pre>
            </div>
            <div className="space-y-1">
              <p className="eyebrow">Files</p>
              <pre className="overflow-auto font-mono text-hint">
                {data.data.files || "No LFS files."}
              </pre>
            </div>
            {ctx.canControl && ctx.canWrite && (
              <div className="space-y-3 pt-2">
                <Field label="File pattern">
                  <Input
                    aria-label="LFS file pattern"
                    value={pattern}
                    onChange={(e) => setPattern(e.target.value)}
                    placeholder="*.psd"
                  />
                </Field>
                <p className="text-hint text-muted-foreground">
                  Tracking changes .gitattributes. Stage it with your files in Changes; existing
                  commits are left as they are.
                </p>
                <div className="flex flex-wrap gap-3">
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={!!ctx.busy || !pattern.trim()}
                    onClick={() => void act("track")}
                  >
                    Track pattern
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={!!ctx.busy || !pattern.trim()}
                    onClick={() => void act("untrack")}
                  >
                    Stop tracking pattern
                  </Button>
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  )
}

export function PatchPreview({ ctx, onClose }: { ctx: PreviewContext; onClose: () => void }) {
  const [tab, setTab] = useState("export")
  const [mode, setMode] = useState("staged")
  const [ref, setRef] = useState("HEAD")
  const [body, setBody] = useState("")
  const [prepared, setPrepared] = useState("")
  const [staged, setStaged] = useState(true)
  const [check, setCheck] = useState<{ version: string; summary: string; files: string[] }>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<Error>()
  const run = async (fn: () => Promise<void>) => {
    setBusy(true)
    setError(undefined)
    try {
      await fn()
    } catch (e) {
      setError(new Error(errorMessage(e)))
    } finally {
      setBusy(false)
    }
  }
  const download = () => {
    const url = URL.createObjectURL(new Blob([prepared], { type: "text/x-patch" }))
    const a = document.createElement("a")
    a.href = url
    a.download = "changes.patch"
    a.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PreviewHeader
        title="Patch exchange"
        mono={false}
        subtitle={ctx.repoPath}
        onClose={onClose}
      />
      <div className="min-h-0 flex-1 space-y-3 overflow-auto p-3">
        <div className="flex min-h-11 flex-wrap items-center gap-2">
          {["export", ...(ctx.canControl && ctx.canWrite ? ["import"] : [])].map((value) => (
            <FilterChip
              key={value}
              selected={value === tab}
              disabled={busy}
              onClick={() => {
                if (tab === value) return
                setTab(value)
                setCheck(undefined)
                setError(undefined)
              }}
            >
              {value === "export" ? "Export" : "Import"}
            </FilterChip>
          ))}
        </div>
        {error && <ErrorState error={error} />}
        {tab === "export" ? (
          <>
            <Field label="Changes to export">
              <Select
                value={mode}
                disabled={busy}
                onValueChange={(value) => {
                  setMode(value)
                  setPrepared("")
                }}
                aria-label="Patch source"
              >
                <SelectItem value="staged">Staged changes</SelectItem>
                <SelectItem value="working">Unstaged tracked changes</SelectItem>
                <SelectItem value="commit">One commit</SelectItem>
              </Select>
            </Field>
            {mode !== "commit" && (
              <p className="text-hint text-muted-foreground">
                {mode === "working"
                  ? "Only unstaged changes to tracked files. Stage new files and choose Staged changes to include them."
                  : "Only the staged changes in this checkout are included."}
              </p>
            )}
            {mode === "commit" && (
              <Field label="Commit">
                <Input
                  aria-label="Patch commit"
                  value={ref}
                  disabled={busy}
                  onChange={(e) => {
                    setRef(e.target.value)
                    setPrepared("")
                  }}
                />
              </Field>
            )}
            <Button
              size="sm"
              variant="outline"
              disabled={busy || (mode === "commit" && !ref.trim())}
              onClick={() =>
                void run(async () => {
                  setPrepared("")
                  const patch = await get<{ body: string }>("/git/patch/export", {
                    path: ctx.repoPath,
                    mode,
                    ref,
                  })
                  setPrepared(patch.body)
                  if (!patch.body) throw new Error("No changes to export.")
                })
              }
            >
              Prepare patch
            </Button>
            {prepared && (
              <>
                <Button size="sm" variant="outline" onClick={download}>
                  Download patch
                </Button>
                <DiffView body={prepared} lineNumbers />
              </>
            )}
          </>
        ) : (
          <>
            <Field label="Patch file">
              <Input
                type="file"
                aria-label="Import patch file"
                disabled={busy}
                accept=".patch,.diff,text/plain,text/x-patch"
                onChange={(e) => {
                  const file = e.target.files?.[0]
                  if (!file) return
                  void run(async () => {
                    if (file.size > 2 * 1024 * 1024)
                      throw new Error("Choose a patch smaller than 2 MiB.")
                    setBody(await file.text())
                    setCheck(undefined)
                  })
                }}
              />
            </Field>
            <Field label="Patch content">
              <Textarea
                aria-label="Patch content"
                disabled={busy}
                value={body}
                onChange={(e) => {
                  setBody(e.target.value)
                  setCheck(undefined)
                }}
                className="font-mono"
                rows={8}
              />
            </Field>
            <label className="flex items-center gap-2 text-xs">
              <Checkbox
                disabled={busy}
                checked={staged}
                onCheckedChange={(checked) => {
                  setStaged(checked === true)
                  setCheck(undefined)
                }}
              />
              Stage imported changes
            </label>
            <p className="text-hint text-muted-foreground">
              Commit or stash existing changes first. Patches apply to this checkout, with a 2 MiB
              limit.
            </p>
            <Button
              size="sm"
              variant="outline"
              disabled={busy || !!ctx.busy || !body}
              onClick={() =>
                void run(async () =>
                  setCheck(
                    await post(
                      "/git/patch/check",
                      { body, staged },
                      { query: { path: ctx.repoPath } },
                    ),
                  ),
                )
              }
            >
              Check patch
            </Button>
            {check && (
              <>
                <pre className="overflow-auto font-mono text-hint">{check.summary}</pre>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy || !!ctx.busy}
                  onClick={() =>
                    ctx.confirm({
                      title: "Apply this patch?",
                      description: (
                        <p className="wrap-anywhere">
                          Change {check.files.length} {check.files.length === 1 ? "file" : "files"}{" "}
                          in <span className="font-id">{ctx.repoPath}</span>
                          {staged ? " and stage the result" : ""}.
                        </p>
                      ),
                      confirmLabel: "Apply patch",
                      action: async () => {
                        await ctx.run("Patch applied", () =>
                          post<GitResult>(
                            "/git/patch/import",
                            { body, staged, version: check.version },
                            { query: { path: ctx.repoPath } },
                          ),
                        )
                        setCheck(undefined)
                        setBody("")
                        setPrepared("")
                      },
                    })
                  }
                >
                  Apply patch
                </Button>
              </>
            )}
          </>
        )}
      </div>
    </div>
  )
}
