"use client"

import { useState } from "react"
import { Play } from "@/components/icons"
import { Explain } from "@/components/explain"
import { Field } from "@/components/form"
import { Modal } from "@/components/modal"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Switch } from "@/components/ui/switch"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { dispatchInputProblem, dispatchValues } from "@/components/github/repo/model"
import { useRepo } from "@/components/github/repo/shared"
import { usePoll } from "@/hooks/use-poll"
import { errorMessage, get, post } from "@/lib/api"
import { notify } from "@/lib/toast"
import type { GitHubBranchPage, GitHubWorkflow } from "@/lib/github-types"

/**
 * Starting a workflow: the branch it runs on, and its inputs as their types
 * ask — a switch for a boolean, a select for a choice, a box for the rest —
 * the required ones marked and their defaults filled in. What an input is
 * for is behind its ⓘ, not printed under it.
 */
export function ActionsDispatchDialog({
  workflow,
  onClose,
  onStarted,
}: {
  workflow: GitHubWorkflow
  onClose: () => void
  onStarted: () => void
}) {
  const { repo, path } = useRepo()
  const branches = usePoll(
    (signal) => get<GitHubBranchPage>(path("/branches"), { page: 1 }, signal),
    0,
    [repo.fullName],
  )
  const refs = [
    repo.defaultBranch,
    ...(branches.data?.branches ?? []).map((b) => b.name).filter((n) => n !== repo.defaultBranch),
  ]
  const [ref, setRef] = useState(repo.defaultBranch)
  const [inputs, setInputs] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      workflow.dispatch.inputs.map((input) => [
        input.name,
        input.default ??
          (input.type === "boolean"
            ? "false"
            : input.type === "choice"
              ? (input.options?.[0] ?? "")
              : ""),
      ]),
    ),
  )
  const [busy, setBusy] = useState(false)
  const [refused, setRefused] = useState<string>()
  const problems = Object.fromEntries(
    workflow.dispatch.inputs.map((input) => [
      input.name,
      dispatchInputProblem(input, inputs[input.name]),
    ]),
  )
  const held = Object.values(problems).some(Boolean)
  const run = async () => {
    if (held || busy) return
    setBusy(true)
    setRefused(undefined)
    try {
      await post(path(`/actions/workflows/${workflow.id}/dispatch`), {
        ref,
        inputs: dispatchValues(inputs),
      })
      notify.success(`Started ${workflow.name}`)
      onStarted()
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
      title={`Run ${workflow.name}`}
      size="md"
      footer={
        <>
          <Button variant="outline" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button onClick={run} disabled={held} pending={busy}>
            <Play className="size-3.5" />
            Run
          </Button>
        </>
      }
    >
      <div className="space-y-4" data-slot="github-dispatch">
        <Field label="Branch" htmlFor="dispatch-ref">
          <Select value={ref} onValueChange={setRef}>
            <SelectTrigger id="dispatch-ref" className="w-full font-mono">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {refs.map((name) => (
                <SelectItem key={name} value={name} className="font-mono">
                  {name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
        {workflow.dispatch.inputs.map((input) => {
          const id = `dispatch-${input.name}`
          const label = (
            <>
              <span className="font-mono">{input.name}</span>
              {input.required && <span className="text-destructive"> *</span>}
            </>
          )
          const set = (value: string) => setInputs((held) => ({ ...held, [input.name]: value }))
          if (input.type === "boolean") {
            return (
              <div key={input.name} className="flex min-h-9 items-center gap-1.5">
                <label htmlFor={id} className="text-body font-medium">
                  {label}
                </label>
                {input.description && (
                  <Explain label={`About ${input.name}`}>{input.description}</Explain>
                )}
                <Switch
                  id={id}
                  className="ml-auto"
                  checked={inputs[input.name] === "true"}
                  onCheckedChange={(on) => set(on ? "true" : "false")}
                />
              </div>
            )
          }
          // Required and still empty is said by its mark and the held Run, not
          // in red before anything was typed.
          const problem = problems[input.name] === "Required." ? undefined : problems[input.name]
          return (
            <Field
              key={input.name}
              label={label}
              htmlFor={id}
              info={input.description}
              error={problem}
            >
              {input.type === "choice" && input.options?.length ? (
                <Select value={inputs[input.name]} onValueChange={set}>
                  <SelectTrigger id={id} className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {input.options.map((option) => (
                      <SelectItem key={option} value={option}>
                        {option}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              ) : (
                <Input
                  id={id}
                  inputMode={input.type === "number" ? "decimal" : undefined}
                  value={inputs[input.name] ?? ""}
                  onChange={(event) => set(event.target.value)}
                />
              )}
            </Field>
          )
        })}
        {refused && (
          <p role="alert" className="text-body text-destructive">
            {refused}
          </p>
        )}
      </div>
    </Modal>
  )
}
