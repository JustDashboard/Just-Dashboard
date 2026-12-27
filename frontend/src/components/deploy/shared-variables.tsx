"use client"

import { useState } from "react"
import type { FormEvent } from "react"
import { ApiError, del, get, put } from "@/lib/api"
import { copyText } from "@/lib/clipboard"
import { plural, relativeTime } from "@/lib/format"
import { NOT_A_SIGN_IN, secretValueField } from "@/lib/secret-field"
import { notify } from "@/lib/toast"
import { cn } from "@/lib/utils"
import { useAuth } from "@/hooks/use-auth"
import { useColumnWidth } from "@/hooks/use-column-width"
import { useFocusTrail } from "@/hooks/use-focus-return"
import { usePoll } from "@/hooks/use-poll"
import type { DeploymentSharedVariable, DeploymentVariable } from "@/lib/types"
import { TextLink } from "@/components/inline-link"
import { InitialsMark } from "@/components/user-avatar"
import { useConfirm } from "@/components/confirm-dialog"
import { ChoiceList, ChoiceListSkeleton, ChoiceRow } from "@/components/choice-row"
import { Field, FormFact, FormFacts, FormNote } from "@/components/form"
import { ProductGlyph, variableProduct } from "@/components/product-logo"
import { SidePanel } from "@/components/side-panel"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { EmptyState, ErrorState } from "@/components/state"
import { Stale } from "@/components/stale"
import { Status } from "@/components/status-dot"
import { VerbActions, type Verb } from "@/components/verbs"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Skeleton } from "@/components/ui/skeleton"
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@/components/ui/input-group"
import { Select, SelectGroup, SelectItem, SelectLabel } from "@/components/ui/select"
import { Copy, Eye, EyeOff, Linked, Pencil, Plus, Trash } from "@/components/icons"
import { RevealedValue, ValueType, VariableMark } from "@/components/deploy/settings/variable-type"
import {
  parseSharedReference,
  readersByProject,
  removalNote,
  SHARED_NAME,
  sharedBase,
  sharedReference,
  waitingReaders,
  type SharedScope,
} from "@/components/deploy/shared-variables-model"

/**
 * Shared variables: a value defined once and read by any environment whose
 * own variable references it — the server's as `${{server.NAME}}` from every
 * project, a project's as `${{project.NAME}}` from that project's
 * environments. Nothing arrives by name: an environment reads a shared value
 * only through a variable it declares, with that variable's scopes, which is
 * why each row here names the variables that read it.
 *
 * A reference resolves when a run starts, so a change here reaches a running
 * release on its next deploy, and the readers whose live release started
 * before the change are marked "Saved · not live yet" — the settings pages'
 * own words for a saved value a release has not picked up.
 *
 * The list is the same in its two places — the server's page under
 * Deployments, and a project's Variables settings — and `frame` puts its head
 * and body into each place's own section shape.
 */

type Sensitivity = DeploymentVariable["sensitivity"]

type Draft = { name: string; value: string; sensitivity: Sensitivity; editing: boolean }

const EDITOR_FORM = "shared-variable-editor"
const COLUMN_WIDTH = 600

function without(values: Record<string, string>, key: string) {
  const rest = { ...values }
  delete rest[key]
  return rest
}

export function useSharedVariables(scope: SharedScope, enabled = true) {
  const base = sharedBase(scope)
  return usePoll(
    (signal) => get<DeploymentSharedVariable[]>(base, undefined, signal),
    15000,
    [base],
    { enabled },
  )
}

export function SharedVariables({
  scope,
  frame,
}: {
  scope: SharedScope
  frame: (parts: {
    /** How many there are, for a head that counts; nothing while loading. */
    count?: number
    /** The variables themselves, for a place that draws them; nothing while loading. */
    variables?: DeploymentSharedVariable[]
    /** The list could not be read, so nothing will follow the loading state. */
    failed?: boolean
    actions?: React.ReactNode
    body: React.ReactNode
  }) => React.ReactNode
}) {
  const { can } = useAuth()
  const canEdit = can("system.admin")
  const canRemove = can("destructive")
  const base = sharedBase(scope)
  const variables = useSharedVariables(scope)
  const list = variables.data
  const [column, columnWidth] = useColumnWidth()
  useFocusTrail()
  const { confirm, dialog } = useConfirm()
  const [draft, setDraft] = useState<Draft>()
  const [shown, setShown] = useState(false)
  const [saving, setSaving] = useState(false)
  const [formError, setFormError] = useState("")
  const [revealed, setRevealed] = useState<Record<string, string>>({})
  const [revealing, setRevealing] = useState("")
  const word = scope.kind === "server" ? "server" : "project"

  const open = (next: Draft) => {
    setShown(false)
    setFormError("")
    setDraft(next)
  }
  const close = () => {
    setDraft(undefined)
    setFormError("")
  }
  const add = () => open({ name: "", value: "", sensitivity: "secret", editing: false })
  const edit = (variable: DeploymentSharedVariable) =>
    open({ name: variable.name, value: "", sensitivity: variable.sensitivity, editing: true })

  const name = draft?.name.trim() ?? ""
  const nameProblem = Boolean(draft && !draft.editing && name && !SHARED_NAME.test(name))
  const existing = name ? list?.find((variable) => variable.name === name) : undefined
  const replacing = Boolean(existing && !draft?.editing)
  // A new one needs its value; an edit with the field left empty keeps the
  // sealed one, which is how the type changes without retyping a secret.
  const incomplete = !draft || !name || nameProblem || (!draft.editing && !draft.value)

  const save = async (event?: FormEvent) => {
    event?.preventDefault()
    if (!draft || incomplete || saving) return
    setSaving(true)
    setFormError("")
    try {
      const saved = await put<DeploymentSharedVariable>(`${base}/${encodeURIComponent(name)}`, {
        sensitivity: draft.sensitivity,
        ...(draft.value || !draft.editing ? { value: draft.value } : {}),
      })
      notify.success(
        draft.editing || replacing ? "Shared variable saved" : "Shared variable added",
        {
          description:
            saved.usedBy.length > 0
              ? "Environments use the saved value on their next deploy."
              : undefined,
        },
      )
      setRevealed((current) => without(current, name))
      close()
      variables.refresh()
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 400) {
        setFormError(caught.message)
      } else {
        notify.error("Could not save the shared variable", caught)
      }
    } finally {
      setSaving(false)
    }
  }

  const reveal = async (variable: DeploymentSharedVariable) => {
    if (revealed[variable.name] !== undefined) {
      setRevealed((current) => without(current, variable.name))
      return
    }
    setRevealing(variable.name)
    try {
      const answer = await get<{ name: string; value: string }>(
        `${base}/${encodeURIComponent(variable.name)}/reveal`,
      )
      setRevealed((current) => ({ ...current, [variable.name]: answer.value }))
    } catch (caught) {
      notify.error(`Could not reveal ${variable.name}`, caught)
    } finally {
      setRevealing("")
    }
  }

  const remove = (variable: DeploymentSharedVariable) =>
    confirm({
      title: `Remove ${word} variable`,
      confirmLabel: "Remove variable",
      workingLabel: "Removing variable…",
      subject: {
        mark: <VariableMark variable={variable} product={variableProduct(variable.name)} />,
        name: <span className="font-mono wrap-anywhere whitespace-normal">{variable.name}</span>,
        facts: (
          <FormFact label="Type">
            {variable.sensitivity === "secret" ? "Secret" : "Config"}
          </FormFact>
        ),
      },
      // The server stays the authority: the verb is not withheld while the
      // variable is read, because its refusal names the readers.
      description: <p className="wrap-anywhere">{removalNote(variable)}</p>,
      action: async () => {
        await del(`${base}/${encodeURIComponent(variable.name)}`)
      },
      onDone: () => {
        setRevealed((current) => without(current, variable.name))
        variables.refresh()
      },
    })

  const verbsFor = (variable: DeploymentSharedVariable): Verb[] => {
    const value = revealed[variable.name]
    const isShown = value !== undefined
    // Below 330px a second action clips STRIPE_SECRET_KEY and its type.
    // Keep copying direct if it is the only action the account can take.
    const inlineReference = columnWidth >= 330 || (!canEdit && !canRemove)
    // Copying a reference stays safe even while the value is visible.
    const verbs: Verb[] = [
      {
        key: "reference",
        label: inlineReference ? `Copy reference to ${variable.name}` : "Copy reference",
        icon: Copy,
        inline: inlineReference,
        run: () => void copyText(variable.reference, "Reference copied"),
      },
    ]
    if (canEdit) {
      verbs.push({
        key: "reveal",
        label: isShown ? "Hide value" : "Reveal value",
        icon: isShown ? EyeOff : Eye,
        progressive: "Revealing…",
        disabled: revealing === variable.name,
        run: () => void reveal(variable),
      })
      if (isShown) {
        verbs.push({
          key: "copy",
          label: "Copy value",
          icon: Copy,
          run: () => void copyText(value, `${variable.name} copied`),
        })
      }
      verbs.push({ key: "edit", label: "Edit", icon: Pencil, run: () => edit(variable) })
    }
    if (canRemove) {
      verbs.push({
        key: "remove",
        label: "Remove",
        icon: Trash,
        danger: true,
        run: () => remove(variable),
      })
    }
    return verbs
  }

  // The server's page has one Add, in the primary face its sibling sections'
  // Adds have; inside a project's settings it is a section's verb, outline.
  const addButton = canEdit && list && list.length > 0 && (
    <Button
      size="sm"
      variant={scope.kind === "server" ? "default" : "outline"}
      onClick={add}
      aria-label="Add variable"
    >
      <Plus className="size-3.5" />
      <span>
        Add<span className={scope.kind === "server" ? "max-sm:hidden" : undefined}> variable</span>
      </span>
    </Button>
  )

  const body = (
    <div ref={column} className="min-w-0">
      {list && (
        <Stale
          form="strip"
          error={variables.error}
          subject={`${word} variables`}
          onRetry={variables.refresh}
          className="mb-3"
        />
      )}
      {variables.error && !list ? (
        <ErrorState
          error={variables.error}
          what={`the ${word} variables`}
          onRetry={variables.refresh}
        />
      ) : !list ? (
        <ChoiceListSkeleton rows={3} lines={columnWidth >= COLUMN_WIDTH ? 1 : 2} />
      ) : list.length === 0 ? (
        <EmptyState
          icon={Linked}
          title={`No ${word} variables yet`}
          description={
            <>
              {scope.kind === "server" ? "Any project" : "Any environment in this project"} can
              reference a shared value as{" "}
              <code className="font-mono">{sharedReference(scope.kind, "NAME")}</code>.
            </>
          }
          action={
            canEdit && (
              <Button
                size="sm"
                className="h-auto min-h-(--control-h) max-w-full py-1 wrap-anywhere whitespace-normal"
                variant={scope.kind === "server" ? "default" : "outline"}
                onClick={add}
              >
                <Plus className="size-3.5" /> Add the first {word} variable
              </Button>
            )
          }
        />
      ) : (
        <ChoiceList aria-label={`${word === "server" ? "Server" : "Project"} variables`}>
          {list.map((variable, index) => (
            <SharedRow
              key={variable.name}
              index={index}
              variable={variable}
              revealed={revealed[variable.name]}
              width={columnWidth}
              canEdit={canEdit}
              onEdit={() => edit(variable)}
              verbs={verbsFor(variable)}
            />
          ))}
        </ChoiceList>
      )}
    </div>
  )

  return (
    <>
      {frame({
        count: list?.length,
        variables: list,
        failed: Boolean(variables.error && !list),
        actions:
          canEdit && !list && !variables.error ? (
            <Skeleton className="h-8 w-16 sm:w-28 pointer-coarse:h-10" />
          ) : (
            addButton
          ),
        body,
      })}
      <SidePanel
        open={Boolean(draft) && canEdit}
        onOpenChange={(next) => !next && !saving && close()}
        title={
          draft?.editing ? (
            <>
              {existing && <VariableMark variable={existing} product={variableProduct(name)} />}
              <span className="min-w-0 flex-1 wrap-anywhere">
                Edit <span className="font-mono">{draft.name}</span>
              </span>
            </>
          ) : (
            `Add ${word} variable`
          )
        }
        description="A value defined once and read by reference."
        size="sm"
        footer={
          <>
            {existing && existing.usedBy.length > 0 && (
              <FormNote className="mr-auto max-sm:w-full">
                Changes apply on the next deploy.
              </FormNote>
            )}
            <Button variant="outline" onClick={close} disabled={saving}>
              Cancel
            </Button>
            <Button type="submit" form={EDITOR_FORM} pending={saving} disabled={incomplete}>
              {draft?.editing ? "Save variable" : replacing ? "Replace variable" : "Add variable"}
            </Button>
          </>
        }
      >
        {draft && (
          <form
            id={EDITOR_FORM}
            onSubmit={(event) => void save(event)}
            onChange={() => setFormError("")}
            className="space-y-5"
          >
            {draft.editing ? (
              <div className="space-y-1 border-b border-hairline pb-4">
                <p className="font-mono text-body wrap-anywhere">
                  {sharedReference(scope.kind, name)}
                </p>
                {existing && (
                  <FormFacts>
                    <FormFact label="Read by">
                      {existing.usedBy.length
                        ? plural(existing.usedBy.length, "variable")
                        : "nothing yet"}
                    </FormFact>
                    <FormFact label="Changed">
                      {relativeTime(existing.updatedAt)}
                      {existing.updatedBy && ` by ${existing.updatedBy}`}
                    </FormFact>
                  </FormFacts>
                )}
              </div>
            ) : (
              <Field
                label="Variable name"
                htmlFor="shared-variable-name"
                error={
                  nameProblem
                    ? "Use a letter first, then up to 127 letters, numbers or underscores."
                    : undefined
                }
                hint={
                  replacing ? (
                    <span key="exists" role="status" className="block animate-rise text-warning">
                      This name is in use. Saving replaces its value and type.
                    </span>
                  ) : name && !nameProblem ? (
                    <span key="read-as" className="block font-mono wrap-anywhere">
                      {sharedReference(scope.kind, name)}
                    </span>
                  ) : undefined
                }
              >
                <Input
                  id="shared-variable-name"
                  required
                  value={draft.name}
                  onChange={(event) =>
                    setDraft({ ...draft, name: event.target.value.toUpperCase() })
                  }
                  {...NOT_A_SIGN_IN}
                  spellCheck={false}
                  placeholder="STRIPE_SECRET_KEY"
                  className="font-mono"
                />
              </Field>
            )}
            <Field label="Type" className="sm:w-fit">
              <ValueType
                value={draft.sensitivity}
                onChange={(sensitivity) => {
                  setFormError("")
                  setShown(false)
                  setDraft({ ...draft, sensitivity })
                }}
              />
            </Field>
            <Field
              label="Value"
              htmlFor="shared-variable-value"
              hint={draft.editing ? "Leave it empty to keep the saved value." : undefined}
            >
              <InputGroup>
                <InputGroupInput
                  id="shared-variable-value"
                  {...secretValueField(draft.sensitivity === "secret" && !shown)}
                  required={!draft.editing}
                  value={draft.value}
                  onChange={(event) => {
                    if (!event.target.value) setShown(false)
                    setDraft({ ...draft, value: event.target.value })
                  }}
                  placeholder={draft.editing ? "Unchanged" : undefined}
                />
                {draft.sensitivity === "secret" && draft.value && (
                  <InputGroupAddon align="inline-end" className="gap-0 p-0">
                    <InputGroupButton
                      aria-label={shown ? "Hide value" : "Show value"}
                      onClick={() => setShown(!shown)}
                    >
                      {shown ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
                    </InputGroupButton>
                  </InputGroupAddon>
                )}
              </InputGroup>
            </Field>
            {formError && (
              <FormNote
                key={formError}
                role="alert"
                tone="danger"
                className="animate-rise wrap-anywhere"
              >
                {formError}
              </FormNote>
            )}
          </form>
        )}
      </SidePanel>
      {dialog}
    </>
  )
}

/**
 * One shared variable, drawn as an environment's variable is: its name and the
 * reference that reads it on one line, and at its edge whether a reader still
 * runs an earlier value, how many read it and who changed it. Its value,
 * revealed, takes the reference's place. On a phone the count and mark share
 * a press, leaving the line under the name for the type and state or the
 * revealed value. The complete reference is in the readers' popover.
 */
function SharedRow({
  variable,
  revealed,
  width,
  canEdit,
  index,
  onEdit,
  verbs,
}: {
  variable: DeploymentSharedVariable
  revealed?: string
  width: number
  canEdit: boolean
  index: number
  onEdit: () => void
  verbs: Verb[]
}) {
  const wide = width >= COLUMN_WIDTH
  // In a settings column a reference beside the pending state fits only
  // "${{ser…". Give the space to the state and keep the reference in Details.
  const full = width >= 900
  const waiting = waitingReaders(variable) > 0
  const mark = <VariableMark variable={variable} product={variableProduct(variable.name)} />
  const type = variable.sensitivity === "secret" ? "Secret" : "Config"
  const value =
    revealed !== undefined ? (
      <RevealedValue name={variable.name} value={revealed} />
    ) : wide && (!waiting || full) ? (
      <span className="block h-4 truncate font-mono leading-4" title={variable.reference}>
        {variable.reference}
      </span>
    ) : (
      <span className="flex min-w-0 items-center gap-2">
        <span>{type}</span>
        {waiting && <Status tone="warning" label="Not live yet" />}
      </span>
    )
  const changed = `Changed ${relativeTime(variable.updatedAt)}${variable.updatedBy ? ` by ${variable.updatedBy}` : ""}`
  const changedBy = variable.updatedBy && (
    <span title={changed} className="inline-flex shrink-0">
      <span className="sr-only">{changed}</span>
      <InitialsMark name={variable.updatedBy} size="xs" className="size-4" />
    </span>
  )
  return (
    <ChoiceRow
      index={index}
      verb={`Edit ${variable.name}`}
      disabled={!canEdit}
      onSelect={onEdit}
      leading={wide ? mark : <SharedReaders variable={variable} changed={changed} mark={mark} />}
      title={
        <span className="font-mono" title={variable.name}>
          {variable.name}
        </span>
      }
      columns={wide}
      className={wide ? "min-h-11 py-1.5" : "gap-1.5 px-1.5 py-0.5"}
      description={
        <span className="flex min-w-0 items-center gap-2">
          <span className="min-w-0 flex-1">{value}</span>
          {waiting && (full || revealed !== undefined) && (
            <Status
              key="waiting"
              tone="warning"
              label={full ? "Saved · not live yet" : "Not live yet"}
              className="animate-rise"
            />
          )}
        </span>
      }
      trailing={
        wide ? (
          <>
            {full && <span className="w-12 text-hint text-muted-foreground">{type}</span>}
            <SharedReaders variable={variable} changed={changed} />
            {changedBy}
          </>
        ) : undefined
      }
      actions={<VerbActions mode="dim" verbs={verbs} menuLabel={`Actions for ${variable.name}`} />}
    />
  )
}

/**
 * How many variables read this one, opening on who they are. The readers were
 * a band under the row, which made a read variable a taller card than an unread
 * one, with empty room under its mark. Each is a link to the page it is read
 * from, and says if it still runs an earlier value. A variable with no
 * readers still has a reference and change history to inspect on a phone.
 */
function SharedReaders({
  variable,
  mark,
  changed,
}: {
  variable: DeploymentSharedVariable
  mark?: React.ReactNode
  changed: string
}) {
  const count = variable.usedBy.length ? `Read by ${variable.usedBy.length}` : "Not read"
  return (
    <Popover>
      <PopoverTrigger
        aria-label={`${count}, details for ${variable.name}`}
        className={cn(
          "numeric hit-area shrink-0 rounded-sm text-hint whitespace-nowrap text-muted-foreground underline decoration-dotted underline-offset-2 focus-ring hover:text-foreground hover:decoration-solid",
          mark ? "flex w-14 flex-col items-center gap-0.5" : "w-16 text-right",
        )}
      >
        {mark}
        <span className="block max-w-full truncate">{count}</span>
      </PopoverTrigger>
      {/* A press in here reaches the row through React even from a portal, and
          the row would open its editor. */}
      <PopoverContent
        aria-label={`Details for ${variable.name}`}
        align={mark ? "start" : "end"}
        collisionPadding={12}
        className="w-80 space-y-3 wrap-anywhere"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="space-y-1">
          <p className="font-mono text-body">{variable.reference}</p>
          <p className="text-hint text-muted-foreground">
            {variable.sensitivity === "secret" ? "Secret" : "Config"} · {changed}
          </p>
        </div>
        {variable.usedBy.length > 0 ? (
          <ul
            aria-label={`Variables reading ${variable.name}`}
            className="divide-y divide-hairline border-t border-hairline text-hint"
          >
            {readersByProject(variable.usedBy).map((project) => (
              <li
                key={project.projectId}
                className="min-w-0 space-y-1 py-2 text-muted-foreground last:pb-0"
              >
                <TextLink
                  href={`/deploy/${project.projectId}/settings/variables`}
                  className="hit-area inline-flex min-h-6 max-w-full items-center text-body font-medium text-foreground"
                >
                  {project.projectName}
                </TextLink>
                {project.uses.map((use) => (
                  <span key={`${use.environmentId}-${use.variable}`} className="block">
                    {use.environmentName} as <span className="font-mono">{use.variable}</span>
                    {use.waiting && (
                      <span className="inline-block text-warning"> (not live yet)</span>
                    )}
                  </span>
                ))}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-hint text-muted-foreground">No variables use this value.</p>
        )}
      </PopoverContent>
    </Popover>
  )
}

/**
 * The shared variables an environment's variable can read, chosen by name
 * rather than typed as `${{server.NAME}}`: this project's first, then the
 * server's. Choosing a secret one makes the variable secret too, which the
 * server requires of a variable reading a secret.
 */
export function SharedReferencePicker({
  projectId,
  value,
  onChange,
}: {
  projectId: number
  value: string
  onChange: (reference: string, sensitivity: Sensitivity) => void
}) {
  const project = useSharedVariables({ kind: "project", projectId })
  const server = useSharedVariables({ kind: "server" })
  const groups = [
    { label: "This project", rows: project.data ?? [] },
    { label: "This server", rows: server.data ?? [] },
  ].filter((group) => group.rows.length > 0)
  if (groups.length === 0) return null
  const chosen = parseSharedReference(value)
  const all = groups.flatMap((group) => group.rows)
  return (
    // The Reference toggle reveals it, so it rises in under the field.
    <div className="animate-rise">
      <Field label="Shared variable" htmlFor="variable-shared-reference">
        <Select
          value={chosen ? sharedReference(chosen.kind, chosen.name) : ""}
          onValueChange={(reference) => {
            const picked = all.find((variable) => variable.reference === reference)
            if (picked) onChange(picked.reference, picked.sensitivity)
          }}
          id="variable-shared-reference"
          className="w-full"
          placeholder="Choose a shared variable"
        >
          {groups.map((group) => (
            <SelectGroup key={group.label}>
              <SelectLabel>{group.label}</SelectLabel>
              {group.rows.map((variable) => {
                const product = variableProduct(variable.name)
                return (
                  <SelectItem
                    key={variable.reference}
                    value={variable.reference}
                    hint={
                      <span aria-hidden className="font-mono">
                        {variable.reference}
                      </span>
                    }
                  >
                    {product && <ProductGlyph id={product} />}
                    <span className="font-mono">{variable.name}</span>
                  </SelectItem>
                )
              })}
            </SelectGroup>
          ))}
        </Select>
      </Field>
    </div>
  )
}
