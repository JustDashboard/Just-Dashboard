"use client"

import { useState } from "react"
import { Lightning, Logs, Pause, Pencil, Play, Plus, Trash } from "@/components/icons"
import { ApiError, del, get, post, put } from "@/lib/api"
import { currentRow, editCurrent } from "@/lib/current-row"
import { plural, relativeTime } from "@/lib/format"
import { notify } from "@/lib/toast"
import { cn } from "@/lib/utils"
import { useAuth } from "@/hooks/use-auth"
import { usePoll } from "@/hooks/use-poll"
import type { DeploymentSummary, LogDrain, LogDrainKind, LogDrainStream } from "@/lib/types"
import { Page, PageContext } from "@/components/page"
import { Fact } from "@/components/fact-line"
import { IdentityHeader } from "@/components/identity-header"
import { Panel, PanelBody } from "@/components/panel"
import { EmptyNote, ErrorState } from "@/components/state"
import { Stale } from "@/components/stale"
import { SidePanel } from "@/components/side-panel"
import { Status } from "@/components/status-dot"
import { useConfirm } from "@/components/confirm-dialog"
import { ChoiceCard, ChoiceGrid, ProductCard } from "@/components/choice-card"
import { ChoiceList, ChoiceListSkeleton, ChoiceRow } from "@/components/choice-row"
import { Field, FieldRow, FormNote, FormSection, OptionList, OptionRow } from "@/components/form"
import { IconAction } from "@/components/icon-action"
import { ProductLogo } from "@/components/product-logo"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { VerbActions, type Verb } from "@/components/verbs"
import { ProjectMark } from "@/components/project-mark"
import { useFleet } from "@/components/deploy/use-fleet"
import {
  DRAIN_PRODUCT,
  drainFigure,
  drainStateWord,
  drainState,
  drainsState,
  uncopiedProjects,
} from "@/components/deploy/log-drain-state"
import {
  drainEndpointProblem,
  drainHealth,
  drainReach,
  traceLinkProblem,
  type DrainHeaderDraft,
} from "@/components/deploy/log-drains"
import { useColumnWidth } from "@/hooks/use-column-width"

const KINDS: {
  kind: LogDrainKind
  title: string
  short: string
  hint: string
  placeholder: string
}[] = [
  {
    kind: "otlp",
    title: "OpenTelemetry",
    short: "OTLP over HTTP",
    hint: "Send logs and traces to an OTLP collector or Grafana Cloud.",
    placeholder: "http://collector:4318",
  },
  {
    kind: "loki",
    title: "Grafana Loki",
    short: "Push API",
    hint: "Push logs to your own Loki server or Grafana Cloud Logs.",
    placeholder: "http://loki:3100",
  },
  {
    kind: "http",
    title: "JSON lines over HTTP",
    short: "over HTTP",
    hint: "Send one record per line to Vector, Fluent Bit, Logstash or Axiom.",
    placeholder: "https://api.axiom.co/v1/datasets/deploys/ingest",
  },
]

const KIND_TITLE: Record<LogDrainKind, string> = {
  otlp: "OpenTelemetry",
  loki: "Grafana Loki",
  http: "JSON lines",
}

const ENDPOINT_HINT: Record<LogDrainKind, string> = {
  otlp: "Use the base URL. We add /v1/logs and /v1/traces as needed.",
  loki: "We add /loki/api/v1/push if the URL doesn’t include it.",
  http: "Accepts gzip-compressed POST requests with application/x-ndjson.",
}

const SUGGESTED_HEADERS: Record<LogDrainKind, string[]> = {
  otlp: ["Authorization"],
  loki: ["Authorization", "X-Scope-OrgID"],
  http: ["Authorization"],
}

type Draft = {
  id?: number
  kind: LogDrainKind
  name: string
  endpoint: string
  enabled: boolean
  output: boolean
  requests: boolean
  /** Only an OpenTelemetry drain sends them. */
  traces: boolean
  traceUrl: string
  everyProject: boolean
  projects: number[]
  /** Undefined keeps the saved headers on an edit. */
  headers?: DrainHeaderDraft[]
}

function emptyDraft(kind: LogDrainKind): Draft {
  return {
    kind,
    name: "",
    endpoint: "",
    enabled: true,
    output: true,
    requests: true,
    traces: false,
    traceUrl: "",
    everyProject: true,
    projects: [],
    // No row until one is asked for: a collector on the local network often
    // takes no credential, and an empty row would hold Save back.
    headers: [],
  }
}

function draftOf(drain: LogDrain): Draft {
  return {
    id: drain.id,
    kind: drain.kind,
    name: drain.name,
    endpoint: drain.endpoint,
    enabled: drain.enabled,
    output: drain.streams.includes("output"),
    requests: drain.streams.includes("requests"),
    traces: drain.streams.includes("traces"),
    traceUrl: drain.traceUrl ?? "",
    everyProject: drain.projects.length === 0,
    projects: drain.projects,
  }
}

/**
 * Log drains: where deployments' output and requests are copied while they
 * happen. The identity line counts drains and queued records. One card per
 * drain — where it sends and what, a dot and a word for how it is doing, and
 * the one figure that matters most — and under them the projects no drain
 * copies. Press the status for the destination's reply. The sheet asks for
 * the format, the address and the credential, then what to send.
 */
export function LogDrainsPage() {
  const { can } = useAuth()
  const admin = can("system.admin")
  const drains = usePoll(
    (signal) => get<LogDrain[]>("/deploy/log-drains", undefined, signal),
    5000,
    [],
  )
  const fleet = useFleet()
  const projects = fleet.projects
  // Beside the name where a row has the room, under it on a phone, as a
  // channel's card does.
  const [column, width] = useColumnWidth("rem")
  const wide = width >= 40
  const [draft, setDraft] = useState<Draft>()
  const [saving, setSaving] = useState(false)
  const [testing, setTesting] = useState<number[]>([])
  const [formError, setFormError] = useState<string>()
  const { confirm, dialog } = useConfirm(drains)
  const list = drains.data
  const editing = draft?.id ? list?.find((drain) => drain.id === draft.id) : undefined
  const headers = draft?.headers?.filter((header) => header.name.trim() || header.value)
  // Omitted headers keep the saved ones. The warning, Save and the request
  // must agree even for an existing drain with no saved credentials.
  const endpointProblem =
    draft &&
    drainEndpointProblem(
      draft.endpoint,
      Boolean(headers ? headers.length : editing?.headerNames.length),
    )
  const issue =
    draft?.id && !editing
      ? "This drain is no longer available."
      : draft && saveIssue(draft, endpointProblem, headers)

  const open = (next: Draft) => {
    setFormError(undefined)
    setDraft(next)
  }
  const edit = (drain: LogDrain) =>
    void editCurrent(
      currentRow(drains, (now) => now),
      drain,
      (now) => open(draftOf(now)),
    )
  const close = () => {
    setDraft(undefined)
    setFormError(undefined)
  }

  const save = async () => {
    if (!draft || issue || saving) return
    setSaving(true)
    setFormError(undefined)
    const streams: LogDrainStream[] = []
    if (draft.output) streams.push("output")
    if (draft.requests) streams.push("requests")
    const traces = draft.traces && draft.kind === "otlp"
    if (traces) streams.push("traces")
    const body = {
      name: draft.name.trim(),
      kind: draft.kind,
      endpoint: draft.endpoint.trim(),
      enabled: draft.enabled,
      streams,
      ...(traces ? { traceUrl: draft.traceUrl.trim() } : {}),
      projects: draft.everyProject ? [] : draft.projects,
      headers,
    }
    try {
      if (draft.id) await put(`/deploy/log-drains/${draft.id}`, body)
      else await post("/deploy/log-drains", body)
      notify.success(draft.id ? `${body.name} saved` : `${body.name} added`)
      close()
      drains.refresh()
    } catch (err) {
      // Keep the refusal beside Save, even when the form is scrolled.
      if (err instanceof ApiError && err.status < 500) setFormError(err.message)
      else notify.error("Could not save the drain", err)
    } finally {
      setSaving(false)
    }
  }

  const test = async (drain: LogDrain) => {
    setTesting((ids) => [...ids, drain.id])
    try {
      await post(`/deploy/log-drains/${drain.id}/test`)
      notify.success(`${drain.name} took the test record`, {
        description: "Look for “Test record from Just Dashboard” at the destination.",
      })
    } catch (err) {
      notify.error(`${drain.name} did not take the test record`, err)
    } finally {
      setTesting((ids) => ids.filter((id) => id !== drain.id))
    }
  }

  const setEnabled = async (drain: LogDrain, enabled: boolean) => {
    try {
      await put(`/deploy/log-drains/${drain.id}/enabled`, { enabled })
      drains.refresh()
    } catch (err) {
      notify.error(enabled ? "Could not resume the drain" : "Could not pause the drain", err)
    }
  }

  const remove = (drain: LogDrain) =>
    confirm({
      title: `Remove ${drain.name}`,
      confirmLabel: "Remove drain",
      description: (
        <p>
          Delivery stops and queued records are lost. Records already sent stay at the destination.
        </p>
      ),
      action: async () => {
        await del(`/deploy/log-drains/${drain.id}`)
      },
      onDone: () => drains.refresh(),
    })

  const verbsFor = (drain: LogDrain): Verb[] => {
    if (!admin) return []
    return [
      {
        key: "test",
        label: "Send test",
        icon: Lightning,
        inline: wide,
        disabled: testing.includes(drain.id),
        run: () => void test(drain),
      },
      ...(drain.hubManaged
        ? []
        : [{ key: "edit", label: "Edit drain", icon: Pencil, run: () => edit(drain) }]),
      drain.enabled
        ? { key: "pause", label: "Pause", icon: Pause, run: () => void setEnabled(drain, false) }
        : { key: "resume", label: "Resume", icon: Play, run: () => void setEnabled(drain, true) },
      { key: "remove", label: "Remove drain", icon: Trash, danger: true, run: () => remove(drain) },
    ]
  }

  // A first read that failed is settled, not still on its way: the list says
  // so with a way to try again.
  const failed = Boolean(drains.error && !list)
  const uncopied = list && list.length > 0 ? uncopiedProjects(list, projects) : []
  const state = list?.length ? drainsState(list) : undefined
  const paused = list?.filter((drain) => drainState(drain) === "paused").length ?? 0
  const queued = list?.reduce((count, drain) => count + drain.status.queued, 0) ?? 0

  return (
    <Page>
      <PageContext title="Log drains" />
      <Panel aria-busy={drains.loading}>
        <IdentityHeader
          slot="panel-header"
          label="About log drains"
          title="Log drains"
          fallback={Logs}
          loading={drains.loading && !drains.data}
          oneLine
          state={state ? <Status tone={state.tone} label={state.label} /> : drains.loading && !list}
          facts={
            list ? (
              <>
                <Fact>{plural(list.length, "drain")}</Fact>
                {paused > 0 && paused < list.length && <Fact>{paused} paused</Fact>}
                {queued > 0 && <Fact>{plural(queued, "record")} waiting</Fact>}
              </>
            ) : failed ? (
              <Fact className="text-warning">Log drains unavailable</Fact>
            ) : undefined
          }
          command={
            admin &&
            Boolean(list?.length) && (
              <Button size="sm" onClick={() => open(emptyDraft("otlp"))}>
                <Plus className="size-3.5" />
                Add drain
              </Button>
            )
          }
        />
        <PanelBody ref={column} className="group-data-[plain]/panel:pt-5">
          {list && drains.error && (
            <Stale
              form="strip"
              error={drains.error}
              subject="log drains"
              onRetry={drains.refresh}
              className="mb-3"
            />
          )}
          {failed && drains.error ? (
            // Named, so a plain network failure offers Try again too.
            <ErrorState error={drains.error} what="the log drains" onRetry={drains.refresh} />
          ) : !list ? (
            // On a phone the state and figure share a line above the reach.
            <ChoiceListSkeleton rows={2} lines={2} band={2} />
          ) : list.length === 0 ? (
            admin ? (
              // The empty page is the sheet's first question: which format.
              <ChoiceGrid
                role="group"
                aria-label="Add a log drain"
                columns={3}
                className="animate-rise"
              >
                {KINDS.map((option, index) => (
                  <ChoiceCard
                    key={option.kind}
                    verb={`Add ${option.title}`}
                    logo={<ProductLogo id={DRAIN_PRODUCT[option.kind]} />}
                    title={option.title}
                    description={option.hint}
                    index={index}
                    onClick={() => open(emptyDraft(option.kind))}
                  />
                ))}
              </ChoiceGrid>
            ) : (
              <EmptyNote>No log drains. An administrator can add one.</EmptyNote>
            )
          ) : (
            <>
              <ChoiceList aria-label="Log drains" className="animate-rise">
                {list.map((drain) => (
                  <DrainRow
                    key={drain.id}
                    drain={drain}
                    projects={projects}
                    wide={wide}
                    testing={testing.includes(drain.id)}
                    verbs={verbsFor(drain)}
                    onEdit={admin && !drain.hubManaged ? () => edit(drain) : undefined}
                  />
                ))}
              </ChoiceList>
              {/* Each row says what it carries; this is the other way round,
                  the projects whose logs go nowhere. Under the list, so it
                  moves nothing when the fleet lands. */}
              {uncopied.length > 0 && (
                <p
                  data-testid="drains-uncopied"
                  className="mt-3 text-body wrap-anywhere text-muted-foreground"
                >
                  Not copied: {uncopied.map((project) => project.name).join(", ")}
                </p>
              )}
            </>
          )}
        </PanelBody>
      </Panel>

      <SidePanel
        open={Boolean(draft)}
        onOpenChange={(next) => !next && !saving && close()}
        title={
          editing ? (
            <>
              <ProductLogo id={DRAIN_PRODUCT[editing.kind]} size="sm" />
              <span className="min-w-0 flex-1 truncate">Edit {editing.name}</span>
            </>
          ) : draft?.id ? (
            "Edit drain"
          ) : (
            "Add drain"
          )
        }
        description="Choose where to send deployment logs and which projects to include."
        size="md"
        footer={
          <>
            {(formError || issue) && (
              <FormNote
                id="drain-save-issue"
                role={formError ? "alert" : "status"}
                tone={formError ? "danger" : "default"}
                className="mr-auto max-h-24 min-w-0 overflow-y-auto wrap-anywhere max-sm:w-full sm:flex-1"
              >
                {formError || issue}
              </FormNote>
            )}
            <Button variant="outline" onClick={close} disabled={saving}>
              Cancel
            </Button>
            <Button
              pending={saving}
              disabled={!draft || Boolean(issue)}
              aria-describedby={formError || issue ? "drain-save-issue" : undefined}
              onClick={save}
            >
              {draft?.id ? "Save drain" : "Add drain"}
            </Button>
          </>
        }
      >
        {draft && (
          <DrainForm
            draft={draft}
            onChange={open}
            saved={editing}
            projects={projects}
            problem={endpointProblem}
          />
        )}
      </SidePanel>
      {dialog}
    </Page>
  )
}

function saveIssue(
  draft: Draft,
  problem: ReturnType<typeof drainEndpointProblem>,
  headers?: DrainHeaderDraft[],
) {
  if (!draft.name.trim() && !draft.endpoint.trim()) return "Enter a name and endpoint."
  if (!draft.name.trim()) return "Enter a name."
  if (!draft.endpoint.trim()) return "Enter an endpoint."
  if (problem === "credential-over-http") return "Use HTTPS for headers."
  if (headers?.some((header) => !header.name.trim() || !header.value))
    return "Complete or remove the unfinished header."
  const traces = draft.traces && draft.kind === "otlp"
  if (!draft.output && !draft.requests && !traces) return "Choose at least one stream."
  if (traces && traceLinkProblem(draft.traceUrl)) return "Check the trace link."
  if (!draft.everyProject && draft.projects.length === 0) return "Choose at least one project."
}

/**
 * One drain on one line: the service it sends to, its name over the host and
 * what it carries, then how it is doing as a dot and a word, and one figure.
 * Every state is the same height: the destination's own words, which were a
 * second line under a failing drain, open from the state word.
 *
 * On a phone the state and figure move below the name, with the whole
 * width of the last line left for the streams and projects.
 */
function DrainRow({
  drain,
  projects,
  wide,
  testing,
  verbs,
  onEdit,
}: {
  drain: LogDrain
  projects: DeploymentSummary[]
  wide: boolean
  testing: boolean
  verbs: Verb[]
  onEdit?: () => void
}) {
  let host = drain.endpoint
  try {
    host = new URL(drain.endpoint).host
  } catch {
    // Shown as typed.
  }
  const reach = drainReach(drain, projects)
  const state = <DrainStatus drain={drain} reach={reach} wide={wide} />
  return (
    <ChoiceRow
      busy={testing}
      leading={
        <ProductLogo
          id={DRAIN_PRODUCT[drain.kind]}
          size="sm"
          className={cn(!drain.enabled && "opacity-50 grayscale")}
        />
      }
      title={drain.name}
      verb={`Edit ${drain.name}`}
      onSelect={onEdit}
      disabled={!onEdit}
      description={
        <>
          {drain.hubManaged && "Managed by Hub · "}
          <span className="font-id">{host}</span>
          {wide && ` · ${reach}`}
        </>
      }
      trailing={wide && state}
      actions={
        verbs.length > 0 && (
          // The touch button is 40px in a 36px line. Use the row's padding
          // for the extra 2px on each side so the loading row still fits.
          <VerbActions
            className="-my-0.5"
            mode="dim"
            verbs={verbs}
            menuLabel={`Actions for ${drain.name}`}
          />
        )
      }
    >
      {!wide && state}
    </ChoiceRow>
  )
}

/**
 * How a drain is doing, as a dot and a word that open on the rest: the
 * destination's answer in its own words, what was shipped, dropped and is
 * waiting, and the address in full. It was a second line under the name,
 * which made a failing drain a taller card than a healthy one.
 */
function DrainStatus({ drain, reach, wide }: { drain: LogDrain; reach: string; wide: boolean }) {
  const word = drainStateWord(drain)
  const figure = drainFigure(drain)
  const health = drainHealth(drain)
  const { status } = drain
  const facts: [string, string][] = [
    ["Shipped", plural(status.shipped, "record")],
    ["Dropped", plural(status.dropped, "record")],
    ["Waiting", plural(status.queued, "record")],
    ["Deliveries", status.batches.toLocaleString()],
    ["Last delivery", status.lastSuccessAt ? relativeTime(status.lastSuccessAt) : "never"],
  ]
  if (drain.headerNames.length > 0) facts.push(["Sends", `${drain.headerNames.join(", ")}, sealed`])
  return (
    <Popover phoneTitle={`Delivery to ${drain.name}`}>
      <PopoverTrigger className="hit-area flex min-w-0 flex-col gap-2 rounded-sm text-left text-hint text-muted-foreground underline-offset-4 focus-ring hover:underline data-[state=open]:underline">
        <span className="flex w-full items-center justify-between gap-3 sm:w-60">
          <Status tone={word.tone} label={word.label} />
          <span className={cn("numeric truncate", figure.warning && "text-warning")}>
            {figure.text}
          </span>
        </span>
        {!wide && <span className="w-full truncate">{reach}</span>}
        <span className="sr-only">Delivery details for {drain.name}</span>
      </PopoverTrigger>
      {/* A press in here reaches the row through React even from a portal, and
          the row would open its editor. */}
      <PopoverContent
        aria-label={`Delivery to ${drain.name}`}
        align={wide ? "end" : "center"}
        collisionPadding={12}
        className="w-80"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="space-y-3 text-hint">
          <div className="space-y-1 wrap-anywhere">
            <p className="text-body font-medium">{drain.name}</p>
            <p className="text-muted-foreground">{reach}</p>
          </div>
          <p className={cn("wrap-anywhere", health.tone === "warning" && "text-warning")}>
            {health.line}
          </p>
          <dl className="grid grid-cols-start-main gap-x-4 gap-y-1">
            {facts.map(([name, value]) => (
              <div key={name} className="contents">
                <dt className="text-muted-foreground">{name}</dt>
                <dd className="numeric min-w-0 text-right wrap-anywhere">{value}</dd>
              </div>
            ))}
          </dl>
          <p className="font-id wrap-anywhere text-muted-foreground">
            {KIND_TITLE[drain.kind]} · {drain.endpoint}
          </p>
        </div>
      </PopoverContent>
    </Popover>
  )
}

/**
 * The sheet: the format first (it decides the address and the header a
 * service expects), then where and with what credential, then what to send.
 */
function DrainForm({
  draft,
  onChange,
  saved,
  projects,
  problem,
}: {
  draft: Draft
  onChange: (draft: Draft) => void
  saved?: LogDrain
  projects: DeploymentSummary[]
  problem?: ReturnType<typeof drainEndpointProblem>
}) {
  const patch = (fields: Partial<Draft>) => onChange({ ...draft, ...fields })
  const kind = KINDS.find((option) => option.kind === draft.kind) ?? KINDS[0]
  return (
    <div className="flex flex-col gap-6">
      <FormSection title="Destination">
        <ChoiceGrid mode="single" label="Format" className="gap-2 sm:grid-cols-3">
          {KINDS.map((option) => (
            <ProductCard
              key={option.kind}
              product={DRAIN_PRODUCT[option.kind]}
              label={KIND_TITLE[option.kind]}
              detail={option.short}
              selected={draft.kind === option.kind}
              onClick={() => patch({ kind: option.kind })}
            />
          ))}
        </ChoiceGrid>
        <FieldRow columns={3}>
          <Field label="Name" htmlFor="drain-name">
            <Input
              id="drain-name"
              required
              value={draft.name}
              onChange={(event) => patch({ name: event.target.value })}
              placeholder={kind.title}
            />
          </Field>
          <Field
            label="Endpoint"
            className="sm:col-span-2"
            htmlFor="drain-endpoint"
            error={
              problem === "credential-over-http"
                ? "Use HTTPS or a loopback IP for the header. Otherwise this address would send it in the clear."
                : undefined
            }
            hint={
              <>
                {ENDPOINT_HINT[draft.kind]}
                {problem === "cleartext" && (
                  <span role="status" className="block text-warning">
                    Logs and client addresses cross the network unencrypted.
                  </span>
                )}
              </>
            }
          >
            <Input
              id="drain-endpoint"
              required
              inputMode="url"
              autoCapitalize="none"
              autoCorrect="off"
              value={draft.endpoint}
              onChange={(event) => patch({ endpoint: event.target.value })}
              placeholder={kind.placeholder}
              spellCheck={false}
              className="font-id"
            />
          </Field>
        </FieldRow>
        <DrainHeaders
          kind={draft.kind}
          headers={draft.headers}
          savedNames={saved?.headerNames ?? []}
          onChange={(headers) => patch({ headers })}
        />
      </FormSection>

      <FormSection title="What to send">
        <OptionList role="group" aria-label="Streams">
          <OptionRow
            title="Container output"
            hint="Every line of stdout and stderr, with the container name."
            checked={draft.output}
            onCheckedChange={(output) => patch({ output })}
          />
          <OptionRow
            title="Requests"
            hint="Method, path, status, duration and client address."
            checked={draft.requests}
            onCheckedChange={(requests) => patch({ requests })}
          />
          {draft.kind === "otlp" && (
            <OptionRow
              title="Traces"
              hint="One span per request, linked to the application’s spans."
              checked={draft.traces}
              onCheckedChange={(traces) => patch({ traces })}
            >
              <Field
                label="Trace link"
                htmlFor="drain-trace-url"
                hint="Optional. Use {traceId} in the URL to open a trace from Logs."
                error={traceLinkProblem(draft.traceUrl)}
              >
                <Input
                  id="drain-trace-url"
                  inputMode="url"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  value={draft.traceUrl}
                  placeholder="https://grafana.example.com/explore?traceId={traceId}"
                  className="font-id"
                  onChange={(event) => patch({ traceUrl: event.target.value })}
                />
              </Field>
            </OptionRow>
          )}
        </OptionList>
      </FormSection>

      <FormSection title="Projects">
        <OptionList>
          <OptionRow
            title="Every project"
            hint={
              draft.everyProject
                ? "Includes new projects automatically."
                : `${draft.projects.length} selected`
            }
            checked={draft.everyProject}
            onCheckedChange={(everyProject) => patch({ everyProject })}
          />
        </OptionList>
        {!draft.everyProject && (
          <OptionList role="group" aria-label="Projects">
            {projects.length === 0 && <FormNote>No projects available to select.</FormNote>}
            {projects.map((project) => (
              <OptionRow
                key={project.id}
                title={
                  <span className="flex min-w-0 items-center gap-2">
                    <ProjectMark deployment={project} size="xs" />
                    <span className="min-w-0 wrap-anywhere">{project.name}</span>
                  </span>
                }
                checked={draft.projects.includes(project.id)}
                onCheckedChange={(on) =>
                  patch({
                    projects: on
                      ? [...draft.projects, project.id]
                      : draft.projects.filter((id) => id !== project.id),
                  })
                }
              />
            ))}
          </OptionList>
        )}
      </FormSection>
      <OptionList>
        <OptionRow
          title="Enabled"
          hint={
            saved?.enabled
              ? "Pausing stops delivery and discards queued records."
              : "When paused, the drain keeps its settings and sends nothing."
          }
          checked={draft.enabled}
          onCheckedChange={(enabled) => patch({ enabled })}
        />
      </OptionList>
    </div>
  )
}

/**
 * Only names come back from the server. Replacing headers edits the entire
 * set, so keep a way back to the sealed set until Save.
 */
function DrainHeaders({
  kind,
  headers,
  savedNames,
  onChange,
}: {
  kind: LogDrainKind
  headers?: DrainHeaderDraft[]
  savedNames: string[]
  onChange: (headers?: DrainHeaderDraft[]) => void
}) {
  const rows = headers ?? []
  // New fields precede Add in the tab order. Land on the first one that
  // needs typing, including the value when a name has been suggested.
  const [focusRow, setFocusRow] = useState(0)
  const append = (next: DrainHeaderDraft[]) => {
    setFocusRow(rows.length)
    onChange([...rows, ...next])
  }
  if (!headers && savedNames.length > 0) {
    return (
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <FormNote className="min-w-0 wrap-anywhere">
          Sends {savedNames.join(", ")}, sealed.
        </FormNote>
        <Button
          variant="outline"
          size="sm"
          onClick={() => append(savedNames.map((name) => ({ name, value: "" })))}
        >
          Replace headers
        </Button>
      </div>
    )
  }

  const setHeader = (index: number, fields: Partial<DrainHeaderDraft>) =>
    onChange(rows.map((header, at) => (at === index ? { ...header, ...fields } : header)))
  const addHeader = () => {
    const name = SUGGESTED_HEADERS[kind].find(
      (name) => !rows.some((header) => header.name.toLowerCase() === name.toLowerCase()),
    )
    append([{ name: name ?? "", value: "" }])
  }
  const clearing =
    savedNames.length > 0 && !rows.some((header) => header.name.trim() || header.value)
  return (
    <div className="min-w-0 space-y-3">
      {rows.map((header, index) => (
        <div key={index} className="flex min-w-0 items-end gap-2">
          <FieldRow className="min-w-0 flex-1">
            <Field label={`Header ${index + 1} name`}>
              <Input
                autoFocus={index === focusRow && !header.name}
                value={header.name}
                onChange={(event) => setHeader(index, { name: event.target.value })}
                placeholder="Authorization"
                spellCheck={false}
                autoCapitalize="none"
                autoCorrect="off"
                className="font-id"
              />
            </Field>
            <Field label={`Header ${index + 1} value`}>
              <Input
                autoFocus={index === focusRow && Boolean(header.name)}
                type="password"
                autoComplete="new-password"
                value={header.value}
                onChange={(event) => setHeader(index, { value: event.target.value })}
                placeholder="Bearer …"
                spellCheck={false}
              />
            </Field>
          </FieldRow>
          <IconAction
            label={`Remove header ${index + 1}`}
            onClick={() => onChange(rows.filter((_, at) => at !== index))}
          >
            <Trash />
          </IconAction>
        </div>
      ))}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <Button variant="outline" size="sm" onClick={addHeader} disabled={rows.length >= 16}>
          <Plus className="size-3.5" />
          Add header
        </Button>
        {savedNames.length > 0 && (
          <Button variant="ghost" size="sm" onClick={() => onChange(undefined)}>
            Keep saved headers
          </Button>
        )}
        {clearing ? (
          <FormNote tone="warning" role="status">
            Saving removes all saved headers.
          </FormNote>
        ) : (
          <FormNote>Header values are sealed and never shown again.</FormNote>
        )}
      </div>
    </div>
  )
}
