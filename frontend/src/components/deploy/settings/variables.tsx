"use client"

import { useEffect, useMemo, useRef, useState } from "react"
import type { FormEvent } from "react"
import Link from "next/link"
import { useRouter, useSearchParams } from "next/navigation"
import { forgetSessionState, useMemoryState, useSessionState } from "@/lib/view-state"
import { ApiError, del, get, post, put } from "@/lib/api"
import { useMediaQuery } from "@/lib/breakpoints"
import { copyText } from "@/lib/clipboard"
import { plural, relativeTime } from "@/lib/format"
import { hueFor, LANES } from "@/lib/hue"
import { NOT_A_SIGN_IN, secretValueField } from "@/lib/secret-field"
import { notify } from "@/lib/toast"
import { cn } from "@/lib/utils"
import { useAuth } from "@/hooks/use-auth"
import { usePoll } from "@/hooks/use-poll"
import type {
  DeploymentDatabaseLink,
  DeploymentDotenvImportPreview,
  DeploymentEnvironmentConfiguration,
  DeploymentVariable,
} from "@/lib/types"
import { browserInlined, pointsAtLocalhost } from "@/components/deploy/deployment-defaults"
import { InitialsMark } from "@/components/user-avatar"
import { FileIcon } from "@/components/file-icon"
import { ChoiceList, ChoiceRow, GroupRule } from "@/components/choice-row"
import {
  Field,
  FormFact,
  FormFacts,
  FormNote,
  FormSection,
  OptionList,
  OptionRow,
} from "@/components/form"
import { SearchInput } from "@/components/search-input"
import { Well } from "@/components/panel"
import { ProductGlyph, ProductLogo, variableProduct } from "@/components/product-logo"
import { SidePanel } from "@/components/side-panel"
import { EmptyNote, EmptyState, Notice } from "@/components/state"
import { Status, type DotTone } from "@/components/status-dot"
import { ChipCount, ChipStrip, FilterChip } from "@/components/chips"
import { Tag } from "@/components/tag"
import { VerbActions, type Verb } from "@/components/verbs"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
  InputGroupToggle,
} from "@/components/ui/input-group"
import { Select, SelectItem } from "@/components/ui/select"
import { Textarea } from "@/components/ui/textarea"
import { useConfirm } from "@/components/confirm-dialog"
import {
  Copy,
  Database,
  Eye,
  EyeOff,
  FileText,
  Key,
  Linked,
  Pencil,
  Plus,
  RefreshClockwise,
  Sparkles,
  Trash,
  Warning,
} from "@/components/icons"
import { LINK_STATUS } from "@/components/deploy/vocabulary"
import {
  isPlatformEntry,
  NAME,
  platformReason,
  readDotenv,
  REFUSAL_WORD,
} from "@/components/deploy/settings/dotenv"
import { useColumnWidth } from "@/hooks/use-column-width"
import { RevealedValue, ValueType, VariableMark } from "@/components/deploy/settings/variable-type"
import { SharedReferencePicker, SharedVariables } from "@/components/deploy/shared-variables"
import { StoreReferenceLabel, StoreReferencePicker } from "@/components/deploy/secret-store-picker"
import { parseStoreTarget } from "@/components/deploy/secret-stores"
import { SettingSection } from "@/components/settings/setting-card"
import { SettingsPage } from "@/components/settings/settings-page"
import {
  ConfigurationState,
  useConfiguration,
} from "@/components/deploy/settings/use-configuration"

/**
 * The variables a build, a running release, or a release task can read.
 *
 * The page is the list. It opened on an empty "Add variable" form that
 * filled the whole first screen — about 780px of fields before the first
 * variable at 1280, a thousand on a phone — so the thing an operator comes
 * here to check, what is set and who can read it, was a scroll away every
 * time. What exists comes first now, and writing one is a sheet: the editor
 * and the `.env` import each open over the list from the section's head, the
 * way every other thing you add in the deployment section does.
 *
 * Each variable is drawn as the service its name says holds it — Stripe's
 * mark on `STRIPE_SECRET_KEY`, Sentry's on `SENTRY_DSN` (`variableProduct`,
 * `keyProduct`'s argument applied to environment names) — and a typed
 * reference as the database it points at, by name and in its engine's colours,
 * rather than as `database.11`. Who can read it is a fixed three-slot column
 * at the row's edge, present slots lit and absent ones faint, so a column of
 * twenty reads as a matrix rather than twenty runs of tags against twenty
 * names (§4). The person who set it is their face.
 *
 * Where §15 pass 2's figures went: this page takes the `/git` exit. Every
 * count — how many variables, how many secret, pending, reaching the build,
 * holding a reference — is on a filter chip over the list, where it also
 * narrows the list to what it counts; a tile could only have said it. Nothing
 * sits under the section's title: the strip of services that did was each row's
 * own mark said again, and one logo there read as a stray icon.
 *
 * `compact` is for the automation agent's preview-environment sheet: a sheet
 * cannot open a second sheet, so there the editor stays inline above the
 * list, and a preview environment is never the target of the project's own
 * "Deploy changes" that the settings frame's pending strip describes.
 */

type Scope = DeploymentVariable["scopes"][number]
type Sensitivity = DeploymentVariable["sensitivity"]

/**
 * Who can read a variable. The title says the whole of it (§7): "Build" alone
 * left the reader to guess that a build sees a secret only through a mount
 * that is gone when the step ends.
 */
const SCOPES: { scope: Scope; word: string; slot: string; title: string }[] = [
  {
    scope: "build",
    word: "build",
    slot: "build",
    title: "Build — through temporary secret mounts",
  },
  {
    scope: "runtime",
    word: "runtime",
    slot: "runtime",
    title: "Runtime — as an environment variable in the container",
  },
  {
    scope: "release_task",
    word: "release task",
    slot: "release",
    title: "Release task — only the tasks that list it",
  },
]

type Filter = "all" | "pending" | Sensitivity | Scope | "reference"

const FILTERS: { key: Filter; label: string; test: (variable: DeploymentVariable) => boolean }[] = [
  { key: "all", label: "All", test: () => true },
  { key: "pending", label: "Pending", test: (variable) => variable.pending },
  { key: "secret", label: "Secrets", test: (variable) => variable.sensitivity === "secret" },
  { key: "plain", label: "Config", test: (variable) => variable.sensitivity === "plain" },
  { key: "build", label: "Build", test: (variable) => variable.scopes.includes("build") },
  { key: "runtime", label: "Runtime", test: (variable) => variable.scopes.includes("runtime") },
  {
    key: "release_task",
    label: "Release task",
    test: (variable) => variable.scopes.includes("release_task"),
  },
  { key: "reference", label: "References", test: (variable) => Boolean(variable.reference) },
]

const EDITOR_FORM = "variable-editor"

/**
 * A prefix two or more names share takes a hue, so a family — STRIPE_*,
 * NEXT_PUBLIC_* — reads as one down the list, as one process does down the
 * log console (§14). LANES, not every hue: the row also carries a warning.
 */
function prefixHues(names: string[]) {
  const count = new Map<string, number>()
  for (const name of new Set(names)) {
    const prefix = name.split("_")[0]
    if (name.includes("_")) count.set(prefix, (count.get(prefix) ?? 0) + 1)
  }
  return (name: string) => {
    const prefix = name.split("_")[0]
    return name.includes("_") && (count.get(prefix) ?? 0) > 1 ? hueFor(prefix, LANES) : undefined
  }
}

// The reference field is readable. Keep its text and type independent so that
// switching to Config there can never expose a secret on returning to Value.
function variableInput(variable?: DeploymentVariable, value = "") {
  const reference = variable?.reference
  const sensitivity: Sensitivity = variable?.sensitivity ?? (value ? "plain" : "secret")
  return {
    reference: Boolean(reference),
    literal: { value, sensitivity },
    target: {
      value: reference ? `\${{${reference.kind}.${reference.target}}}` : "",
      sensitivity,
    },
  }
}

export function VariablesPanel({
  projectId,
  environmentId,
  compact = false,
}: {
  projectId: number
  environmentId: number
  compact?: boolean
}) {
  const { can } = useAuth()
  const state = useConfiguration(projectId, environmentId)
  // No `key={configuration.revision}` on the body: unlike Build/Runtime/General
  // it keeps no editable copy of server state that a save could leave stale —
  // the editor's fields reset themselves, and the list reads
  // `configuration.variables` fresh on every render. The one local state a
  // remount would destroy is the one-time generated value and which rows are
  // revealed, and both must survive the revision bump that saving *any*
  // variable causes.
  const body = (configuration: DeploymentEnvironmentConfiguration) => (
    <VariablesBody
      projectId={projectId}
      environmentId={environmentId}
      configuration={configuration}
      canEdit={can("system.admin")}
      compact={compact}
      onChanged={state.refresh}
    />
  )
  if (compact) return <ConfigurationState state={state}>{body}</ConfigurationState>
  return (
    <SettingsPage state={state} pageKinds={["variable"]}>
      {body}
    </SettingsPage>
  )
}

function GeneratedNotice({
  generated,
  onDismiss,
}: {
  generated: { name: string; value: string }
  onDismiss: () => void
}) {
  return (
    <Notice
      tone="warning"
      icon={Warning}
      title={`${generated.name} was generated`}
      className="animate-rise"
    >
      <p>Shown once. Store this value now.</p>
      <Well className="mt-3 font-mono break-all select-all">{generated.value}</Well>
      <div className="mt-3 flex flex-wrap gap-2">
        <Button
          size="sm"
          variant="outline"
          onClick={() => void copyText(generated.value, `${generated.name} copied`)}
        >
          <Copy className="size-3.5" /> Copy
        </Button>
        <Button size="sm" variant="outline" onClick={onDismiss}>
          Dismiss
        </Button>
      </div>
    </Notice>
  )
}

function valueHint(name: string, value: string, editing: boolean) {
  if (pointsAtLocalhost(name.trim(), value)) {
    return (
      <span key="localhost" className="block animate-rise text-warning">
        Points at localhost, which inside the container is the app itself. Link a database or use a
        host the container can reach.
      </span>
    )
  }
  return editing ? "Enter the value again — the dashboard does not read it back." : undefined
}

function VariablesBody({
  projectId,
  environmentId,
  configuration,
  canEdit,
  compact,
  onChanged,
}: {
  projectId: number
  environmentId: number
  configuration: DeploymentEnvironmentConfiguration
  canEdit: boolean
  compact: boolean
  onChanged: () => void
}) {
  const router = useRouter()
  const { confirm, dialog } = useConfirm()
  // Measure the list's column, which can be narrower than the page.
  const [column, columnWidth] = useColumnWidth()
  const wide = columnWidth >= 600
  const touch = useMediaQuery("(pointer: coarse)")
  // Keep the entire draft in memory across navigation. Only list filters
  // belong in session storage, never a variable name, value or pasted .env.
  const draft = `deploy.${projectId}.${environmentId}.variables`
  useEffect(() => {
    // A tab open across an upgrade may still have the old editor fields.
    for (const key of ["name", "editing", "open", "import", "reference", "sensitivity", "scopes"])
      forgetSessionState(`${draft}.${key}`)
  }, [draft])
  // A failed run's remedy arrives as `?variable=NAME&scope=build[&value=…]`
  // and opens the editor on it: an existing variable with the scope its step
  // lacked added, or a new one with the value the server computed — a flag,
  // never a secret. A check's finding can arrive as `&without=build` instead,
  // opening the variable with that scope taken away (a linked database's
  // build scope no build read needs). The address is what the editor opens
  // on, and is then dropped so a reload does not open it again.
  const search = useSearchParams()
  const remedy = !compact && canEdit ? search.get("variable") : null
  const remedyScope = SCOPES.find((entry) => entry.scope === search.get("scope"))?.scope
  const remedyWithout = SCOPES.find((entry) => entry.scope === search.get("without"))?.scope
  const remedyTarget = remedy
    ? configuration.variables.find((variable) => variable.name === remedy)
    : undefined
  const remedyValue = remedy && !remedyTarget ? (search.get("value") ?? "") : ""
  const [editorOpen, setEditorOpen] = useMemoryState(`${draft}.open`, false, remedy ? true : null)
  const [importOpen, setImportOpen] = useMemoryState(`${draft}.import`, false)
  const [name, setName] = useMemoryState(`${draft}.name`, "", remedy)
  const [input, setInput] = useMemoryState(
    `${draft}.input`,
    variableInput(),
    remedy ? variableInput(remedyTarget, remedyValue) : null,
  )
  const { reference } = input
  const mode = reference ? "target" : "literal"
  const { value, sensitivity } = input[mode]
  const [valueError, setValueError] = useState("")
  const [shown, setShown] = useState(false)
  const setValue = (value: string, type: Sensitivity = sensitivity) => {
    setInput((current) => ({ ...current, [mode]: { value, sensitivity: type } }))
    setValueError("")
  }
  const setSensitivity = (next: Sensitivity) => setValue(value, next)
  const [scopes, setScopes] = useMemoryState<Scope[]>(
    `${draft}.scopes`,
    ["runtime"],
    remedy
      ? [
          ...new Set([...(remedyTarget?.scopes ?? []), ...(remedyScope ? [remedyScope] : [])]),
        ].filter((scope) => scope !== remedyWithout)
      : null,
  )
  useEffect(() => {
    if (remedy) router.replace(window.location.pathname, { scroll: false })
  }, [remedy, router])
  const [query, setQuery] = useSessionState(`${draft}.query`, "")
  const [filter, setFilter] = useSessionState<Filter>(`${draft}.filter`, "all")
  const [busy, setBusy] = useState("")
  const [error, setError] = useState("")
  const [revealed, setRevealed] = useState<Record<string, string>>({})
  const [generated, setGenerated] = useState<{ name: string; value: string }>()
  // A draft can outlive a refresh. Only resume it against the version it
  // came from, even when another operator changed the same name.
  const [editTarget, setEditTarget] = useMemoryState<
    Pick<DeploymentVariable, "name" | "revision"> | undefined
  >(
    `${draft}.editing`,
    undefined,
    remedy ? { name: remedyTarget?.name ?? "", revision: remedyTarget?.revision ?? 0 } : null,
  )
  const editingName = editTarget?.name
  const [revealingIntoForm, setRevealingIntoForm] = useState(false)
  // Reveal/rotate/remove all write with `configuration.revision`, which only
  // updates once the read behind it refreshes; a row action's own error goes
  // to a toast, never into the editor.
  const [rowBusy, setRowBusy] = useState("")

  const base = `/deploy/${projectId}/environments/${environmentId}/variables`
  const variables = configuration.variables

  // The databases the typed references point at, read only when there is a
  // reference to draw or one is being typed — in the sheet, or in the inline
  // editor `compact` keeps open above the list.
  const needsLinks =
    variables.some((variable) => variable.reference?.kind === "database") ||
    ((compact || editorOpen) && reference)
  const links = usePoll(
    (signal) =>
      get<DeploymentDatabaseLink[]>(
        `/deploy/${projectId}/environments/${environmentId}/database-links`,
        undefined,
        signal,
      ),
    15000,
    [projectId, environmentId],
    { enabled: needsLinks },
  )
  const linkFor = (variable: DeploymentVariable) =>
    variable.reference?.kind === "database"
      ? links.data?.find(
          (link) => String(link.connectionId) === variable.reference?.target.split(".")[0],
        )
      : undefined
  const productOf = (variable: DeploymentVariable) =>
    linkFor(variable)?.driver ?? variableProduct(variable.name)

  const pendingChange = new Map(
    configuration.pending.changes
      .filter((change) => change.kind === "variable")
      .map((change) => [change.name, change.change]),
  )
  const removed = [...pendingChange]
    .filter(([, change]) => change === "removed")
    .map(([changed]) => changed)
    .filter((changed) => !variables.some((variable) => variable.name === changed))

  const hueOf = prefixHues(variables.map((variable) => variable.name))

  const toggleScope = (scope: Scope, checked: boolean) =>
    setScopes((current) =>
      checked ? [...new Set([...current, scope])] : current.filter((item) => item !== scope),
    )

  // A name the framework compiles into the bundle is build input and public:
  // left at the runtime-only default it built as undefined, silently, while
  // the server saw the value. Only an untouched default is moved, and static
  // output, which has no runtime to read anything, takes the build alone.
  const staticOutput =
    configuration.build.method === "static" ||
    (configuration.build.method === "recipe" && Boolean(configuration.build.outputDirectory))
  const changeName = (next: string) => {
    setName(next)
    if (!editingName && browserInlined(next) && scopes.length === 1 && scopes[0] === "runtime") {
      setScopes(staticOutput ? ["build"] : ["runtime", "build"])
      setSensitivity("plain")
    }
  }

  const resetForm = () => {
    setName("")
    setInput(variableInput())
    setValueError("")
    setShown(false)
    setScopes(["runtime"])
    setError("")
    setEditTarget(undefined)
  }

  const openEditor = () => {
    if (editingName) resetForm()
    setEditorOpen(true)
  }

  const editorBusy = Boolean(busy || rowBusy) || revealingIntoForm
  const closeEditor = () => {
    if (editorBusy) return
    resetForm()
    setEditorOpen(false)
  }

  const mutate = async (label: string, action: () => Promise<void>) => {
    setBusy(label)
    setError("")
    try {
      await action()
      onChanged()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught))
    } finally {
      setBusy("")
    }
  }

  // Row actions share `configuration.revision` with the editor, which only
  // catches up once the read behind it refreshes — two quick actions can each
  // read the same now-stale revision. Retrying once against a freshly-read
  // revision turns a spurious `revision_conflict` into a press that worked.
  const withCurrentRevision = async (action: (revision: number) => Promise<void>) => {
    try {
      await action(configuration.revision)
    } catch (caught) {
      if (!(caught instanceof ApiError) || caught.code !== "revision_conflict") throw caught
      const latest = await get<DeploymentEnvironmentConfiguration>(
        `/deploy/${projectId}/environments/${environmentId}/configuration`,
      )
      await action(latest.revision)
    }
  }

  const save = (event: FormEvent) => {
    event.preventDefault()
    if (editorBusy) return
    if (editingName && (!editing || editing.revision !== editTarget?.revision)) {
      setError("This variable changed. Cancel and open it again before saving.")
      return
    }
    if (!name.trim() || scopes.length === 0) {
      setError("Enter a variable name and choose at least one scope.")
      return
    }
    if (reference && !value.trim()) {
      setValueError("Enter or choose a reference.")
      return
    }
    // A literal edit starts empty. Saving it untouched would wipe the stored value.
    if (editingName && !reference && !value.trim()) {
      setValueError("Enter the value again — the dashboard does not read it back.")
      return
    }
    setValueError("")
    void mutate("save", async () => {
      await put(`${base}/${encodeURIComponent(name.trim())}`, {
        revision: configuration.revision,
        ...(reference ? { reference: value.trim() } : { value }),
        sensitivity,
        scopes,
      })
      clearStoredValues([name.trim()])
      notify.success("Variable saved", { description: "It is pending until the next deployment." })
      resetForm()
      setEditorOpen(false)
    })
  }

  const generate = () => {
    if (editorBusy) return
    if (!name.trim() || scopes.length === 0) {
      setError("Enter a variable name and choose at least one scope.")
      return
    }
    void mutate("generate", async () => {
      const result = await post<{ generatedValue: string }>(
        `${base}/${encodeURIComponent(name.trim())}/generate`,
        { revision: configuration.revision, scopes },
      )
      clearStoredValues([name.trim()])
      setGenerated({ name: name.trim(), value: result.generatedValue })
      resetForm()
      setEditorOpen(false)
    })
  }

  const readValue = (variable: DeploymentVariable) =>
    get<{ value: string }>(`${base}/${encodeURIComponent(variable.name)}/reveal`)

  const reveal = async (variable: DeploymentVariable) => {
    setRowBusy(`reveal-${variable.name}`)
    try {
      const result = await readValue(variable)
      setRevealed((current) => ({ ...current, [variable.name]: result.value }))
    } catch (caught) {
      notify.error(`Could not reveal ${variable.name}`, caught)
    } finally {
      setRowBusy("")
    }
  }

  const hide = (names: string[]) =>
    setRevealed((current) => {
      const next = { ...current }
      for (const key of names) delete next[key]
      return next
    })

  const clearStoredValues = (names: string[]) => {
    hide(names)
    setGenerated((current) => (current && names.includes(current.name) ? undefined : current))
  }

  // Back can leave either Add or Edit open in memory. Both save to the typed name.
  const invalidate = (names: string[]) => {
    clearStoredValues(names)
    if (names.includes(name.trim())) resetForm()
    onChanged()
  }

  // Copies without drawing: the value goes to the clipboard and never onto
  // the screen someone may be sharing.
  const copyValue = async (variable: DeploymentVariable) => {
    setRowBusy(`copy-${variable.name}`)
    try {
      const result = await readValue(variable)
      await copyText(result.value, `${variable.name} copied`)
    } catch (caught) {
      notify.error(`Could not copy ${variable.name}`, caught)
    } finally {
      setRowBusy("")
    }
  }

  const rotate = async (variable: DeploymentVariable) => {
    setRowBusy(`rotate-${variable.name}`)
    try {
      await withCurrentRevision(async (revision) => {
        const result = await post<{ generatedValue: string }>(
          `${base}/${encodeURIComponent(variable.name)}/rotate`,
          { revision },
        )
        invalidate([variable.name])
        setGenerated({ name: variable.name, value: result.generatedValue })
      })
    } catch (caught) {
      notify.error(`Could not rotate ${variable.name}`, caught)
    } finally {
      setRowBusy("")
    }
  }

  const loadIntoForm = (variable: DeploymentVariable) => {
    if (!compact && editingName === variable.name && editTarget?.revision === variable.revision) {
      setEditorOpen(true)
      return
    }
    setName(variable.name)
    setInput(variableInput(variable))
    setShown(false)
    setScopes(variable.scopes)
    setError("")
    setValueError("")
    setEditTarget({ name: variable.name, revision: variable.revision })
    if (!compact) setEditorOpen(true)
  }

  const revealIntoForm = async () => {
    if (!editingName) return
    setRevealingIntoForm(true)
    try {
      const result = await get<{ value: string }>(
        `${base}/${encodeURIComponent(editingName)}/reveal`,
      )
      setValue(result.value)
    } catch (caught) {
      notify.error(`Could not reveal ${editingName}`, caught)
    } finally {
      setRevealingIntoForm(false)
    }
  }

  const removeVariable = (variable: DeploymentVariable) =>
    confirm({
      title: `Remove ${variable.name}`,
      confirmLabel: "Remove variable",
      subject: {
        mark: <VariableMark variable={variable} product={productOf(variable)} />,
        name: <span className="font-mono">{variable.name}</span>,
        facts: (
          <>
            <FormFact label="Reaches">{scopeWords(variable.scopes)}</FormFact>
            <FormFact label="Set">
              {relativeTime(variable.createdAt)} by {variable.createdBy}
            </FormFact>
          </>
        ),
      },
      description:
        "The desired plan will stop including this variable. The live release remains unchanged until deployment.",
      action: async () => {
        setRowBusy(`remove-${variable.name}`)
        try {
          await withCurrentRevision((revision) =>
            del(`${base}/${encodeURIComponent(variable.name)}`, { body: { revision } }),
          )
          invalidate([variable.name])
        } finally {
          setRowBusy("")
        }
      },
    })

  const verbsFor = (variable: DeploymentVariable): Verb[] => {
    const isRevealed = revealed[variable.name] !== undefined
    // Any one row action in flight disables the rest: two quick actions
    // otherwise race the revision refresh into a conflict.
    const verbs: Verb[] = [
      {
        key: "reveal",
        label: isRevealed ? "Hide" : "Reveal",
        icon: isRevealed ? EyeOff : Eye,
        inline: true,
        disabled: editorBusy,
        run: () => (isRevealed ? hide([variable.name]) : void reveal(variable)),
      },
    ]
    // Inline whether or not the value is showing, so the row's edge is one
    // width on every row and revealing a value moves nothing.
    verbs.push({
      key: "copy",
      label: `Copy ${variable.name}`,
      icon: Copy,
      inline: true,
      disabled: editorBusy,
      run: () => void copyValue(variable),
    })
    if (canEdit)
      verbs.push({
        key: "edit",
        label: "Edit",
        icon: Pencil,
        disabled: editorBusy,
        run: () => loadIntoForm(variable),
      })
    // Compact is a preview environment inside the Automation page: the
    // project's Databases page is not where its links live.
    if (variable.reference?.kind === "database" && !compact)
      verbs.push({
        key: "database",
        label: "Open the database",
        icon: Database,
        run: () => router.push(`/deploy/${projectId}/settings/databases`),
      })
    if (canEdit) {
      if (variable.sensitivity === "secret")
        verbs.push({
          key: "rotate",
          label: "Rotate",
          icon: RefreshClockwise,
          progressive: "Rotating…",
          disabled: editorBusy,
          run: () => void rotate(variable),
        })
      verbs.push({
        key: "remove",
        label: "Remove",
        icon: Trash,
        danger: true,
        disabled: editorBusy,
        run: () => removeVariable(variable),
      })
    }
    return verbs
  }

  const needle = query.trim().toLowerCase()
  const active = FILTERS.find((item) => item.key === filter) ?? FILTERS[0]
  const sorted = [...variables].sort((a, b) => a.name.localeCompare(b.name))
  const filtered = sorted.filter(
    (variable) => active.test(variable) && variable.name.toLowerCase().includes(needle),
  )
  const nameProblem = name && !NAME.test(name.trim())
  const exists =
    !editingName && variables.some((variable) => variable.name === name.trim().toUpperCase())
  const editing = editingName
    ? variables.find((variable) => variable.name === editingName)
    : undefined

  const editorFields = (
    <fieldset disabled={editorBusy} className="min-w-0 space-y-6">
      <VariableSubject
        name={name.trim()}
        sensitivity={sensitivity}
        product={editing ? productOf(editing) : variableProduct(name.trim())}
        editing={editing}
      />
      {/* No section head: the sheet's title already says what this is. An
          existing variable is named by the subject above: the name is the
          address it is saved under, and a new name is a new variable.

          A hint that arrives while typing — the name exists, the value points
          at localhost — is news about what was just typed, so it rises in
          once, keyed on which hint it is, rather than on every keystroke. */}
      <div className="min-w-0 space-y-4">
        <div className="grid min-w-0 gap-4 sm:grid-cols-main-end">
          {!editingName && (
            <Field
              label="Variable name"
              htmlFor="variable-name"
              error={
                nameProblem
                  ? "Use a letter or underscore first, then up to 127 letters, numbers or underscores."
                  : undefined
              }
              hint={
                exists ? (
                  <span key="exists" className="block animate-rise">
                    {name.trim()} exists — saving replaces its value and scopes.
                  </span>
                ) : browserInlined(name.trim()) ? (
                  <span key="browser" className="block animate-rise">
                    Compiled into the browser bundle: public, and read while the build runs.
                  </span>
                ) : undefined
              }
            >
              <Input
                id="variable-name"
                value={name}
                onChange={(event) => changeName(event.target.value.toUpperCase())}
                {...NOT_A_SIGN_IN}
                spellCheck={false}
                placeholder="STRIPE_SECRET_KEY"
                className="font-mono"
              />
            </Field>
          )}
          <Field label="Type">
            <ValueType value={sensitivity} onChange={setSensitivity} />
          </Field>
        </div>
        <Field
          label={
            <span key={reference ? "reference" : "value"} className="block animate-rise">
              {reference ? "Typed reference" : "Value"}
            </span>
          }
          htmlFor="variable-value"
          className="@container/input-actions"
          // When it resolves is background, not something to know mid-typing;
          // the placeholder already shows the shape it takes.
          info={reference ? "Resolved when the release starts." : undefined}
          hint={reference ? undefined : valueHint(name, value, Boolean(editingName))}
          error={valueError || undefined}
        >
          <InputGroup>
            <InputGroupInput
              key={mode}
              id="variable-value"
              {...secretValueField(!reference && sensitivity === "secret" && !shown)}
              value={value}
              onChange={(event) => setValue(event.target.value)}
              aria-invalid={Boolean(valueError)}
              placeholder={reference ? "${{database.11}}" : undefined}
            />
            <InputGroupAddon align="inline-end" className="gap-0 p-0">
              {!reference && sensitivity === "secret" && value && (
                <InputGroupButton
                  aria-label={shown ? "Hide value" : "Show value"}
                  onClick={() => setShown(!shown)}
                >
                  {shown ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
                </InputGroupButton>
              )}
              {!reference && editingName && !value && (
                <InputGroupButton
                  aria-label="Reveal current value"
                  pending={revealingIntoForm}
                  onClick={() => void revealIntoForm()}
                >
                  <Eye className="size-3.5" />
                  <span className="max-sm:hidden">Reveal current</span>
                </InputGroupButton>
              )}
              {!reference && !editingName && sensitivity === "secret" && (
                <InputGroupButton
                  aria-label="Generate secret"
                  pending={busy === "generate"}
                  disabled={Boolean(busy)}
                  onClick={generate}
                >
                  <Sparkles className="size-3.5" />
                  <span className="max-sm:hidden">Generate</span>
                </InputGroupButton>
              )}
              <InputGroupToggle
                icon={Linked}
                label="Reference"
                aria-label="Reference a stored value"
                pressed={reference}
                onPressedChange={(next) => {
                  setInput({ ...input, reference: next })
                  setShown(false)
                  setValueError("")
                }}
              />
            </InputGroupAddon>
          </InputGroup>
        </Field>
        {reference && (links.data?.length ?? 0) > 0 && (
          <ReferencePicker links={links.data ?? []} value={value} onChange={setValue} />
        )}
        {reference && (
          <SharedReferencePicker
            projectId={projectId}
            value={value}
            // Reading a secret requires the variable itself to be secret.
            onChange={(next, shared) =>
              setValue(next, shared === "secret" ? "secret" : sensitivity)
            }
          />
        )}
        {reference && (
          <StoreReferencePicker value={value} onChange={(next) => setValue(next, "secret")} />
        )}
      </div>
      {/* No count under the title: the three switches under it are the count. */}
      <FormSection title="Who can read it">
        <ScopeOptions scopes={scopes} onToggle={toggleScope} />
      </FormSection>
      {error && (
        <FormNote key={error} tone="danger" className="animate-rise">
          {error}
        </FormNote>
      )}
    </fieldset>
  )

  const submitLabel = editingName ? "Save variable" : "Add variable"

  // What the live release still carries but the desired plan no longer has —
  // under the empty state too, since removing the last variable is exactly
  // when the reader needs to see that the release has not caught up.
  const ghosts = removed.length > 0 && (
    <div className="space-y-2 pt-2">
      <GroupRule label="Removed · not live yet" count={removed.length} />
      <ul aria-label="Removed variables" className="divide-y divide-hairline">
        {removed.map((removedName) => (
          // No state at the row's end: "Removed · applies on the next
          // deployment" on every row was the group's rule said again. A row
          // rises as the remove that put it here lands.
          <li key={removedName} className="flex min-w-0 animate-rise items-center gap-3 py-2.5">
            <ProductLogo size="sm" fallback={Trash} />
            <span className="min-w-0 flex-1 truncate font-mono text-body text-muted-foreground line-through">
              {removedName}
            </span>
          </li>
        ))}
      </ul>
    </div>
  )

  const actions = canEdit && !compact && (
    <div className="flex flex-wrap justify-center gap-2">
      <Button size="sm" variant="outline" onClick={openEditor} disabled={editorBusy}>
        <Plus className="size-3.5" /> Add variable
      </Button>
      <Button size="sm" variant="outline" onClick={() => setImportOpen(true)} disabled={editorBusy}>
        <FileText className="size-3.5" /> Import .env
      </Button>
    </div>
  )
  const list =
    variables.length === 0 ? (
      <div className="min-w-0 space-y-4">
        <EmptyState
          icon={Key}
          title="No variables yet"
          description="Add a value and choose whether the build, the running app or release tasks can read it."
          action={actions}
        />
        {ghosts}
      </div>
    ) : (
      <div className="min-w-0 space-y-4">
        <VariableFilters
          variables={variables}
          query={query}
          setQuery={setQuery}
          filter={filter}
          setFilter={setFilter}
        />
        {filtered.length === 0 ? (
          <div className="flex animate-rise flex-col items-center gap-2 py-6">
            <EmptyNote className="py-0">No variables match.</EmptyNote>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setQuery("")
                setFilter("all")
              }}
            >
              Clear filters
            </Button>
          </div>
        ) : (
          // Keyed on the chip, so a filter narrowing the list lands its rows
          // again in their stagger rather than leaving the survivors standing
          // in the gaps; typing in the search does not, or every keystroke
          // would replay it.
          <ChoiceList key={filter} aria-label="Environment variables" className="space-y-1.5">
            {filtered.map((variable, index) => (
              <VariableRow
                key={variable.name}
                index={index}
                variable={variable}
                projectId={projectId}
                link={linkFor(variable)}
                product={productOf(variable)}
                hue={hueOf(variable.name)}
                change={pendingChange.get(variable.name)}
                revealed={revealed[variable.name]}
                rotating={rowBusy === `rotate-${variable.name}`}
                wide={wide}
                linkAt={compact ? "none" : touch ? "mark" : "value"}
                canEdit={canEdit && !editorBusy}
                onEdit={() => loadIntoForm(variable)}
                verbs={verbsFor(variable)}
              />
            ))}
          </ChoiceList>
        )}
        {filter === "all" && ghosts}
      </div>
    )

  // Keyed on the value, so a second rotation over a notice still showing the
  // first rises as the new value it is rather than repainting in place.
  const notice = generated && (
    <GeneratedNotice
      key={generated.value}
      generated={generated}
      onDismiss={() => setGenerated(undefined)}
    />
  )

  if (compact) {
    return (
      <div className="space-y-8">
        {notice}
        {canEdit && (
          <form onSubmit={save} className="space-y-4">
            {editorFields}
            <div className="flex flex-wrap justify-end gap-2">
              {editingName && (
                <Button type="button" variant="outline" onClick={resetForm} disabled={editorBusy}>
                  Cancel
                </Button>
              )}
              <Button type="submit" disabled={editorBusy} pending={busy === "save"}>
                {submitLabel}
              </Button>
            </div>
          </form>
        )}
        <FormSection title="Environment variables">
          <div ref={column} className="min-w-0">
            {list}
          </div>
        </FormSection>
        {dialog}
      </div>
    )
  }

  return (
    <>
      <SettingSection title="Environment variables" actions={variables.length > 0 && actions}>
        <div ref={column} className="min-w-0 space-y-5">
          {notice}
          {list}
        </div>
      </SettingSection>

      {/* The project's own shared values, read by any of its environments
          through a variable above — never by name on their own. */}
      <SharedVariables
        scope={{ kind: "project", projectId }}
        frame={({ actions, body }) => (
          <SettingSection id="project-variables" title="Project variables" actions={actions}>
            {body}
          </SettingSection>
        )}
      />

      <SidePanel
        open={editorOpen && canEdit}
        onOpenChange={(open) => (open ? setEditorOpen(true) : closeEditor())}
        onBack={() => {
          if (editorBusy) return
          // Back keeps this form in tab memory. Mask a revealed value on return.
          setShown(false)
          setEditorOpen(false)
        }}
        title={editingName ? "Edit variable" : "Add variable"}
        size="md"
        footer={
          <>
            <FormNote className="mr-auto max-sm:hidden">Applies on your next deployment</FormNote>
            <Button variant="outline" onClick={closeEditor} disabled={editorBusy}>
              Cancel
            </Button>
            <Button
              type="submit"
              form={EDITOR_FORM}
              disabled={editorBusy}
              pending={busy === "save"}
            >
              {submitLabel}
            </Button>
          </>
        }
      >
        <form id={EDITOR_FORM} onSubmit={save}>
          {editorFields}
        </form>
      </SidePanel>

      <ImportSheet
        open={importOpen && canEdit}
        onOpenChange={setImportOpen}
        draft={draft}
        base={base}
        configuration={configuration}
        onImported={invalidate}
      />
      {dialog}
    </>
  )
}

function VariableFilters({
  variables,
  query,
  setQuery,
  filter,
  setFilter,
}: {
  variables: DeploymentVariable[]
  query: string
  setQuery: (next: string) => void
  filter: Filter
  setFilter: (next: Filter) => void
}) {
  // Let the chips take their natural width and fit search beside all eight.
  // On a phone search gets a full line before the chip strip.
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
      <SearchInput
        aria-label="Search variables"
        placeholder="Search…"
        containerClassName="sm:order-last sm:w-auto sm:min-w-32 sm:flex-1"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
      />
      <ChipStrip role="group" aria-label="Show">
        {FILTERS.map((item) => {
          const count = variables.filter(item.test).length
          // The chosen one stays even at zero: a filter kept for the tab
          // outlives what it matched, and the list saying "No variables
          // match" needs the chip that explains why.
          if (item.key !== "all" && count === 0 && filter !== item.key) return null
          return (
            <FilterChip
              key={item.key}
              selected={filter === item.key}
              onClick={() => setFilter(item.key)}
            >
              {item.label}
              <ChipCount className={cn(item.key === "pending" && "text-warning opacity-100")}>
                {count}
              </ChipCount>
            </FilterChip>
          )
        })}
      </ChipStrip>
    </div>
  )
}

/**
 * A variable in the list, one line wide: its mark, its name in the family's
 * hue, what it holds, where it reaches, and who set it as their face. The row's
 * edge is one width on every row, so down the list the names start on one edge
 * and the values on another; a state goes in the value's column so that it
 * cannot move either. Narrow, the value goes under the name and that is the
 * whole row: where it reaches is on the filter chips and in the editor, because
 * a third line left empty room under the mark on every row.
 *
 * Revealing a value swaps it for the mask in the same cell. The row is the same
 * height showing it as hiding it, at every width. When it was set is on the
 * face and in the editor: on every row it took the room the value needed.
 */
function VariableRow({
  variable,
  projectId,
  link,
  product,
  hue,
  change,
  revealed,
  rotating,
  wide,
  linkAt,
  canEdit,
  index,
  onEdit,
  verbs,
}: {
  variable: DeploymentVariable
  projectId: number
  link?: DeploymentDatabaseLink
  product?: string
  hue?: string
  change?: "added" | "changed" | "removed"
  revealed?: string
  rotating: boolean
  wide: boolean
  linkAt: "none" | "mark" | "value"
  canEdit: boolean
  index: number
  onEdit: () => void
  verbs: Verb[]
}) {
  // Each state its own key, so a rotation finishing into "Pending" or an
  // edit that adds Build arrives (§11) rather than being repainted in place.
  const state = rotating ? (
    <Status key="rotating" tone="running" label="Rotating…" className="animate-rise" />
  ) : variable.pending ? (
    // What kind of change is the page's strip's to say, and on one line those
    // words were taking the room the value needs.
    <span key={`pending-${change}`} title={change ? `Pending · ${change}` : undefined}>
      <Status tone="warning" label="Pending" className="animate-rise" />
    </span>
  ) : browserInlined(variable.name) && !variable.scopes.includes("build") ? (
    // The bundle is compiled while the build runs; a runtime-only value is
    // undefined in every visitor's browser however it is set here.
    <Status key="not-built" tone="warning" label="Not in the build" className="animate-rise" />
  ) : undefined
  // The state of the database a reference reads, where it is anything but
  // connected — a dot and its word (§4) among the row's states, not a bare
  // dot in the value's line where it read as a separator. Connected is the
  // quiet case, and Databases already draws it.
  const linkState = link && link.status !== "connected" && (
    <Status tone={LINK_STATUS[link.status].tone} label={LINK_STATUS[link.status].label} />
  )
  const setBy = (
    <span
      title={`Set ${relativeTime(variable.createdAt)} by ${variable.createdBy}`}
      className="inline-flex shrink-0"
    >
      <span className="sr-only">
        Set {relativeTime(variable.createdAt)} by {variable.createdBy}
      </span>
      <InitialsMark name={variable.createdBy} size="xs" className="size-4" />
    </span>
  )
  // The two lines are only 18px apart. On touch the mark has its own press
  // beside Edit, so following a reference never opens the editor by mistake.
  const mark = <VariableMark variable={variable} product={product} />
  const source =
    linkAt !== "none" && revealed === undefined
      ? referenceSource(variable.reference, link, projectId)
      : undefined
  const value =
    revealed !== undefined ? (
      <RevealedValue name={variable.name} value={revealed} />
    ) : (
      <span className="block h-4 truncate leading-4 @max-3xs/choice:h-auto @max-3xs/choice:whitespace-normal">
        <ValueLine
          variable={variable}
          link={link}
          href={linkAt === "value" ? source?.href : undefined}
        />
      </span>
    )
  return (
    <ChoiceRow
      index={index}
      verb={`Edit ${variable.name}`}
      disabled={!canEdit}
      onSelect={onEdit}
      busy={rotating}
      leading={
        linkAt === "mark" && source ? (
          <Link
            href={source.href}
            aria-label={source.name}
            className="hit-area inline-flex rounded-lg focus-ring"
          >
            {mark}
            <Linked
              aria-hidden
              className="absolute -right-1 -bottom-1 size-4 rounded-full bg-card p-0.5"
            />
          </Link>
        ) : (
          mark
        )
      }
      title={<VariableName name={variable.name} hue={hue} />}
      columns={wide}
      className={cn(
        wide ? "min-h-11 py-1.5" : "py-2",
        revealed === undefined && "pointer-coarse:[&_[data-slot=choice-press]]:-inset-y-3",
      )}
      description={
        <span className="flex min-w-0 items-center gap-2 @max-3xs/choice:flex-wrap @max-3xs/choice:gap-y-1">
          <span className="min-w-0 flex-1 @max-3xs/choice:basis-full">{value}</span>
          {linkState}
          {state}
          {!wide && <span className="sr-only">Reaches {scopeWords(variable.scopes)}</span>}
        </span>
      }
      trailing={
        wide ? (
          <>
            <Reach scopes={variable.scopes} />
            {setBy}
          </>
        ) : undefined
      }
      actions={<VerbActions dim verbs={verbs} menuLabel={`Actions for ${variable.name}`} />}
    />
  )
}

/** A name in monospace, its shared prefix in the family's hue. */
function VariableName({ name, hue }: { name: string; hue?: string }) {
  if (!hue) return <span className="font-mono">{name}</span>
  const cut = name.indexOf("_")
  return (
    <span className="font-mono">
      <span style={{ color: hue }}>{name.slice(0, cut)}</span>
      {name.slice(cut)}
    </span>
  )
}

function referenceSource(
  reference: DeploymentVariable["reference"],
  link: DeploymentDatabaseLink | undefined,
  projectId: number,
) {
  if (!reference) return
  const { kind, target } = reference
  if (kind === "database" && link)
    return { name: link.name, href: `/deploy/${projectId}/settings/databases` }
  if (kind === "server" || kind === "project")
    return {
      name: `${kind}.${target}`,
      href:
        kind === "server"
          ? "/deploy/variables"
          : `/deploy/${projectId}/settings/variables#project-variables`,
    }
  if (kind === "store") {
    const store = parseStoreTarget(target)
    if (store) return { name: store.store, href: "/deploy/secret-stores" }
  }
}

/**
 * What the variable holds: a mask, or what it reads. What kind of reference it
 * is goes to a reader by name; the glyph already says so to everyone else.
 */
function ValueLine({
  variable,
  link,
  href,
}: {
  variable: DeploymentVariable
  link?: DeploymentDatabaseLink
  href?: string
}) {
  const reference = variable.reference
  return (
    <>
      {reference?.kind === "database" ? (
        link ? (
          <>
            <ProductGlyph id={link.driver} className="inline-block align-[-2px]" />{" "}
            {!href ? (
              <span className="text-foreground">{link.name}</span>
            ) : (
              <Link href={href} className="rounded-sm text-foreground focus-ring hover:underline">
                {link.name}
              </Link>
            )}
            <span className="sr-only"> · reference</span>
          </>
        ) : (
          <>database #{reference.target} · reference</>
        )
      ) : reference && (reference.kind === "server" || reference.kind === "project") ? (
        <>
          <Linked className="inline-block size-3 align-[-1px]" />{" "}
          {!href ? (
            <span className="font-mono text-foreground">
              {reference.kind}.{reference.target}
            </span>
          ) : (
            <Link
              href={href}
              className="rounded-sm font-mono text-foreground focus-ring hover:underline"
            >
              {reference.kind}.{reference.target}
            </Link>
          )}
          <span className="sr-only"> · shared</span>
        </>
      ) : reference?.kind === "store" ? (
        <>
          <StoreReferenceLabel target={reference.target} compact={!href} />
          <span className="sr-only"> · secret store</span>
        </>
      ) : reference ? (
        <>
          <Key className="inline-block size-3 align-[-1px]" />{" "}
          <span className="font-mono">
            {reference.kind}.{reference.target}
          </span>
        </>
      ) : (
        <span className="font-mono">{variable.masked}</span>
      )}
    </>
  )
}

/**
 * The three places a variable can reach, always in the same three slots: the
 * ones it reaches in the foreground, the ones it does not in the tag's own
 * faint ink (never faded by opacity, which failed contrast), so a column of
 * rows reads down as a matrix. A reader hears the reached ones by name.
 * A slot is keyed on whether it is lit, so the one an edit just turned on or
 * off lands in its new state instead of blinking into it.
 */
function Reach({ scopes }: { scopes: Scope[] }) {
  return (
    <span className="flex shrink-0 items-center gap-2.5">
      <span className="sr-only">Reaches {scopeWords(scopes)}</span>
      {SCOPES.map((item) => {
        const lit = scopes.includes(item.scope)
        return (
          <span key={`${item.scope}-${lit}`} aria-hidden className="inline-flex animate-rise">
            <Tag className={cn(lit && "text-foreground")}>{item.slot}</Tag>
          </span>
        )
      })}
    </span>
  )
}

function scopeWords(scopes: Scope[]) {
  return SCOPES.filter((item) => scopes.includes(item.scope))
    .map((item) => item.word)
    .join(", ")
}

/**
 * The editor opens on the thing it writes (the sheet anatomy's first rule):
 * the mark the row will carry, which changes as the name is typed —
 * `STRIPE_` is Stripe before the key is finished — the name, and for an
 * existing variable when and by whom it was last set. A new one has no facts
 * yet: its type is the toggle under it and when it applies is the footer's.
 */
function VariableSubject({
  name,
  sensitivity,
  product,
  editing,
}: {
  name: string
  sensitivity: Sensitivity
  product?: string
  editing?: DeploymentVariable
}) {
  return (
    <div className="flex min-w-0 items-center gap-3">
      {/* Keyed on what it draws, so the mark swapping as the name is typed
          lands as the new mark rather than flickering between two. */}
      <span key={product ?? sensitivity} className="flex shrink-0 animate-rise">
        <VariableMark variable={{ sensitivity }} product={product} />
      </span>
      <div className="min-w-0 space-y-0.5">
        <p
          className={cn(
            "truncate font-mono text-body font-medium",
            !name && "font-sans text-muted-foreground",
          )}
        >
          {name || "New variable"}
        </p>
        {editing && (
          <FormFacts>
            <FormFact label="Revision">{editing.revision}</FormFact>
            <FormFact label="Set">
              {relativeTime(editing.createdAt)} by {editing.createdBy}
            </FormFact>
          </FormFacts>
        )}
      </div>
    </div>
  )
}

function ScopeOptions({
  scopes,
  onToggle,
}: {
  scopes: Scope[]
  onToggle: (scope: Scope, checked: boolean) => void
}) {
  return (
    <OptionList>
      {SCOPES.map((item) => (
        <OptionRow
          key={item.scope}
          title={item.title}
          checked={scopes.includes(item.scope)}
          onCheckedChange={(checked) => onToggle(item.scope, checked)}
        />
      ))}
    </OptionList>
  )
}

/**
 * A database this environment links, chosen by name rather than typed as
 * `${{database.11}}` — the literal the field still takes for every other kind
 * of stored value.
 */
function ReferencePicker({
  links,
  value,
  onChange,
}: {
  links: DeploymentDatabaseLink[]
  value: string
  onChange: (value: string) => void
}) {
  const match = /^\$\{\{database\.(\d+)(\.pooled)?\}\}$/.exec(value.trim())
  const chosen = match?.[1] ?? ""
  const pooled = Boolean(match?.[2])
  const linked = links.find((link) => String(link.connectionId) === chosen)
  return (
    // The Reference toggle reveals it, so it rises in under the field.
    <div className="animate-rise space-y-3">
      <Field label="Linked database" htmlFor="variable-reference">
        <Select
          value={chosen}
          onValueChange={(id) => onChange(`\${{database.${id}}}`)}
          id="variable-reference"
          className="w-full"
          placeholder="Choose a linked database"
        >
          {links.map((link) => (
            <SelectItem
              key={link.connectionId}
              value={String(link.connectionId)}
              hint={
                <span aria-hidden className="font-mono">
                  {link.hostname}
                </span>
              }
            >
              <ProductGlyph id={link.driver} />
              {link.name}
            </SelectItem>
          ))}
        </Select>
      </Field>
      {linked?.pooler && (
        <OptionList>
          <OptionRow
            title="Connect through the connection pooler"
            hint="PgBouncer shares a few server connections between many clients. The variable holds the pooled reference."
            checked={pooled}
            onCheckedChange={(on) => onChange(`\${{database.${chosen}${on ? ".pooled" : ""}}}`)}
          />
        </OptionList>
      )}
    </div>
  )
}

/** The verdict on a name the import leaves out because the deployment sets it. */
const LEFT_OUT = "left out · set by the deployment"

type ImportVerdict = {
  name: string
  line: number
  value: string
  tone: DotTone
  label: string
  refused: boolean
}

/**
 * A pasted `.env`, read before it is imported.
 *
 * It was a textarea folded into the add-variable form, sharing that form's
 * type and scopes — so a single variable's half-typed choices were silently
 * applied to forty names — with nothing saying what the import would add,
 * replace or refuse until it had. It has its own sheet, its own type and
 * scopes (secret and runtime until changed, the import's own defaults), and
 * a list of every name in the paste with what importing it does: read here
 * as it is typed, then from the server's own dry run, which also knows which
 * values are unchanged. One refused name refuses the whole import, so the
 * command waits until there are none.
 */
function ImportSheet({
  open,
  onOpenChange,
  draft,
  base,
  configuration,
  onImported,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  draft: string
  base: string
  configuration: DeploymentEnvironmentConfiguration
  onImported: (names: string[]) => void
}) {
  const [dotenv, setDotenv] = useMemoryState(`${draft}.dotenv`, "")
  const [sensitivity, setSensitivity] = useMemoryState<Sensitivity>(
    `${draft}.import.sensitivity`,
    "secret",
  )
  const [scopes, setScopes] = useMemoryState<Scope[]>(`${draft}.import.scopes`, ["runtime"])
  const [importing, setImporting] = useState(false)
  const [error, setError] = useState("")
  const [preview, setPreview] = useState<{
    key: string
    answer?: DeploymentDotenvImportPreview
    refusal?: string
  }>()
  const file = useRef<HTMLInputElement>(null)

  const reading = useMemo(() => readDotenv(dotenv), [dotenv])
  const browserNames = Array.from(
    dotenv.matchAll(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/gm),
    (match) => match[1],
  ).filter((entry) => browserInlined(entry))
  // A Compose file may interpolate ${PORT} itself, so its stack keeps what
  // the paste says unless the reader leaves it out.
  const [keepPlatform, setKeepPlatform] = useState(configuration.build.method === "compose")
  const platform = reading.entries.filter(isPlatformEntry).map((entry) => entry.name)
  const skip = keepPlatform ? [] : platform
  const body = {
    revision: configuration.revision,
    dotenv,
    sensitivity,
    scopes,
    ...(skip.length ? { skip } : {}),
  }
  const key = JSON.stringify(body)
  const ready = open && dotenv.trim() !== "" && scopes.length > 0 && !reading.error

  // The server's answer, asked once the paste has settled — each dry run is
  // an audited read of the stored values, so it is not asked on every pause
  // in typing. Keyed on the exact body it answered, so a verdict on a paste
  // that has since changed is never drawn beside the new one.
  useEffect(() => {
    if (!ready) return
    const controller = new AbortController()
    const timer = setTimeout(() => {
      post<DeploymentDotenvImportPreview>(`${base}/import`, JSON.parse(key), {
        query: { dryRun: 1 },
        signal: controller.signal,
      })
        .then((answer) => setPreview({ key, answer }))
        .catch((caught) => {
          if (controller.signal.aborted) return
          // Input the import would refuse as a whole — a reference cycle, a
          // type or scope it does not take — comes back as the import's own
          // error, and is the reason Import cannot be pressed. Anything else
          // (the server unreachable, a stale revision) says nothing about the
          // paste: the client's reading stands in, and the import itself is
          // still the authority.
          if (caught instanceof ApiError && (caught.status === 400 || caught.status === 422))
            setPreview({ key, refusal: caught.message })
        })
    }, 800)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [ready, key, base])

  const existing = new Set(configuration.variables.map((variable) => variable.name))
  const hueOf = prefixHues([...existing, ...reading.entries.map((entry) => entry.name)])
  const server = preview?.key === key ? preview.answer : undefined
  const refusedWhole = ready && preview?.key === key ? preview.refusal : undefined
  const verdicts: ImportVerdict[] = reading.entries.map((entry) => {
    const answer = server?.variables.find(
      (item) => item.name === entry.name && item.line === entry.line,
    )
    const refusal = answer?.reason ?? entry.refused
    if (answer?.change === "refused" || refusal)
      return {
        ...entry,
        tone: "danger",
        label: `refused · ${REFUSAL_WORD[refusal ?? "invalid_name"]}`,
        refused: true,
      }
    if (answer?.change === "skipped" || (!answer && skip.includes(entry.name)))
      return { ...entry, tone: "stopped", label: LEFT_OUT, refused: false }
    if (answer?.change === "unchanged")
      return { ...entry, tone: "stopped", label: "unchanged", refused: false }
    if (answer?.change === "changed" || (!answer && existing.has(entry.name)))
      return { ...entry, tone: "warning", label: "replaces the current value", refused: false }
    return { ...entry, tone: "running", label: "new", refused: false }
  })
  const count = (label: string) => verdicts.filter((verdict) => verdict.label === label).length
  const refused = verdicts.filter((verdict) => verdict.refused).length
  // Each count in the colour of the verdict it counts, so the refusal that
  // holds Import back is found in the footer beside it.
  const counts: { key: string; count: number; className?: string }[] = [
    { key: "new", count: count("new") },
    { key: "replaced", count: count("replaces the current value"), className: "text-warning" },
    { key: "unchanged", count: count("unchanged") },
    { key: "left out", count: count(LEFT_OUT) },
    { key: "refused", count: refused, className: "text-destructive" },
  ]

  const close = () => {
    if (importing) return
    setError("")
    onOpenChange(false)
  }

  const importDotenv = async () => {
    if (importing) return
    if (!dotenv.trim() || scopes.length === 0) {
      setError("Paste dotenv values and choose at least one scope.")
      return
    }
    setImporting(true)
    setError("")
    try {
      await post(`${base}/import`, body)
      notify.success("Variables imported", {
        description: "Values remain masked in the list.",
      })
      setDotenv("")
      setPreview(undefined)
      onImported(reading.entries.map((entry) => entry.name).filter((key) => !skip.includes(key)))
      onOpenChange(false)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught))
    } finally {
      setImporting(false)
    }
  }

  const choose = (picked: File | undefined) => {
    if (!picked) return
    void picked.text().then(setDotenv)
  }

  return (
    <SidePanel
      open={open}
      onOpenChange={(next) => (next ? onOpenChange(true) : close())}
      title="Import a .env"
      description="Paste or choose a dotenv file; every name in it is listed with what importing it does."
      size="lg"
      footer={
        <>
          {verdicts.length > 0 && (
            <FormNote className="numeric mr-auto max-sm:basis-full">
              {plural(verdicts.length, "variable")}
              {counts
                .filter((part) => part.count > 0)
                .map((part) => (
                  <span key={part.key}>
                    {" · "}
                    <span className={part.className}>
                      {part.count} {part.key}
                    </span>
                  </span>
                ))}
            </FormNote>
          )}
          <Button variant="outline" onClick={close} disabled={importing}>
            Cancel
          </Button>
          <Button
            onClick={() => void importDotenv()}
            pending={importing}
            disabled={
              verdicts.length === 0 ||
              verdicts.every((verdict) => verdict.label === LEFT_OUT) ||
              refused > 0 ||
              Boolean(reading.error || refusedWhole)
            }
          >
            Import variables
          </Button>
        </>
      }
    >
      <fieldset disabled={importing} className="min-w-0 space-y-6">
        <div className="flex min-w-0 items-center gap-3">
          <FileIcon entry={{ name: ".env", isDir: false, isSymlink: false }} className="size-8" />
          <div className="min-w-0 space-y-0.5">
            <p className="font-mono text-body font-medium">.env</p>
            <FormFacts>
              <FormFact label="Into">{configuration.variables.length} existing variables</FormFact>
              <FormFact label="Applies">on your next deployment</FormFact>
            </FormFacts>
          </div>
        </div>

        <FormSection title="Paste">
          {/* The placeholder shows the shape; what else the reading accepts
              is behind ⓘ, and a name given twice is refused in the list
              below as soon as it is pasted. */}
          <Field
            label="Dotenv values"
            htmlFor="dotenv-values"
            info="Comments, empty values and quoted multi-line values are read. A name given twice is refused."
            trailing={
              <Button
                type="button"
                size="xs"
                variant="outline"
                onClick={() => file.current?.click()}
              >
                <FileText className="size-3" /> Choose a file
              </Button>
            }
          >
            <Textarea
              id="dotenv-values"
              value={dotenv}
              onChange={(event) => setDotenv(event.target.value)}
              spellCheck={false}
              className="min-h-36 font-mono sm:text-xs"
              placeholder={'API_URL=https://api.example.test\nTOKEN="multiline\\nvalue"'}
            />
          </Field>
          <input
            ref={file}
            type="file"
            accept=".env,text/plain"
            className="hidden"
            onChange={(event) => {
              choose(event.target.files?.[0])
              event.target.value = ""
            }}
          />
        </FormSection>

        <FormSection title="What this imports">
          {reading.error && (
            <FormNote key={reading.error} tone="danger" className="animate-rise">
              {reading.error}
            </FormNote>
          )}
          {refusedWhole && (
            <FormNote key={refusedWhole} tone="danger" className="animate-rise">
              {refusedWhole}
            </FormNote>
          )}
          {verdicts.length === 0 ? (
            !reading.error && <EmptyNote>Names in the paste appear here.</EmptyNote>
          ) : (
            <ul aria-label="What this imports" className="divide-y divide-hairline">
              {verdicts.map((verdict) => (
                <li
                  key={`${verdict.line}-${verdict.name}`}
                  className="flex min-w-0 animate-rise items-center gap-3 py-2"
                >
                  <VariableMark
                    variable={{ sensitivity }}
                    product={variableProduct(verdict.name)}
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-body font-medium">
                      <VariableName name={verdict.name} hue={hueOf(verdict.name)} />
                    </span>
                    <span className="block truncate font-mono text-hint text-muted-foreground">
                      <span className="numeric">line {verdict.line}</span> ·{" "}
                      {sensitivity === "secret"
                        ? "••••••••"
                        : verdict.value.length > 40
                          ? `${verdict.value.slice(0, 40)}…`
                          : verdict.value || "empty"}
                    </span>
                  </span>
                  {/* The client's reading first, then the server's dry run:
                      a verdict that changes when that answer lands rises as
                      the new one. */}
                  <Status
                    key={verdict.label}
                    tone={verdict.tone}
                    label={verdict.label}
                    className="animate-rise"
                  />
                </li>
              ))}
            </ul>
          )}
          {platform.length > 0 && (
            <OptionList>
              <OptionRow
                title={`Leave out ${platform.join(" and ")}`}
                // The reason alone: "Left out because" before it was the title again.
                hint={`${platformReason(platform).replace(/^./, (first) => first.toUpperCase())}.`}
                checked={!keepPlatform}
                onCheckedChange={(checked) => setKeepPlatform(!checked)}
              />
            </OptionList>
          )}
        </FormSection>
        <FormSection title="Import as">
          <ValueType value={sensitivity} onChange={setSensitivity} />
          {/* Rises as Build is switched off under it, which is what brings it. */}
          {!scopes.includes("build") && browserNames.length > 0 && (
            <FormNote tone="warning" className="animate-rise">
              {browserNames.join(", ")} {browserNames.length === 1 ? "is" : "are"} compiled into the
              browser bundle — without Build{" "}
              {browserNames.length === 1 ? "it builds" : "they build"} as undefined.
            </FormNote>
          )}
          <ScopeOptions
            scopes={scopes}
            onToggle={(scope, checked) =>
              setScopes((current) =>
                checked
                  ? [...new Set([...current, scope])]
                  : current.filter((item) => item !== scope),
              )
            }
          />
        </FormSection>

        {error && (
          <FormNote key={error} tone="danger" className="animate-rise">
            {error}
          </FormNote>
        )}
      </fieldset>
    </SidePanel>
  )
}
