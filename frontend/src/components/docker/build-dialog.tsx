"use client"

import { useEffect, useState } from "react"
import { Wrench } from "@/components/icons"
import { notify } from "@/lib/toast"
import { get } from "@/lib/api"
import type { GitRepo } from "@/lib/types"
import { RunConsole, useRunConsole } from "@/components/docker/run-console"
import { Field } from "@/components/form"
import { tagError } from "./images"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Switch } from "@/components/ui/switch"

import { Modal } from "@/components/modal"

/**
 * Building an image from a directory on this server.
 *
 * This is where the git panel and Docker stop being two products. A repository
 * the dashboard already clones and pulls is a build context; without this, the
 * workflow is "pull it here, then open a shell and type docker build" — two
 * tools for one thought, and the reason people keep a terminal open next to
 * the dashboard.
 *
 * The repository list is offered as suggestions rather than as the only
 * choice: plenty of build contexts are directories that are not checkouts, and
 * the server checks the path against its configured roots either way.
 */
export function BuildDialog({
  open,
  onOpenChange,
  onBuilt,
  initialDir,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  onBuilt?: () => void
  initialDir?: string
}) {
  const [dir, setDir] = useState(initialDir ?? "")
  const [tag, setTag] = useState("")
  const [dockerfile, setDockerfile] = useState("")
  const [noCache, setNoCache] = useState(false)
  const [pull, setPull] = useState(true)
  const [repos, setRepos] = useState<GitRepo[]>([])
  const runner = useRunConsole()

  useEffect(() => {
    if (!open) return
    const controller = new AbortController()
    get<{ available: boolean; repos: GitRepo[] }>("/git/", undefined, controller.signal)
      .then((res) => setRepos(res.repos ?? []))
      .catch(() => undefined)
    return () => controller.abort()
  }, [open])

  const invalid = tagError(tag)
  const build = async () => {
    if (runner.running || !dir.trim() || !tag.trim() || invalid) return
    const code = await runner.run("/docker/images/build", {
      dir,
      tag,
      dockerfile: dockerfile.trim() || undefined,
      noCache: noCache ? "true" : undefined,
      pull: pull ? "true" : undefined,
    })
    if (code === 0) {
      notify.success(`${tag} built`)
      onBuilt?.()
    } else {
      notify.error("The build failed", "The output above says where.")
    }
  }

  return (
    <Modal
      open={open}
      onOpenChange={(next) => {
        // A build takes minutes and its output is only here; closing the
        // dialog mid-run would abandon it with nowhere to read the result.
        if (runner.running || next) return
        runner.reset()
        onOpenChange(false)
      }}
      size="lg"
      title="Build an image"
      description="Runs a build from a directory on this server, with the same builder the command line
            uses. Nothing is started — you get an image you can then run."
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={runner.running}>
            Close
          </Button>
          <Button
            onClick={build}
            disabled={runner.running || !dir.trim() || !tag.trim() || Boolean(invalid)}
            pending={runner.running}
          >
            <Wrench className="size-4" />
            Build
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <Field
          label="Directory"
          htmlFor="build-dir"
          hint="Choose a known repository or enter a directory on this server. The build sees the entire directory. Exclude large folders like node_modules with .dockerignore."
        >
          <Input
            id="build-dir"
            value={dir}
            spellCheck={false}
            disabled={runner.running}
            list="build-repos"
            className="font-mono text-xs"
            placeholder="/srv/my-app"
            onChange={(e) => setDir(e.target.value)}
          />
          <datalist id="build-repos">
            {repos.map((r) => (
              <option key={r.path} value={r.path}>
                {r.name} · {r.branch}
              </option>
            ))}
          </datalist>
        </Field>

        <div className="grid gap-3 @md/overlay:grid-cols-2">
          <Field label="Name the result" htmlFor="build-tag" error={invalid}>
            <Input
              id="build-tag"
              value={tag}
              spellCheck={false}
              disabled={runner.running}
              className="font-mono text-xs"
              placeholder="my-app:latest"
              onChange={(e) => setTag(e.target.value)}
            />
          </Field>
          <Field label="Dockerfile" htmlFor="build-file">
            <Input
              id="build-file"
              value={dockerfile}
              spellCheck={false}
              disabled={runner.running}
              className="font-mono text-xs"
              placeholder="Dockerfile"
              onChange={(e) => setDockerfile(e.target.value)}
            />
          </Field>
        </div>

        <div className="flex flex-wrap gap-4 pointer-coarse:gap-y-0">
          <label className="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground pointer-coarse:min-h-11">
            <Switch
              disabled={runner.running}
              checked={pull}
              onCheckedChange={setPull}
              aria-label="Pull base images"
            />
            Fetch newer base images first
          </label>
          <label className="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground pointer-coarse:min-h-11">
            <Switch
              disabled={runner.running}
              checked={noCache}
              onCheckedChange={setNoCache}
              aria-label="Ignore the cache"
            />
            Ignore the build cache
          </label>
        </div>
      </div>

      <RunConsole
        lines={runner.lines}
        state={runner.state}
        exitCode={runner.exitCode}
        title={`build · ${tag || "image"}`}
        onDismiss={runner.reset}
      />
    </Modal>
  )
}
