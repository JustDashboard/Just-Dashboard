"use client"

import { PromptDialog } from "@/components/prompt-dialog"
import type { GitRun } from "@/components/git/run"
import { post } from "@/lib/api"
import type { GitResult } from "@/lib/types"

/** History and an open commit act on the exact revision they displayed. */
export function CommitPrompt({
  kind,
  sha,
  short = sha.slice(0, 7),
  repoPath,
  run,
  onClose,
}: {
  kind: "branch" | "tag"
  sha: string
  short?: string
  repoPath: string
  run: GitRun
  onClose: () => void
}) {
  const branch = kind === "branch"
  return (
    <PromptDialog
      refusal="git refused"
      mono
      open
      onOpenChange={(open) => !open && onClose()}
      title={branch ? "Branch from this commit" : "Tag this commit"}
      label={branch ? "Branch name" : "Tag name"}
      hint={
        branch
          ? "Letters, digits, dots, dashes and slashes. You switch to it straight away."
          : "v1.2.0 is the usual shape. Tags are local until they are pushed."
      }
      placeholder={branch ? "fix/the-thing" : "v1.0.0"}
      facts={[{ label: branch ? "from" : "at", value: short, mono: true }]}
      message={
        branch
          ? undefined
          : {
              label: "Message",
              hint: "With a message the tag records who made it and when. Leave it empty for a plain marker.",
              placeholder: "Release notes, or what this point is",
            }
      }
      verb={branch ? "Create and switch" : "Create tag"}
      onSubmit={async (name, message) => {
        const query = { path: repoPath }
        await run(`${branch ? "Created" : "Tagged"} ${name}`, () =>
          branch
            ? post<GitResult>("/git/branch", { ref: name, from: sha }, { query })
            : post<GitResult>("/git/tag", { name, ref: sha, message }, { query }),
        )
      }}
    />
  )
}
