"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { useSearchParams } from "next/navigation"
import { Workspace, WorkspaceHelp } from "@/components/workspace/workspace"
import { DockerGlyph, ProductGlyph } from "@/components/product-logo"
import { Clock, Database, GridMasonry, Monorepo, Trash } from "@/components/icons"
import { ApiError, get } from "@/lib/api"
import { relativeTime } from "@/lib/format"
import { notify } from "@/lib/toast"
import { forgetSessionState, useMemoryState, useSessionState } from "@/lib/view-state"
import { usePoll } from "@/hooks/use-poll"
import type { DeploymentDraftSummary } from "@/lib/types"
import { Page, PageContext, PageState } from "@/components/page"
import { FlowHeader, FlowSteps } from "@/components/flow"
import { ChoiceList, ChoiceRow } from "@/components/choice-row"
import { DimActions, IconAction } from "@/components/icon-action"
import { ErrorState } from "@/components/state"
import { Tag } from "@/components/tag"
import { ViewTabs } from "@/components/tabs"
import { ChipCount } from "@/components/chips"
import { Button } from "@/components/ui/button"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { CREATION_STEPS, humanize } from "@/components/deploy/vocabulary"
import {
  creationStepIndex,
  discardAbandoned,
  discardDraft,
  forgetConfigure,
  landingStep,
  loadDraft,
  resumeFlow,
  persistableFlow,
  type ConfigureFlow,
  type ConfigureStepKey,
  type SourceTabKey,
  type FlowUpdate,
} from "@/components/deploy/new-project/draft"
import { SourceGit } from "@/components/deploy/new-project/source-git"
import { SourceImage } from "@/components/deploy/new-project/source-image"
import { SourceTemplate } from "@/components/deploy/new-project/source-template"
import { SourceStack } from "@/components/deploy/new-project/source-stack"
import { SourceDatabase } from "@/components/deploy/new-project/source-database"
import { Configure, type CreatedProject } from "@/components/deploy/new-project/configure"
import { AssistSwitch } from "@/components/deploy/new-project/assist-switch"
import { scrollIntoViewRespectingMotion } from "@/lib/motion"

// The mark is wayfinding, not decoration: five words set in one line are five
// words to read, and the reader is choosing between five *kinds* of thing.
// §14 bans a glyph in front of a heading because you are already there; a
// chooser is the opposite case, and the same rule keeps the sidebar's and the
// overview tiles' marks. Every one is `aria-hidden`, so the button's
// accessible name stays exactly its label.
const TABS: {
  key: SourceTabKey
  label: string
  icon: React.ComponentType<{ className?: string }>
}[] = [
  {
    key: "git",
    label: "Git repository",
    icon: ({ className }) => <ProductGlyph id="git" className={className} />,
  },
  { key: "image", label: "Docker", icon: DockerGlyph },
  { key: "template", label: "Template", icon: GridMasonry },
  // Several applications installed together and connected to each other,
  // beside the one application a template is.
  { key: "stack", label: "Stacks", icon: Monorepo },
  { key: "database", label: "Database", icon: Database },
]

// A profile from a link written before this page existed — the source tab
// that gets you the closest to what that outcome meant. A Compose stack is
// built from the repository that holds its file now, so its links open Git.
const LEGACY_PROFILE_TAB: Record<string, SourceTabKey> = {
  service: "template",
  game: "template",
  compose: "git",
  image: "image",
  static: "git",
  worker: "git",
  web: "git",
}

// A source the strip has no button for, which a link still names: the Projects
// page's Compose card. The Docker tab is where Compose stacks are offered, the
// ones whose files are on this server and the ones made from several images.
// Without this the link fell through to whichever tab was used last.
const SOURCE_TAB: Record<string, SourceTabKey> = {
  compose: "image",
}

/** The tab a link asked for, or nothing — in which case the last one used stands. */
function arrivalTab(source?: string, profile?: string): SourceTabKey | undefined {
  if (source && TABS.some((tab) => tab.key === source)) return source as SourceTabKey
  if (source && SOURCE_TAB[source]) return SOURCE_TAB[source]
  if (profile && LEGACY_PROFILE_TAB[profile]) return LEGACY_PROFILE_TAB[profile]
  return undefined
}

/**
 * What each screen of the sequence asks, at the page's own rank (§16).
 *
 * Configure used to ask one question — "How should it run?" — over a screen
 * that also settled what it was called, what it was built from, what it
 * needed, and whether it was right. Four screens, four questions, and the
 * spine under them saying which is which.
 */
const QUESTIONS: Record<ConfigureStepKey, string> = {
  project: "What are you building?",
  runtime: "How should it run?",
  variables: "What does it need to run?",
  review: "Ready to deploy?",
  // A statement, because the sequence is over: the outcome is not a question,
  // and this is the `h1` the surface under it no longer repeats.
  done: "Deployment created",
}

function asError(error: unknown) {
  return error instanceof Error ? error : new Error(String(error))
}

/** Within three days of lapsing — the point at which the date is worth saying. */
function expiringSoon(iso: string | undefined) {
  if (!iso) return false
  const at = new Date(iso).getTime()
  return !Number.isNaN(at) && at - Date.now() < 3 * 24 * 60 * 60 * 1000
}

const BACK = { href: "/deploy", label: "Deployments" }

// A standalone database has its own outcome. It never opens a project draft.
const DATABASE_STEPS = [
  { key: "engine", label: "Engine" },
  { key: "settings", label: "Settings" },
  { key: "create", label: "Create" },
  { key: "ready", label: "Ready" },
]

/**
 * One page, two states: choose a source, then configure it. The old
 * five-step wizard and quick deploy's separate escape hatch are gone —
 * every source drives the same `draft.ts` sequence and lands on the same
 * Configure screen, which is what let quick deploy and the wizard drift
 * apart in the first place.
 *
 * Both states are remembered for the tab. Importing a repository, changing
 * its settings and adding its environment is minutes of work, and walking to
 * another page to check something — a credential, a port, a container — used
 * to throw all of it away: the page mounts fresh on every visit, so the flow
 * lived and died with it. It now lives in the session store (the environment
 * in memory, since it holds secrets), and the page opens exactly where it was
 * left until the project is created or the source is changed.
 */
export function NewProject({
  source,
  profile,
  mode,
  draftId,
  repo,
  repoRef,
  template,
  image,
}: {
  source?: string
  profile?: string
  mode?: string
  draftId?: string
  /** A clone URL to arrive with, from a deploy link outside the dashboard. */
  repo?: string
  repoRef?: string
  /** A blueprint or image to arrive with chosen. */
  template?: string
  image?: string
}) {
  const [lastTab, setTab] = useSessionState<SourceTabKey>(
    "deploy.new.tab",
    "git",
    arrivalTab(source ?? (template ? "template" : image ? "image" : undefined), profile),
  )
  // The store outlives the strip: a tab open when Existing workload was still
  // a source comes back naming it, and a key no button carries is a page with
  // nothing under the strip at all.
  const tab = TABS.some((option) => option.key === lastTab) ? lastTab : "git"
  const [databaseStep, setDatabaseStep] = useState(0)
  const [savedFlow, setSavedFlow] = useSessionState<ConfigureFlow | null>(
    "deploy.new.configure.flow",
    null,
  )
  const [liveFlow, setLiveFlow] = useMemoryState<ConfigureFlow | null>(
    "deploy.new.configure.liveFlow",
    null,
  )
  const flow = liveFlow ?? savedFlow
  // A committed draft is no longer editable, even if Back names an earlier step.
  const [outcome, setOutcome] = useState<CreatedProject>()
  const created = outcome?.draftId === flow?.draft.id ? outcome : undefined
  // Handing the settings to the assistant, chosen before there is anything to
  // configure or from the plan beside the form; it stays chosen for the tab.
  const [assist, setAssist] = useSessionState<boolean>("deploy.new.assist", false)
  const setFlow = useCallback(
    (update: FlowUpdate) =>
      setSavedFlow((persisted) => {
        let next = persisted
        setLiveFlow((current) => {
          next = typeof update === "function" ? update(current ?? persisted) : update
          return next
        })
        return persistableFlow(next)
      }),
    [setSavedFlow, setLiveFlow],
  )
  // Which of the four configure screens is open. Under the `configure.` prefix
  // so that changing the source forgets it with everything else the setup knew.
  const [rememberedStep, rememberStep] = useSessionState<ConfigureStepKey>(
    "deploy.new.configure.step",
    "project",
  )
  const requestedStep = useSearchParams().get("step")
  const step = created
    ? "done"
    : requestedStep && ["project", "runtime", "variables", "review"].includes(requestedStep)
      ? (requestedStep as ConfigureStepKey)
      : rememberedStep === "done"
        ? "review"
        : rememberedStep
  const setStep = useCallback(
    (next: ConfigureStepKey) => {
      // The flow's buttons target the next question or a specific field. A
      // previous visit's scroll offset would keep pulling it out of view.
      // Browser Back and Forward bypass this handler and restore their place.
      forgetSessionState(`workspace.deploy.new.${next}.place`)
      rememberStep(next)
      const url = new URL(window.location.href)
      url.searchParams.set("step", next)
      if (url.href !== window.location.href)
        window.history.pushState({ jdWorkspace: "deploy-step" }, "", url)
    },
    [rememberStep],
  )
  useEffect(() => {
    if (!flow || requestedStep) return
    const url = new URL(window.location.href)
    url.searchParams.set("step", rememberedStep)
    window.history.replaceState({ jdWorkspace: "deploy-step" }, "", url)
  }, [flow, requestedStep, rememberedStep])
  const [resuming, setResuming] = useState(Boolean(draftId))
  const [resumeError, setResumeError] = useState<Error>()
  // A link into the chooser — a README's deploy link, a `?source=` — asks for
  // a new setup: it opens the chooser over a remembered flow, which stays
  // remembered until something is inspected in its place.
  const [linkArrived, setLinkArrived] = useState(
    Boolean(source || profile || repo || template || image),
  )
  // Inspecting a second source is a different project, not a revision of the
  // first: the setup being walked away from is thrown away rather than left
  // to expire, which is what turned three attempts at one repository into
  // three rows of unfinished work.
  const inspected = (next: ConfigureFlow) => {
    if (flow && flow.draft.id !== next.draft.id) void discardAbandoned(flow.draft.id)
    setLinkArrived(false)
    setFlow(next)
    // Arrival parameters choose a source once. Leaving them in the address
    // bar would reopen that chooser over the completed setup on every reload.
    const address = new URL(window.location.href)
    for (const key of ["source", "profile", "repo", "ref", "draft", "template", "image"])
      address.searchParams.delete(key)
    address.searchParams.set("step", "source")
    window.history.replaceState(
      { jdWorkspace: "deploy-step" },
      "",
      `${address.pathname}${address.search}${address.hash}`,
    )
    // Everything detection answered is a screen the reader does not have to
    // visit: a repository it read completely opens on Review with the plan
    // read back and Deploy under it, which is the two-press import the page
    // had before it had steps at all.
    setStep(assist ? "review" : landingStep(next, mode === "advanced"))
    requestAnimationFrame(() => {
      const header = document.querySelector<HTMLElement>("[data-slot='flow-header']")
      const heading = header?.querySelector("h1")
      if (heading) {
        heading.tabIndex = -1
        heading.focus({ preventScroll: true })
      }
      scrollIntoViewRespectingMotion(header)
    })
  }
  const changeSource = () => {
    void discardAbandoned(flow?.draft.id)
    forgetConfigure()
    setFlow(null)
    setStep("project")
  }

  // Never blocks the chooser and never reports a failure of its own: a
  // draft is a convenience back to unfinished work, not something the page
  // depends on to function.
  const drafts = usePoll(
    (signal) => get<DeploymentDraftSummary[]>("/deploy/drafts", undefined, signal),
    0,
    [],
  )

  const discard = async (id: string) => {
    try {
      await discardDraft(id)
      if (flow?.draft.id === id) {
        forgetConfigure()
        setFlow(null)
      }
      drafts.refresh()
    } catch (error) {
      notify.error("Could not discard this setup", asError(error))
    }
  }

  useEffect(() => {
    if (!draftId) return
    let cancelled = false
    loadDraft(draftId)
      .then(resumeFlow)
      .then((resumed) => {
        if (cancelled) return
        // A draft chosen from the list replaces whatever was in progress,
        // environment included: the two are different setups.
        forgetConfigure()
        setFlow(resumed)
        setStep(landingStep(resumed, mode === "advanced"))
        setLinkArrived(false)
      })
      .catch((error) => {
        if (!cancelled) setResumeError(asError(error))
      })
      .finally(() => {
        if (!cancelled) setResuming(false)
      })
    return () => {
      cancelled = true
    }
  }, [draftId, mode, setFlow, setStep])

  // A remembered flow names a draft on the server, and the server may have
  // let it go: drafts expire, and another tab can finish one. Asked once per
  // draft on the way in, so a dead flow is dropped with a word now rather
  // than refused at Deploy after the form has been filled in again.
  const verified = useRef<string>(undefined)
  const rememberedDraftId = flow?.draft.id
  useEffect(() => {
    if (!rememberedDraftId || draftId || verified.current === rememberedDraftId) return
    verified.current = rememberedDraftId
    loadDraft(rememberedDraftId)
      .then((fresh) => {
        if (!fresh.committedProjectId) return
        setFlow((current) => (current?.draft.id === fresh.id ? null : current))
      })
      .catch((error) => {
        if (!(error instanceof ApiError) || (error.status !== 404 && error.status !== 410)) return
        setFlow((current) => (current?.draft.id === rememberedDraftId ? null : current))
        notify.error("Your unfinished project setup is no longer on the server", undefined, {
          description:
            "It expired or was finished elsewhere, so this starts again from the source.",
        })
      })
  }, [rememberedDraftId, draftId, setFlow])

  const choosing = !flow || linkArrived || requestedStep === "source"

  if (resuming) return <PageState back={BACK} title="New project" />
  if (resumeError)
    return (
      <Page>
        <PageContext back={BACK} title="New project" />
        <ErrorState error={resumeError} />
      </Page>
    )

  const pending = drafts.data ?? []

  return (
    // The whole sequence is drawn in the window, at the width that can hold it
    // side by side: the question, the spine and the source strip stay where
    // they are, and what scrolls is the one list or form that is longer than
    // the space left — never the page around it. Stacked, below that width,
    // the page scrolls as every other page does.
    <Workspace
      name="Deployment setup"
      stateKey={`deploy.new.${choosing ? "source" : step}`}
      search={false}
      rows={false}
    >
      <SetupPage importing={choosing && tab === "git"}>
        {choosing ? (
          <>
            {/* The screen asks something, and the question is the page's own
              rank — not a sentence under a title, which is the caption §5
              removed from every page in the product. */}
            <FlowHeader
              back={BACK}
              question={
                tab === "database" && databaseStep === 3
                  ? "Database ready"
                  : "What are you deploying?"
              }
              // Unfinished work is a way back, not a step of this one: a button
              // that says how much there is, beside the question, rather than a
              // block pushing the sources down the screen.
              // The shortcuts' `?` ends the head, as on every page, rather than
              // standing on a row of its own above it; a touch screen has none.
              actions={
                <>
                  {pending.length > 0 && <UnfinishedSetups drafts={pending} onDiscard={discard} />}
                  <WorkspaceHelp />
                </>
              }
              steps={
                tab === "database" ? (
                  <FlowSteps steps={DATABASE_STEPS} current={databaseStep} />
                ) : (
                  <FlowSteps steps={CREATION_STEPS} current={0} />
                )
              }
            />
            <div className="flex min-w-0 shrink-0 flex-col gap-2 xl:flex-row xl:items-center xl:justify-between xl:gap-4 xl:border-b xl:border-hairline">
              <ViewTabs
                mode="buttons"
                size="lg"
                label="Project source"
                className="gap-1 max-xl:border-b max-xl:border-hairline max-sm:-mx-(--page-inset) max-sm:px-(--page-inset)"
                value={tab}
                onValueChange={setTab}
                views={TABS.map((option) => ({
                  key: option.key,
                  label: (
                    <>
                      <option.icon
                        aria-hidden
                        className={
                          tab === option.key
                            ? "size-3.5 text-brand"
                            : "size-3.5 text-muted-foreground"
                        }
                      />
                      {option.label}
                    </>
                  ),
                }))}
              />
              {tab !== "database" && <AssistSwitch checked={assist} onCheckedChange={setAssist} />}
            </div>
            <div className="min-w-0 xl:min-h-0 xl:flex-1">
              {tab === "git" && (
                <SourceGit
                  key="git"
                  onInspected={inspected}
                  initialUrl={repo}
                  initialRef={repoRef}
                />
              )}
              {tab === "image" && (
                <SourceImage key="image" onInspected={inspected} initialReference={image} />
              )}
              {tab === "template" && (
                <SourceTemplate key="template" onInspected={inspected} initialTemplate={template} />
              )}
              {tab === "stack" && <SourceStack key="stack" onInspected={inspected} />}
              {tab === "database" && <SourceDatabase key="database" onStep={setDatabaseStep} />}
            </div>
          </>
        ) : (
          <>
            {/* Every screen past the chooser asks its own question. The spine is
              the only thing on any of them that says the five are one
              sequence, which is why it is drawn here rather than inside each
              screen — and why splitting Configure into four changed the spine
              rather than adding a second one inside it. */}
            <FlowHeader
              back={BACK}
              question={created?.operation === "save" ? "Project saved" : QUESTIONS[step]}
              actions={<WorkspaceHelp />}
              steps={<FlowSteps steps={CREATION_STEPS} current={creationStepIndex(step)} />}
            />
            <div className="min-w-0 xl:min-h-0 xl:flex-1">
              <Configure
                flow={flow}
                created={created}
                onCreated={setOutcome}
                onFlowChange={setFlow}
                onChangeSource={changeSource}
                initialAdvanced={mode === "advanced"}
                step={step}
                onStepChange={setStep}
                assist={assist}
                onAssistChange={setAssist}
              />
            </div>
          </>
        )}
      </SetupPage>
    </Workspace>
  )
}

// The 22rem provider column and the import list must fit together before
// either can own a scroller. A large font can leave less room than xl implies.
function SetupPage({ importing, children }: { importing: boolean; children: React.ReactNode }) {
  return (
    <div className="@container/setup min-w-0 xl:h-full">
      <Page
        rise
        register="flow"
        fill="xl"
        className={
          importing ? "xl:@max-4xl/setup:h-auto xl:@max-4xl/setup:overflow-visible" : undefined
        }
      >
        {children}
      </Page>
    </div>
  )
}

/**
 * Setups started and not finished, behind a button that says how many.
 *
 * They were a block above the source strip, which on a screen that has to fit
 * the window put every source a hundred and fifty pixels further down to show
 * a way back that most visits do not take. The count is what decides whether
 * it is worth opening, and it is on the button.
 */
function UnfinishedSetups({
  drafts,
  onDiscard,
}: {
  drafts: DeploymentDraftSummary[]
  onDiscard: (id: string) => Promise<void>
}) {
  return (
    <Popover phoneTitle="Unfinished setups">
      <PopoverTrigger asChild>
        <Button variant="outline" size="sm" aria-label={`Unfinished setups ${drafts.length}`}>
          <Clock className="size-4" />
          <span className="hidden sm:inline">Unfinished setups</span>
          <ChipCount>{drafts.length}</ChipCount>
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        collisionPadding={16}
        className="w-[30rem] max-w-[calc(100vw-2rem)] space-y-3 p-3"
        // Radix skips links when it picks what to focus, and a row's title is
        // a link — so the first thing the popover offered was deleting a
        // setup, with its tooltip open. Opening it is asking to resume one.
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          const resume = (event.currentTarget as HTMLElement).querySelector<HTMLElement>("a[href]")
          resume?.focus()
        }}
      >
        <h2 className="px-1 text-title leading-tight font-medium tracking-tight phone-screen:hidden">
          Unfinished setups
        </h2>
        <ChoiceList
          aria-label="Unfinished setups"
          className="max-h-[min(20rem,50dvh)] overflow-y-auto phone-screen:max-h-none phone-screen:overflow-visible"
        >
          {drafts.map((entry) => (
            <ChoiceRow
              key={entry.id}
              href={`/deploy/new?draft=${entry.id}`}
              // The same fallback the title uses: a control whose name is
              // "this setup" while the row reads "Untitled" is two names for
              // one row.
              verb={`Resume ${entry.name || "Untitled"}`}
              title={entry.name || "Untitled"}
              description={entry.source ?? "No source chosen yet"}
              trailing={
                <>
                  {/* Only once it is nearly gone. Every draft expires, so "29
                      days from now" on all four is a column of the same word;
                      the one about to lapse is the only one that changes what
                      you do next. */}
                  {expiringSoon(entry.expiresAt) && (
                    <span className="numeric text-hint text-warning">
                      expires {relativeTime(entry.expiresAt)}
                    </span>
                  )}
                  <span className="hidden sm:inline">
                    <Tag>{humanize(entry.currentStep)}</Tag>
                  </span>
                  <span className="numeric hidden text-hint text-muted-foreground sm:inline">
                    {relativeTime(entry.updatedAt)}
                  </span>
                </>
              }
              actions={
                <DimActions>
                  <IconAction
                    label={`Discard ${entry.name || "this setup"}`}
                    onClick={() => void onDiscard(entry.id)}
                  >
                    <Trash />
                  </IconAction>
                </DimActions>
              }
            />
          ))}
        </ChoiceList>
      </PopoverContent>
    </Popover>
  )
}
