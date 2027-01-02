"use client"

import { Fragment, useEffect, useId, useMemo, useRef, useState } from "react"
import { useRouter } from "next/navigation"
import { Play } from "@/components/icons"
import { ApiError, errorMessage, get, post } from "@/lib/api"
import { notify } from "@/lib/toast"
import type { DbConnection, DbDriverInfo, Job, JobLine } from "@/lib/types"
import { usePoll } from "@/hooks/use-poll"
import { ChoiceGrid } from "@/components/choice-card"
import { EngineCard } from "@/components/database/engine-card"
import { Segments } from "@/components/segments"
import { FlowActions, FlowPanel, FlowPanelBody, FlowPanelHeader } from "@/components/flow"
import { Disclosure, Field, FieldRow, FormNote, OptionList, OptionRow } from "@/components/form"
import { JobConsole } from "@/components/job-console"
import { Panel, PanelBody, PanelHeader } from "@/components/panel"
import { EmptyNote, ErrorState, Notice } from "@/components/state"
import { LoadingRows } from "@/components/loading"
import { Tag } from "@/components/tag"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { BorderBeam } from "@/components/ui/border-beam"
import { LimitField } from "@/components/deploy/settings/limit-field"
import { DatabaseProgress } from "@/components/database/connect/progress"
import { engineOf, sectionHref } from "@/components/database/engine"
import {
  EMPTY_PROVISION,
  SHELVES,
  chosenRelease,
  needsBuild,
  provisionImage,
  provisionProblems,
  provisionRequest,
  releaseShelves,
  shelfOf,
  type ProvisionDraft,
  type ProvisionPhase,
} from "@/components/database/connect/provision"
import { reveal } from "@/components/database/connect/reveal"
import { readCapacity, readInventory, readTemplates } from "@/components/database/fleet/read"
import type {
  DbHostCapacity,
  DbProvisionRelease,
  DbProvisionResponse,
  DbProvisionTemplate,
} from "@/components/database/fleet/types"
import { EngineMark } from "@/components/database/kit"
import { supportWords } from "@/components/database/support"
import { MIB, coresWord, defaultLimitsFor, sizeOf } from "@/components/database/kit/limits"
import { useDatabases } from "@/components/database/shell/databases-context"
import { MonoValue } from "@/components/wire/mono-value"

/** How long a started engine is asked for before the page says it has not answered. */
const READY_WITHIN_MS = 3 * 60_000

/** How often a build is read while it runs: one cheap read of the server's memory. */
const BUILD_EVERY_MS = 1000

/** `build`: this start builds its image first. */
type Work = { phase: ProvisionPhase; since: number; build: boolean }
type Failure = { message: string; phase: ProvisionPhase; build: boolean }
type Watched = { job: Job; lines: JobLine[] }

const pause = (ms: number) => new Promise((resolve) => window.setTimeout(resolve, ms))

/** The Databases page opens the saved connection as soon as it answers. */
export function StartNew({
  engine,
  onChoose,
  onStep,
}: {
  engine: string
  onChoose: (engine: string | null) => void
  onStep: (step: number) => void
}) {
  const router = useRouter()
  const { drivers, driversSettled, refresh } = useDatabases()
  return (
    <DatabaseCreation
      engine={engine}
      onChoose={onChoose}
      onStep={onStep}
      drivers={drivers}
      driversSettled={driversSettled}
      onReady={async (connection) => {
        notify.success(`${connection.name} is ready`)
        refresh()
        router.push(sectionHref(connection.id))
      }}
    />
  )
}

/**
 * The same engine catalogue, settings surface and startup sequence on both
 * creation pages. The caller decides where a verified connection goes next.
 */
export function DatabaseCreation({
  engine: chosen,
  onChoose,
  onStep,
  drivers,
  driversSettled = true,
  resume,
  onStarted,
  onReady,
  showAddress = false,
  focusCatalogue = false,
}: {
  engine: string
  onChoose: (engine: string | null) => void
  onStep?: (step: number) => void
  drivers?: DbDriverInfo[]
  driversSettled?: boolean
  resume?: { container: string; engine: string }
  onStarted?: (started: { container: string; engine: string }) => void
  onReady: (connection: DbConnection) => Promise<void>
  showAddress?: boolean
  focusCatalogue?: boolean
}) {
  const id = useId()
  const templates = usePoll(readTemplates, 0)
  // Whether there is a Docker to start a container in: discovery's own
  // reading of it, which costs nothing more than it already spent.
  const inventory = usePoll(readInventory, 0)
  const docker = inventory.data?.scans.find((scan) => scan.source === "docker")
  const noDocker = docker && !docker.ok ? (docker.reason ?? "Docker did not answer.") : undefined
  // What a limit is held to. Until it is read the server holds a limit to
  // this machine on its own, so the form waits for nothing.
  const capacity = usePoll(readCapacity, 0)
  const host = capacity.data

  const [draft, setDraft] = useState<ProvisionDraft>(EMPTY_PROVISION)
  const [work, setWork] = useState<Work | null>(null)
  const [failure, setFailure] = useState<Failure>()
  const [elapsed, setElapsed] = useState(0)
  const [startedHere, setContainer] = useState<string>()
  const container = startedHere ?? resume?.container
  // The image build this start is watching, and the images built since the
  // page read the catalogue — which still says they are not.
  const [building, setBuilding] = useState<Watched>()
  const [built, setBuilt] = useState<ReadonlySet<string>>(() => new Set())
  const provisioning = useRef(false)
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])
  const since = work?.since
  useEffect(() => {
    if (since === undefined) return
    const timer = window.setInterval(
      () => setElapsed(Math.round((Date.now() - since) / 1000)),
      1000,
    )
    return () => window.clearInterval(timer)
  }, [since])

  const template = templates.data?.find((one) => one.engine === chosen)
  // The choice can arrive through the address, after the next animation
  // frame. Hand focus to the form only once it belongs to the engine picked.
  const picked = useRef<string | null>(null)
  useEffect(() => {
    if (template && template.engine === picked.current) {
      picked.current = null
      reveal(`${id}-settings`, true)
    }
  }, [id, template])
  // Once the container exists, settings are read-only. A failed connection
  // resumes at Create, including after the operator switches sources.
  const step = work || container ? 2 : template ? 1 : 0
  useEffect(() => {
    onStep?.(step)
  }, [step, onStep])

  useEffect(() => {
    if (focusCatalogue) document.getElementById(`${id}-catalogue`)?.focus()
  }, [id, focusCatalogue])

  useEffect(() => {
    // A start or a retry removes the button under the keyboard. Leave focus
    // on the panel through startup so Tab reaches the result or its retry.
    if (since !== undefined && document.activeElement === document.body) {
      document.getElementById(`${id}-settings`)?.focus()
    }
  }, [id, since])
  const shelves = useMemo(() => {
    const catalogued = drivers !== undefined
    return SHELVES.map((shelf) => ({
      shelf,
      entries: (templates.data ?? []).filter(
        (one) => shelfOf(engineOf(one.flavor, drivers), catalogued) === shelf,
      ),
    })).filter((group) => group.entries.length > 0)
  }, [templates.data, drivers])

  const set = (patch: Partial<ProvisionDraft>) => setDraft((held) => ({ ...held, ...patch }))
  const choose = (engine: string) => {
    if (work || container) return
    if (engine === chosen) {
      reveal(`${id}-settings`, true)
      return
    }
    picked.current = engine
    setDraft(EMPTY_PROVISION)
    setFailure(undefined)
    onChoose(engine)
  }

  /** Adoption proves credentials; a fresh ping rules out temporary first-boot servers. */
  const settle = async (startedContainer: string, started: number, build: boolean) => {
    const deadline = Date.now() + READY_WITHIN_MS
    let connection: DbConnection
    let phase: ProvisionPhase = "wait"
    for (;;) {
      if (!alive.current) return
      try {
        phase = "wait"
        setWork({ phase: "wait", since: started, build })
        connection = await post<DbConnection>("/databases/adopt", { container: startedContainer })
        if (!alive.current) return
        phase = "connect"
        setWork({ phase: "connect", since: started, build })
        const answer = await get<{ ok: boolean; error?: string }>(
          `/databases/${connection.id}/ping`,
        )
        if (!answer.ok) throw new Error(answer.error || "It is not accepting connections yet.")
        break
      } catch (err) {
        if (!alive.current) return
        if (Date.now() > deadline) {
          setFailure({ message: errorMessage(err), phase, build })
          setWork(null)
          return
        }
        await pause(2000)
      }
    }
    if (!alive.current) return
    await onReady(connection)
  }

  /**
   * Builds a release's image and watches the build to its end. It is a job
   * on the server, so leaving the page does not stop it, and asking again
   * while it runs answers the same job — which is how a reader who came back
   * picks it up. False when the page was left first.
   */
  const buildImage = async (engine: string, release: DbProvisionRelease) => {
    const job = await post<Job>("/databases/provision/build", {
      engine,
      version: release.version,
    })
    for (;;) {
      if (!alive.current) return false
      let reading: Watched
      try {
        reading = await get<Watched>(`/jobs/${encodeURIComponent(job.id)}`)
      } catch (err) {
        // The server keeps its last fifty jobs: one it no longer has is gone,
        // not failing. Anything else is a read that may recover.
        if (err instanceof ApiError && err.status === 404) throw err
        await pause(BUILD_EVERY_MS * 3)
        continue
      }
      if (!alive.current) return false
      setBuilding(reading)
      if (reading.job.status === "succeeded") {
        setBuilt((held) => new Set(held).add(release.image))
        return true
      }
      if (reading.job.status !== "running") {
        throw new Error(reading.job.error || `The build was ${reading.job.status}.`)
      }
      await pause(BUILD_EVERY_MS)
    }
  }

  const stopBuild = async () => {
    if (!building) return
    try {
      await post(`/jobs/${encodeURIComponent(building.job.id)}/cancel`, {})
    } catch (err) {
      notify.error("Could not stop the build", err)
    }
  }

  const create = async () => {
    if (
      !template ||
      provisioning.current ||
      Object.keys(provisionProblems(template, draft, host)).length
    )
      return
    provisioning.current = true
    const started = Date.now()
    let startedContainer = container
    const release = chosenRelease(template, draft)
    const build = !startedContainer && needsBuild(release, built)
    let phase: ProvisionPhase = startedContainer ? "wait" : build ? "build" : "start"
    setElapsed(0)
    setFailure(undefined)
    setBuilding(undefined)
    setWork({ phase, since: started, build })
    try {
      if (build && release) {
        if (!(await buildImage(template.engine, release))) return
        phase = "start"
        setWork({ phase, since: started, build })
      }
      if (!startedContainer) {
        const answer = await post<DbProvisionResponse>(
          "/databases/provision",
          provisionRequest(template, draft),
        )
        startedContainer = answer.container
        // Persist ownership even if the reader changed source during the pull.
        onStarted?.({ container: startedContainer, engine: template.engine })
        if (!alive.current) return
        setContainer(startedContainer)
        if (answer.firewallError) {
          notify.warning("The firewall was not opened", { description: answer.firewallError })
        }
      }
      await settle(startedContainer, started, build)
    } catch (err) {
      if (!alive.current) return
      setFailure({ message: errorMessage(err), phase: startedContainer ? "connect" : phase, build })
      setWork(null)
    } finally {
      provisioning.current = false
    }
  }

  const problems = template ? provisionProblems(template, draft, host) : {}
  const image = template ? provisionImage(template, draft) : ""
  const release = template ? chosenRelease(template, draft) : undefined
  // Made on this server from the dashboard's recipe, never pulled.
  const recipe = Boolean(release?.build)
  const blocked = Object.keys(problems).length > 0 || Boolean(noDocker)

  // A resumed container only brings back its identity. Never present the
  // defaults as the credentials, limits or exposure it was started with.
  const fields = template && (
    <ProvisionFields
      id={id}
      template={template}
      release={release}
      draft={draft}
      set={set}
      host={host}
      problems={problems}
      disabled={Boolean(container)}
    />
  )

  return (
    // The catalogue and the chosen engine's settings side by side, each the
    // height of the window with its own scroll: choosing an engine never
    // scrolls the catalogue away.
    <div className="grid min-w-0 items-start gap-x-6 gap-y-6 xl:h-full xl:min-h-0 xl:grid-cols-[minmax(0,1fr)_26rem] xl:grid-rows-fill xl:items-stretch">
      <Panel
        id={`${id}-catalogue`}
        aria-label="Engines"
        tabIndex={-1}
        className="min-w-0 scroll-mt-4 focus-ring max-xl:[overflow-anchor:none] xl:min-h-0 xl:only:col-span-full"
      >
        <PanelHeader title="Engines" count={templates.data?.length} />
        {/* Leave room outside the cards for their focus rings. */}
        <PanelBody className="-mx-3 flex min-h-0 flex-1 flex-col gap-3 group-data-[plain]/panel:px-3 xl:overflow-y-auto">
          {templates.error && !templates.data ? (
            <>
              <ErrorState error={templates.error} />
              <Button
                aria-label="Retry loading database engines"
                className="w-full sm:w-auto sm:self-start"
                onClick={templates.refresh}
              >
                Retry
              </Button>
            </>
          ) : !templates.data || !driversSettled ? (
            <div role="status" aria-label="Loading the engines">
              <LoadingRows rows={4} />
            </div>
          ) : (
            <div className="space-y-5">
              {shelves.length === 0 && (
                <EmptyNote className="px-0 text-left">
                  This server offers no engine to start from here.
                </EmptyNote>
              )}
              {shelves.map((group) => (
                <div key={group.shelf} className="space-y-2">
                  <p className="eyebrow">{group.shelf}</p>
                  <ChoiceGrid
                    columns="fill"
                    className="max-sm:grid-cols-1"
                    role="group"
                    aria-label={group.shelf}
                  >
                    {group.entries.map((one) => (
                      <EngineCard
                        key={one.engine}
                        // Drawn as the product that answers, through the
                        // registry: a flavour with artwork of its own gets
                        // it, and one with none keeps the database glyph
                        // rather than its driver's logo.
                        engine={engineOf(one.flavor, drivers).logo ?? ""}
                        label={one.label}
                        detail={one.image}
                        selected={chosen === one.engine}
                        working={Boolean(work) && chosen === one.engine}
                        disabled={Boolean(work || container)}
                        onClick={() => choose(one.engine)}
                      />
                    ))}
                  </ChoiceGrid>
                </div>
              ))}
            </div>
          )}
        </PanelBody>
      </Panel>

      {template && (
        // The one surface with depth on this screen (§16): what is being
        // decided is this engine's answers and the command that leaves.
        <FlowPanel
          id={`${id}-settings`}
          aria-label={`${template.label} ${work ? "startup" : "settings"}`}
          tabIndex={-1}
          className="relative order-first min-w-0 scroll-mt-4 focus-ring-inset xl:order-last xl:max-h-full xl:min-h-0 xl:self-start"
        >
          {work && <BorderBeam size={80} duration={6} />}
          <FlowPanelHeader
            // A phone has the name and Change on one line and the image under them, for
            // every engine: a long image took Change down with it.
            className="shrink-0 gap-x-2 [&>div]:max-w-full max-xl:[&>div]:grow max-sm:[&>div]:contents"
            title={
              <span className="flex min-w-0 items-center gap-2">
                <EngineMark engine={engineOf(template.flavor, drivers)} size="sm" />
                <span className="wrap-anywhere whitespace-normal">{template.label}</span>
              </span>
            }
            actions={
              <>
                {(!container || startedHere) && (
                  <span className="flex min-w-0 shrink max-sm:order-last max-sm:basis-full">
                    <Tag mono className="min-w-0 shrink wrap-anywhere whitespace-normal">
                      {image}
                    </Tag>
                  </span>
                )}
                {!work && !container && (
                  <Button
                    size="xs"
                    variant="outline"
                    aria-label="Change engine"
                    className="ml-auto xl:hidden"
                    onClick={() => reveal(`${id}-catalogue`)}
                  >
                    Change
                  </Button>
                )}
              </>
            }
          />
          {work ? (
            <FlowPanelBody className="space-y-4 py-6 xl:min-h-0 xl:overflow-y-auto">
              <DatabaseProgress
                phase={work.phase}
                elapsed={elapsed}
                build={work.build}
                built={recipe}
              />
              {work.phase === "build" && building && (
                <JobConsole
                  job={building.job}
                  lines={building.lines}
                  onCancel={() => void stopBuild()}
                />
              )}
              <p className="text-hint leading-relaxed text-muted-foreground">
                {/* The console under the stages says what leaving does. */}
                {work.phase === "build" ? (
                  "The first build on this server can take a few minutes."
                ) : (
                  <>
                    {!recipe &&
                      work.phase === "start" &&
                      "The first image pull can take a few minutes. "}
                    {showAddress
                      ? "The connection string appears here once verified."
                      : "The database opens once it accepts connections."}{" "}
                    If you leave, look under Found on this server.
                  </>
                )}
              </p>
            </FlowPanelBody>
          ) : (
            <FlowPanelBody
              key={template.engine}
              className="space-y-4 xl:min-h-0 xl:flex-1 xl:overflow-y-auto"
            >
              {noDocker && (
                <Notice tone="warning" title="There is no Docker to start it in">
                  <span className="break-words">{noDocker}</span>
                </Notice>
              )}
              {container && !failure && (
                <Notice title="Database container already created">
                  Retry connects to <MonoValue value={container} /> without starting another
                  container.
                </Notice>
              )}
              {failure && (
                <>
                  <DatabaseProgress
                    phase={failure.phase}
                    elapsed={elapsed}
                    build={failure.build}
                    built={recipe}
                    failed
                  />
                  <Notice
                    tone="danger"
                    live="alert"
                    title={container ? "Database container already created" : "It was not started"}
                  >
                    <span className="break-words whitespace-pre-wrap">{failure.message}</span>
                    {container && (
                      <span className="mt-2 block wrap-anywhere">
                        Retry continues setup for {container}.
                      </span>
                    )}
                  </Notice>
                  {/* What the build printed is the answer to why it stopped. */}
                  {failure.phase === "build" && building && (
                    <JobConsole job={building.job} lines={building.lines} />
                  )}
                </>
              )}
              {recipe && release && !failure && !container && (
                <BuiltHere
                  template={template}
                  release={release}
                  product={engineOf(template.flavor, drivers).label}
                  ready={!needsBuild(release, built)}
                />
              )}
              {startedHere ? (
                <Disclosure quiet summary="Creation settings">
                  {fields}
                </Disclosure>
              ) : !container ? (
                fields
              ) : null}
            </FlowPanelBody>
          )}
          {!work && (
            <FlowActions
              className="shrink-0 max-sm:[&>div]:w-full"
              note={
                container
                  ? undefined
                  : draft.shared
                    ? "It will answer on every address this server has."
                    : "It will answer on this server only."
              }
            >
              <Button className="max-sm:w-full" disabled={blocked} onClick={() => void create()}>
                <Play />
                {container ? "Retry connection setup" : "Create"}
              </Button>
            </FlowActions>
          )}
        </FlowPanel>
      )}
    </div>
  )
}

function ProvisionFields({
  id,
  template,
  release,
  draft,
  set,
  host,
  problems,
  disabled,
}: {
  id: string
  template: DbProvisionTemplate
  release?: DbProvisionRelease
  draft: ProvisionDraft
  set: (patch: Partial<ProvisionDraft>) => void
  host?: DbHostCapacity
  problems: ReturnType<typeof provisionProblems>
  disabled: boolean
}) {
  const version = release?.version ?? ""
  const releases = releaseShelves(template)
  const olderChosen = releases.older.some((one) => one.version === version)
  return (
    <fieldset disabled={disabled} className="min-w-0 space-y-3">
      <FieldRow className={template.database ? undefined : "sm:grid-cols-1"}>
        <Field
          label="Name"
          htmlFor={`${id}-name`}
          info="The container name is also the saved connection name."
          error={problems.name}
        >
          <Input
            id={`${id}-name`}
            value={draft.name}
            onChange={(event) => set({ name: event.target.value })}
            placeholder={`jd-${template.engine}`}
            className="font-id"
            autoComplete="off"
            spellCheck={false}
          />
        </Field>
        {template.database && (
          <Field
            label="Database"
            htmlFor={`${id}-database`}
            info="The engine creates this empty database on first start."
            error={problems.database}
          >
            <Input
              id={`${id}-database`}
              value={draft.database}
              onChange={(event) => set({ database: event.target.value })}
              placeholder="app"
              className="font-id"
              autoComplete="off"
              spellCheck={false}
            />
          </Field>
        )}
      </FieldRow>
      {(releases.current.length > 1 || releases.older.length > 0) && (
        <Field
          label="Version"
          // The chosen release's support status, as a plain fact —
          // under the releases it is about. An older one chosen is
          // dated in the fold, and its date under these would read
          // as theirs.
          hint={release?.endOfLife && !olderChosen ? supportWords(release.endOfLife) : undefined}
        >
          {releases.current.length > 0 && (
            <Segments
              label={`${template.label} version`}
              size="field"
              value={olderChosen ? "" : version}
              onChange={(next) => set({ version: next })}
              options={releases.current.map((one) => ({
                value: one.version,
                label: one.version,
                mono: true,
              }))}
            />
          )}
        </Field>
      )}
      {releases.older.length > 0 && (
        <Disclosure
          quiet
          summary="Older versions"
          facts={releases.older.map((one) => one.version).join(", ")}
          open={olderChosen}
        >
          <div className="space-y-2">
            <Segments
              label={`Older ${template.label} versions`}
              value={olderChosen ? version : ""}
              onChange={(next) => set({ version: next })}
              options={releases.older.map((one) => ({
                value: one.version,
                label: one.version,
                mono: true,
              }))}
            />
            <ul className="space-y-0.5 text-hint leading-relaxed text-muted-foreground">
              {releases.older.map((one) => (
                <li key={one.version}>
                  <span className="font-id text-foreground">{one.version}</span>
                  {one.endOfLife && ` — ${supportWords(one.endOfLife)}`}
                </li>
              ))}
            </ul>
            <p className="text-hint leading-relaxed text-muted-foreground">
              A release past its end of life gets no more fixes, security fixes included.
            </p>
          </div>
        </Disclosure>
      )}
      <Disclosure quiet summary="Account">
        <FieldRow className={template.defaultUser ? undefined : "sm:grid-cols-1"}>
          {template.defaultUser && (
            <Field label="User" htmlFor={`${id}-user`} error={problems.user}>
              <Input
                id={`${id}-user`}
                value={draft.user}
                onChange={(event) => set({ user: event.target.value })}
                placeholder={template.defaultUser}
                className="font-id"
                autoComplete="off"
                spellCheck={false}
              />
            </Field>
          )}
          <Field
            label="Password"
            htmlFor={`${id}-password`}
            error={problems.password}
            hint="Leave blank to generate a password and store it with the connection."
          >
            <Input
              id={`${id}-password`}
              type="password"
              value={draft.password}
              onChange={(event) => set({ password: event.target.value })}
              placeholder="generated"
              className="font-id"
              autoComplete="new-password"
            />
          </Field>
        </FieldRow>
      </Disclosure>
      <OptionList>
        {template.autoExplain && (
          <OptionRow
            title="Log the plan of every statement over one second"
            checked={draft.autoExplain}
            onCheckedChange={(autoExplain) => set({ autoExplain })}
          >
            <FormNote>auto_explain logs actual row counts without per-step timing.</FormNote>
          </OptionRow>
        )}
        <OptionRow
          title="Limit the memory and processors it may use"
          checked={draft.limited}
          onCheckedChange={(limited) =>
            set(
              limited
                ? { limited, ...defaultLimitsFor(template.defaultLimits, host) }
                : { limited },
            )
          }
        >
          <FieldRow>
            <LimitField
              id={`${id}-memory`}
              label="Memory limit"
              unit="MiB"
              step={64}
              value={draft.memoryMb}
              max={host?.memoryBytes ? Math.floor(host.memoryBytes / MIB) : undefined}
              peakLabel={(value) => `${Math.round(value)} MiB`}
              info="Zero means no limit. The kernel stops the container when it goes past its limit, so leave room for the engine's own buffers."
              facts={
                host?.memoryBytes ? (
                  <span className="block">this server has {sizeOf(host.memoryBytes)}</span>
                ) : undefined
              }
              error={problems.memory}
              disabled={false}
              onChange={(memoryMb) => set({ memoryMb })}
            />
            <LimitField
              id={`${id}-cpus`}
              label="CPU limit"
              unit="cores"
              step={0.25}
              value={draft.cpus}
              max={host?.cpus || undefined}
              peakLabel={(value) => `${value.toFixed(2)} cores`}
              info="Whole or fractional processors, for example 0.5 or 2. Zero means no limit."
              facts={
                host?.cpus ? (
                  <span className="block">this server has {coresWord(host.cpus)}</span>
                ) : undefined
              }
              error={problems.cpus}
              disabled={false}
              onChange={(cpus) => set({ cpus })}
            />
          </FieldRow>
        </OptionRow>
        <PublishOption shared={draft.shared} onChange={(shared) => set({ shared })} />
      </OptionList>
      {template.statements && (
        <FormNote>It counts its statements from the first start with pg_stat_statements.</FormNote>
      )}
    </fieldset>
  )
}

/** Whether the new server is published beyond this one, and what that exposes. */
function PublishOption({
  shared,
  onChange,
}: {
  shared: boolean
  onChange: (shared: boolean) => void
}) {
  return (
    <OptionRow
      // Amber only while it is on: the risk is the choice, not the option.
      tone={shared ? "warning" : "default"}
      title="Publish its port on every interface, so anything on the internet can reach it"
      checked={shared}
      onCheckedChange={onChange}
    >
      <FormNote tone="warning">
        It starts without encryption, only the password is in the way, and the host firewall does
        not filter a published container port. Once it is up, turn on TLS where the engine offers
        it, or allow only listed addresses, under Settings → Network.
      </FormNote>
    </OptionRow>
  )
}

/**
 * What a template whose image is made on this server says before it is
 * created: what the image is, whether it is built yet, and where its
 * extensions are turned on. The build is the step a reader would otherwise
 * meet unannounced, as minutes of output after pressing Create.
 */
function BuiltHere({
  template,
  release,
  product,
  ready,
}: {
  template: DbProvisionTemplate
  release: DbProvisionRelease
  product: string
  ready: boolean
}) {
  const extensions = template.extensions ?? []
  return (
    <Notice
      title={
        ready
          ? "Its image is built"
          : release.build?.job
            ? "Its image is being built now"
            : "Its image is built here first"
      }
    >
      The official {product} image with{" "}
      {extensions.map((name, index) => (
        <Fragment key={name}>
          {index > 0 && (index === extensions.length - 1 ? " and " : ", ")}
          <span className="font-id text-foreground">{name}</span>
        </Fragment>
      ))}
      , from the {product} project&apos;s own packages.{" "}
      {ready
        ? "It starts like any other."
        : release.build?.job
          ? "Create waits for that build, then starts it."
          : "The first build takes a few minutes, and is kept for the next one started here."}{" "}
      Each extension is enabled under Settings → Extensions once it runs.
    </Notice>
  )
}
