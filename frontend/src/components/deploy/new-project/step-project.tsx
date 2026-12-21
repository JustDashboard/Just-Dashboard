"use client"

import { plural } from "@/lib/format"
import { Fragment, useEffect, useRef, useState } from "react"
import type {
  DeploymentBuildMethod,
  DeploymentDetection,
  DeploymentDraftSource,
  DeploymentRecipe,
  GitHubBranch,
  NodePackageManager,
  RailpackProvider,
  WorkloadProfile,
} from "@/lib/types"
import { Disclosure, Field, FieldRow, FormSection, OptionList, OptionRow } from "@/components/form"
import { Notice } from "@/components/state"
import { Tag } from "@/components/tag"
import { ProductGlyph, buildMethodProduct, frameworkProduct } from "@/components/product-logo"
import { ChoiceCard, ChoiceCardHint, ChoiceCardTitle, ChoiceGrid } from "@/components/choice-card"
import { Check } from "@/components/icons"
import { FileIcon } from "@/components/file-icon"
import { CODE, ShellWords } from "@/components/code"
import { cn } from "@/lib/utils"
import { Well } from "@/components/panel"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import {
  DEPLOYMENT_NAME,
  RAILPACK_DESCRIPTION,
  RAILPACK_PROVIDERS,
  RECIPE_LABELS,
  SOURCE_KIND_LABELS,
  buildMethodHint,
  frameworkLabel,
  humanize,
} from "@/components/deploy/vocabulary"
import {
  DOTNET_VERSIONS,
  JAVA_VERSIONS,
  automaticPackageManagerHint,
  candidateBlocker,
  commandsForPackageManager,
  composeSourceForCandidate,
  dockerfileStageHint,
  dotnetVersionReading,
  GO_VERSIONS,
  goMainPackageList,
  installsAssetsWithNode,
  javaVersionReading,
  packageManagerOptions,
  packageManagerReading,
} from "@/components/deploy/deployment-defaults"
import type { WizardErrors } from "@/components/deploy/deployment-defaults"
import { BuildExtras } from "@/components/deploy/new-project/configure-advanced"
import {
  candidateStanding,
  lfsFilesForRoot,
  rootEditCandidate,
  submodulesForRoot,
} from "@/components/deploy/new-project/draft"
import type { ConfigureFlow, FlowUpdate } from "@/components/deploy/new-project/draft"
import { SECTION_IDS } from "@/components/deploy/new-project/plan-sections"

/**
 * The ways a repository becomes an image, in the order they are tried, each with the
 * line that says what decides the build.
 */
const BUILD_METHODS: [DeploymentBuildMethod, string, string][] = [
  ["recipe", "Automatic recipe", "A reviewed recipe for the language, on digest-pinned bases."],
  ["dockerfile", "Dockerfile", "The repository's own Dockerfile, built as written."],
  ["static", "Static files", "The files as they are, served by nginx."],
  ["railpack", "Railpack", RAILPACK_DESCRIPTION],
]

/** What switching the build method to `method` changes besides the method. */
function buildMethodPatch(method: DeploymentBuildMethod) {
  if (method !== "railpack") {
    return {
      method,
      railpackVersion: undefined,
      railpackProvider: undefined,
      railpackConfig: undefined,
    }
  }
  // A recipe's settings, a Dockerfile's and a static site's output are refused
  // beside Railpack, which decides each of them itself.
  return {
    method,
    recipe: undefined,
    packageManager: undefined,
    goVersion: undefined,
    goPackage: undefined,
    cargoBin: undefined,
    pythonVersion: undefined,
    nodeVersion: undefined,
    phpVersion: undefined,
    systemPackages: undefined,
    javaVersion: undefined,
    dotnetVersion: undefined,
    dockerfile: undefined,
    target: undefined,
    outputDirectory: undefined,
    spaFallback: undefined,
    secrets: [],
  }
}

/** Picking a build replaces the previous choice and re-reads the source. */
function DetectedBuilds({
  detection,
  busy,
  onPick,
}: {
  detection: DeploymentDetection
  busy: boolean
  onPick: (id: string) => void
}) {
  // Detection disables the surrounding fieldset. Return to the radio after
  // the new plan lands so the next arrow key still moves through the group.
  const picked = useRef<HTMLButtonElement | null>(null)
  useEffect(() => {
    if (busy || !picked.current) return
    if (document.activeElement === document.body) picked.current.focus()
    picked.current = null
  }, [busy])

  return (
    <FormSection level={2} title="Choose what to build" className="wrap-anywhere">
      {detection.selectionReason && <Notice title={detection.selectionReason} />}
      <ChoiceGrid mode="single" columns={2} label="Detected candidates">
        {detection.candidates.map((item) => {
          const selected = item.id === detection.selectedId
          const blocker = candidateBlocker(item)
          const standing = candidateStanding(item)
          const mark =
            frameworkProduct(item.framework) ?? buildMethodProduct(item.buildMethod, item)
          return (
            <ChoiceCard
              key={item.id}
              className="h-full"
              selected={selected}
              disabled={busy}
              onClickCapture={(event) => {
                if (!selected && event.currentTarget === document.activeElement)
                  picked.current = event.currentTarget
              }}
              onClick={() => {
                if (!selected) onPick(item.id)
              }}
            >
              <span className="flex w-full items-center gap-2">
                {mark && <ProductGlyph id={mark} />}
                <ChoiceCardTitle className="min-w-0 flex-1">{item.name}</ChoiceCardTitle>
                {selected && <Check aria-hidden className="size-4 shrink-0 text-brand" />}
              </span>
              <ChoiceCardHint>
                {item.framework && `${frameworkLabel(item.framework)} · `}
                {humanize(item.buildMethod)} · {item.confidence} confidence
                {item.root && item.root !== "." && (
                  <code className="block font-mono text-foreground">{item.root}</code>
                )}
              </ChoiceCardHint>
              {standing && <ChoiceCardHint>{standing}</ChoiceCardHint>}
              {blocker && (
                <ChoiceCardHint className="text-warning">
                  Cannot build as detected — {blocker}
                </ChoiceCardHint>
              )}
            </ChoiceCard>
          )
        })}
      </ChoiceGrid>
    </FormSection>
  )
}

/**
 * Step one of the four Configure was split into: **what is this project, and
 * what is it built from.**
 *
 * The source controls and the name used to open a screen that went on for
 * another eight sections, so the two answers only this reader can give — what
 * to call it and what kind of thing it is — sat at the top of forty controls
 * they had to scroll past to reach the button. Here they are the screen.
 *
 * The build settings stay a fold, and for the same reason they always were:
 * detection answers them, and it is right often enough that opening them by
 * default would be asking a question that has already been answered. It opens
 * itself when detection could *not* answer — no candidate, unreadable
 * evidence, a static site with no output directory — which is also when this
 * is the step the flow lands on.
 */
export function StepProject({
  flow,
  onFlowChange,
  onChangeProfile,
  branch,
  branchBusy,
  branches,
  onChangeBranch,
  onEditBranch,
  onChangeCloneOptions,
  onPickCandidate,
  onDeployAsCompose,
  busy,
  nameTouched,
  onNameTouched,
  nameCollides,
  errors,
}: {
  flow: ConfigureFlow
  onFlowChange: (next: FlowUpdate) => void
  onChangeProfile: (profile: WorkloadProfile) => void
  branch: string
  branchBusy: boolean
  branches: GitHubBranch[]
  onChangeBranch: (ref: string) => void
  onEditBranch: (ref: string) => void
  /** Re-saves the source with submodules or LFS switched, and detects again. */
  onChangeCloneOptions: (
    options: Pick<DeploymentDraftSource, "includeSubmodules" | "includeLfs">,
  ) => void
  onPickCandidate: (id: string) => void
  /** Re-reads the repository as a Compose source, the only way its services build. */
  onDeployAsCompose: () => void
  busy: string
  nameTouched: boolean
  onNameTouched: () => void
  nameCollides: boolean
  errors: WizardErrors
}) {
  const configuration = flow.configuration
  const setConfiguration = (next: typeof configuration) =>
    onFlowChange({ ...flow, configuration: next })
  const updateBuild = (patch: Partial<typeof configuration.build>) =>
    setConfiguration({ ...configuration, build: { ...configuration.build, ...patch } })

  // A root typed after detection is judged by what detection found there: the
  // candidate at that root, building the plan's way, is picked the way one is
  // picked from the list, so its facts — not another directory's — are what
  // preflight reads. Settled on a pause in the typing, not every keystroke,
  // and tried once per candidate: a pick that fails is not retried in a loop.
  const rootPickId = rootEditCandidate(flow.detection, flow.candidate, configuration.build)?.id
  const pickCandidate = useRef(onPickCandidate)
  useEffect(() => {
    pickCandidate.current = onPickCandidate
  })
  const rootPickTried = useRef<string | undefined>(undefined)
  useEffect(() => {
    if (!rootPickId) rootPickTried.current = undefined
    if (!rootPickId || rootPickTried.current === rootPickId || busy) return
    const timer = setTimeout(() => {
      rootPickTried.current = rootPickId
      pickCandidate.current(rootPickId)
    }, 600)
    return () => clearTimeout(timer)
  }, [rootPickId, busy])

  const isGitSource = flow.source.kind === "git" || flow.source.kind === "local"
  const isImageSource = flow.source.kind === "image"
  const nameInvalid = nameTouched && !DEPLOYMENT_NAME.test(flow.name)
  /**
   * The profile is plan-time intent — preflight reads it to decide whether
   * blue/green is eligible and whether a readiness check is required, and
   * nothing in the executor reads it at all. It used to be offered for a Git
   * source only, which is why an HTTP application shipped as a container
   * could not be told it was one: it deployed stop-first, with no health
   * gate and no finding to say so.
   */
  const profileOptions = isGitSource
    ? [
        { value: "web", label: "Web application" },
        { value: "static", label: "Static website" },
        { value: "worker", label: "Worker or bot" },
        { value: "service", label: "Service" },
      ]
    : isImageSource
      ? [
          { value: "image", label: "Container, as published" },
          { value: "web", label: "Web application" },
          { value: "worker", label: "Worker or bot" },
        ]
      : []

  const requirements = flow.detection?.gitRequirements
  const candidateRoot = flow.candidate?.root ?? ""
  const submodules = submodulesForRoot(requirements, candidateRoot)
  const lfsFiles = lfsFilesForRoot(requirements, candidateRoot)
  const alternative = flow.detection?.alternatives?.[0]
  const setAside = flow.detection?.setAside ?? []
  // A release command is not a project of its own: it runs as a release task
  // in the image (Advanced), and preflight names one nothing runs.
  const processes = (flow.candidate?.processes ?? []).filter(
    (process) => process.kind !== "release",
  )

  /**
   * What the build fold holds, said while it is shut.
   *
   * Deliberately not the method and the framework: the plan drawing beside
   * the form already reads those back, and a fold whose summary repeats the
   * panel next to it has told the reader nothing. What is only inside here is
   * the commands and the directories, which is also the pair most likely to
   * be wrong on a monorepo.
   */
  const buildCommands = [configuration.build.buildCommand, configuration.build.startCommand].filter(
    (command): command is string => Boolean(command),
  )
  const buildPlaces = [
    configuration.build.outputDirectory && `serves ${configuration.build.outputDirectory}`,
    configuration.build.rootDirectory && `in ${configuration.build.rootDirectory}`,
  ].filter(Boolean)
  // The commands as the shell will read them, coloured the way the run page
  // colours the ones it ran — they are the pair most likely to be wrong on a
  // monorepo, and a word in grey reads the same as a word in a sentence.
  const buildFacts =
    configuration.build.method === "dockerfile" ? (
      <>
        <code className={cn("font-mono", CODE.path)}>
          {configuration.build.dockerfile || "Dockerfile"}
        </code>
        {configuration.build.target && ` · stage ${configuration.build.target}`}
      </>
    ) : buildCommands.length + buildPlaces.length > 0 ? (
      <>
        {buildCommands.map((command, index) => (
          <Fragment key={index}>
            {index > 0 && " · "}
            <ShellWords command={command} />
          </Fragment>
        ))}
        {buildCommands.length > 0 && buildPlaces.length > 0 && " · "}
        {buildPlaces.join(" · ")}
      </>
    ) : (
      "Detected defaults"
    )

  const tasks = configuration.build.releaseTasks?.length ?? 0
  const secrets = configuration.build.secrets?.length ?? 0
  const extraFacts =
    [
      tasks > 0 && plural(tasks, "release task"),
      secrets > 0 && plural(secrets, "build secret"),
      configuration.build.targetPlatform,
      configuration.build.noCache && "No cache",
    ]
      .filter(Boolean)
      .join(" · ") || "Platform & cache"
  const frameworkMark = frameworkProduct(flow.candidate?.framework)
  const evidence = flow.candidate?.evidence ?? []
  const missingOutput =
    flow.profile === "static" &&
    configuration.build.method === "recipe" &&
    !configuration.build.outputDirectory?.trim()
  const needsBuild =
    !flow.candidate ||
    Boolean(flow.detection?.unavailable) ||
    missingOutput ||
    Boolean(errors.startCommand)
  // Resolving a missing value must not close the fold on the first keystroke.
  const [buildOpen, setBuildOpen] = useState(needsBuild)

  return (
    <>
      <FormSection
        level={2}
        title="Project"
        actions={
          flow.candidate?.framework && (
            <span className="inline-flex items-center gap-1.5">
              {frameworkMark && <ProductGlyph id={frameworkMark} />}
              <Tag>{frameworkLabel(flow.candidate.framework)}</Tag>
            </span>
          )
        }
      >
        <FieldRow className={profileOptions.length ? undefined : "sm:grid-cols-1"}>
          <Field
            label="Project name"
            htmlFor="deployment-name"
            info="This name appears in URLs, container labels and release history."
            error={
              nameInvalid
                ? "Start with a letter or number. Use up to 64 letters, numbers, dots, dashes, or underscores."
                : nameCollides
                  ? "This project name is taken. Choose another."
                  : undefined
            }
          >
            <Input
              id="deployment-name"
              required
              maxLength={64}
              className="font-mono"
              autoComplete="off"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              aria-invalid={nameInvalid || nameCollides}
              value={flow.name}
              onBlur={onNameTouched}
              onChange={(event) => onFlowChange({ ...flow, name: event.target.value })}
            />
          </Field>
          {profileOptions.length > 0 && (
            <Field
              label="Project type"
              htmlFor="workload-type"
              hint={
                isImageSource
                  ? "Choose Web application to check readiness before switching traffic."
                  : undefined
              }
            >
              <Select
                value={flow.profile}
                onValueChange={(value) => onChangeProfile(value as WorkloadProfile)}
              >
                <SelectTrigger id="workload-type" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {profileOptions.map((option) => (
                    <SelectItem key={option.value} value={option.value}>
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
          )}
        </FieldRow>
      </FormSection>

      <FormSection
        level={2}
        id={SECTION_IDS.source}
        title="Source"
        className="wrap-anywhere"
        actions={
          isGitSource ? (
            <span className="min-w-0 font-mono text-hint text-muted-foreground">
              {flow.sourceLabel}
            </span>
          ) : (
            <Tag>{SOURCE_KIND_LABELS[flow.source.kind]}</Tag>
          )
        }
      >
        {isGitSource && (
          <Field
            label="Branch"
            htmlFor="source-branch"
            info="The first release builds the latest commit on this branch."
            className="sm:max-w-md"
          >
            {flow.githubRepo ? (
              <Select value={branch} onValueChange={onChangeBranch}>
                <SelectTrigger id="source-branch" className="w-full font-mono">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {branches.map((entry) => (
                    <SelectItem key={entry.name} value={entry.name}>
                      {entry.name}
                      {entry.default ? " (default)" : ""}
                    </SelectItem>
                  ))}
                  {!branches.some((entry) => entry.name === branch) && (
                    <SelectItem value={branch}>{branch}</SelectItem>
                  )}
                </SelectContent>
              </Select>
            ) : (
              <Input
                id="source-branch"
                value={branch}
                disabled={branchBusy}
                className="font-mono"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                onChange={(event) => onEditBranch(event.target.value)}
                onBlur={(event) => onChangeBranch(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key !== "Enter") return
                  event.preventDefault()
                  onChangeBranch(event.currentTarget.value)
                }}
              />
            )}
          </Field>
        )}
        {!isGitSource && <p className="font-mono text-body">{flow.sourceLabel}</p>}
        {/* Submodules and LFS objects are part of what gets built, so they
            are switched here, beside the branch, rather than only on the
            source picker the reader has already left. Detection turns them on
            by itself when the build root needs them and nothing else does. */}
        {isGitSource && (requirements?.submodules || requirements?.lfs) && (
          <OptionList>
            {requirements.submodules && (
              <OptionRow
                title="Clone Git submodules"
                hint={
                  submodules.length
                    ? `${submodules.map((submodule) => submodule.path).join(", ")}${
                        submodules.some((submodule) => !submodule.sameSource)
                          ? " — the source credential needs access to another host"
                          : ""
                      }`
                    : "No submodules in the build directory."
                }
                checked={Boolean(flow.source.includeSubmodules)}
                disabled={branchBusy}
                onCheckedChange={(includeSubmodules) => onChangeCloneOptions({ includeSubmodules })}
              />
            )}
            {requirements.lfs && (
              <OptionRow
                title="Download Git LFS objects"
                hint={
                  lfsFiles === undefined
                    ? `${plural(requirements.lfsFiles ?? 0, "file")} in LFS. Some may be in the build directory. Requires git-lfs on the server.`
                    : lfsFiles > 0
                      ? `${plural(lfsFiles, "file")} in the build directory. Requires git-lfs on the server.`
                      : "No LFS files in the build directory."
                }
                checked={Boolean(flow.source.includeLfs)}
                disabled={branchBusy}
                onCheckedChange={(includeLfs) => onChangeCloneOptions({ includeLfs })}
              />
            )}
          </OptionList>
        )}
        {alternative && (
          <Notice
            title={
              alternative.kind === "template"
                ? `${alternative.label} has a reviewed template`
                : `The project publishes ${alternative.label}`
            }
          >
            {alternative.evidence}. Building this repository runs its development tree instead.{" "}
            {/* A full navigation, not a client route: the page takes its
                source tab and selection from the address only on arrival. */}
            <a
              href={`/deploy/new?source=${alternative.kind === "template" ? "template" : "image"}&${
                alternative.kind === "template" ? "template" : "image"
              }=${encodeURIComponent(alternative.ref)}`}
              className="rounded-sm underline underline-offset-2 focus-ring"
            >
              {alternative.kind === "template" ? "Deploy the template" : "Deploy the image"}
            </a>
          </Notice>
        )}
        {flow.detection?.unavailable && (
          <Notice tone="warning" title="Some evidence is unavailable">
            {flow.detection.unavailable}
          </Notice>
        )}
        {/* What detection could not settle for itself. An image carries this
            for the command, the storage and the readiness it cannot read from
            a registry manifest — and a source carrying one of these is a
            source that lands the reader on this step. */}
        {(flow.candidate?.needsDecision?.length ?? 0) > 0 && (
          <Notice title="Settings to review">
            <ul className="list-disc space-y-1 pl-4">
              {flow.candidate!.needsDecision.map((decision) => (
                <li key={decision}>{humanize(decision)}</li>
              ))}
            </ul>
          </Notice>
        )}
        {/* A Compose file found in a repository is only named here; nothing
            analyses its services until the repository is read as a Compose
            source, and a plan built from it cannot build. */}
        {composeSourceForCandidate(flow.source, flow.candidate) && (
          <Notice tone="warning" title="This Compose file has not been analysed">
            <p>Switch to Compose to inspect its services, images and builds.</p>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="mt-2"
              disabled={busy === "detect"}
              onClick={onDeployAsCompose}
            >
              Deploy as a Compose stack
            </Button>
          </Notice>
        )}
        {processes.length > 0 && (
          <Disclosure quiet summary={`Other processes · ${processes.length}`}>
            <ul className="space-y-1.5 text-hint">
              {processes.map((process) => (
                <li key={`${process.kind}-${process.name}`}>
                  <span className="font-medium text-foreground">{process.name}</span>
                  {process.command && (
                    <>
                      {" "}
                      <code className="font-mono">{process.command}</code>
                    </>
                  )}
                  {" — "}
                  {process.reason}
                </li>
              ))}
            </ul>
            <p className="pt-2 text-hint">
              Create a project for each process and use its command as the start command.
            </p>
          </Disclosure>
        )}
        {setAside.length > 0 && (
          <Disclosure quiet summary={`Not offered · ${setAside.length}`}>
            <ul className="space-y-1.5 text-hint">
              {setAside.map((item) => (
                <li key={`${item.kind}-${item.path}`}>
                  <span className="font-mono">{item.path}</span> — {item.reason}
                </li>
              ))}
            </ul>
          </Disclosure>
        )}
        {/* The files behind every default above, so a proposal can be
            checked rather than taken on trust: which lockfile matched, which
            script starts the server. */}
        {evidence.length > 0 && (
          <Disclosure quiet summary={`Files inspected · ${evidence.length}`}>
            {/* Each file drawn as what it is — npm's for a package.json, Bun's
                for its lockfile, Docker's for a Dockerfile — so the evidence
                behind a default is found by its mark rather than by reading a
                column of paths. */}
            <ul aria-label="Files inspected" className="min-w-0 space-y-1.5">
              {evidence.map((item, index) => (
                <li key={`${item.path}-${index}`} className="flex min-w-0 items-start gap-2.5">
                  <FileIcon
                    entry={{
                      name: item.path.split("/").at(-1) || item.path,
                      isDir: false,
                      isSymlink: false,
                    }}
                    className="size-5"
                  />
                  <span className="min-w-0 text-hint leading-5 break-words">
                    <code className={cn("font-mono", CODE.path)}>{item.path}</code>
                    <span className="text-muted-foreground"> — {item.reason}</span>
                  </span>
                </li>
              ))}
            </ul>
          </Disclosure>
        )}
        {flow.detection?.compose && (
          <div className="space-y-2 pt-1">
            <div className="flex flex-wrap gap-1.5">
              {flow.detection.compose.services.map((service) => (
                <Tag key={service.name} mono className="max-w-full whitespace-normal">
                  {service.name}
                </Tag>
              ))}
            </div>
            {flow.detection.compose.services.length > 1 && (
              <Field
                label="Primary service"
                htmlFor="compose-primary-service"
                hint="This service determines readiness and the release container."
                info="The default service builds an image or publishes a port. Databases are excluded from automatic selection."
              >
                <Select
                  value={
                    configuration.build.primaryService ??
                    flow.detection.compose.primaryService ??
                    flow.detection.compose.services[0].name
                  }
                  onValueChange={(value) =>
                    updateBuild({
                      primaryService:
                        value === flow.detection?.compose?.primaryService ? undefined : value,
                    })
                  }
                >
                  <SelectTrigger id="compose-primary-service" className="w-full font-mono">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {flow.detection.compose.services.map((service) => (
                      <SelectItem key={service.name} value={service.name} className="font-mono">
                        {service.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
            )}
            {flow.detection.compose.unsupported.map((item) => (
              <Notice key={item} tone="warning" title="Needs explicit review">
                {item}
              </Notice>
            ))}
            <Disclosure quiet summary="Effective Compose plan">
              <Well className="text-hint whitespace-pre-wrap sm:max-h-72">
                {flow.detection.compose.preview}
              </Well>
            </Disclosure>
          </div>
        )}
      </FormSection>

      {flow.detection && flow.detection.candidates?.length > 1 && (
        <DetectedBuilds
          detection={flow.detection}
          busy={busy === "detect"}
          onPick={onPickCandidate}
        />
      )}

      {isGitSource && (
        <Disclosure
          id={SECTION_IDS.build}
          open={needsBuild || buildOpen}
          onOpenChange={setBuildOpen}
          facts={buildFacts}
          summary="Build & output settings"
        >
          {/* Three groups, not one auto-flowing grid. With every field in one
              `grid-cols-2` the pairs that land side by side are whichever ones
              the conditionals happen to leave adjacent — add a package manager
              and "Build command" slides under "Output directory", so the same
              fold reads as a different form on two repositories. Grouped, the
              reader gets the pipeline in the order it runs: what builds it,
              what it runs, where the files are. */}
          <div
            className="space-y-5 wrap-anywhere"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
          >
            <FieldRow columns={2}>
              <Field
                label="Build method"
                htmlFor="build-method"
                error={errors.buildMethod}
                hint={buildMethodHint(configuration.build.method, flow.candidate?.railpackProvider)}
              >
                <Select
                  value={configuration.build.method}
                  onValueChange={(value) =>
                    updateBuild(buildMethodPatch(value as DeploymentBuildMethod))
                  }
                >
                  <SelectTrigger id="build-method" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {BUILD_METHODS.map(([method, label, description]) => (
                      <SelectItem key={method} value={method} hint={description}>
                        {label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
              {configuration.build.method === "railpack" && (
                <Field label="Railpack provider" htmlFor="railpack-provider">
                  <Select
                    value={configuration.build.railpackProvider ?? "detect"}
                    onValueChange={(value) =>
                      updateBuild({
                        railpackProvider:
                          value === "detect" ? undefined : (value as RailpackProvider),
                      })
                    }
                  >
                    <SelectTrigger id="railpack-provider" className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="detect">Railpack&apos;s detection</SelectItem>
                      {RAILPACK_PROVIDERS.map(([provider, label]) => (
                        <SelectItem key={provider} value={provider}>
                          {label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </Field>
              )}
              {configuration.build.method === "railpack" && (
                <Field
                  label="Railpack configuration"
                  htmlFor="railpack-config"
                  hint="Defaults to railpack.json if present."
                  error={errors.railpackConfig}
                >
                  <Input
                    id="railpack-config"
                    className="font-mono"
                    value={configuration.build.railpackConfig ?? ""}
                    onChange={(event) =>
                      updateBuild({ railpackConfig: event.target.value.trim() || undefined })
                    }
                    placeholder="railpack.json"
                  />
                </Field>
              )}
              {configuration.build.method === "recipe" && (
                <Field label="Language" htmlFor="recipe">
                  <Select
                    value={configuration.build.recipe ?? "node"}
                    onValueChange={(value) => {
                      const recipe = value as DeploymentRecipe
                      updateBuild({
                        recipe,
                        goVersion: recipe === "go" ? configuration.build.goVersion : undefined,
                        goPackage: recipe === "go" ? configuration.build.goPackage : undefined,
                        cargoBin: recipe === "rust" ? configuration.build.cargoBin : undefined,
                        pythonVersion:
                          recipe === "python" ? configuration.build.pythonVersion : undefined,
                        phpVersion: recipe === "php" ? configuration.build.phpVersion : undefined,
                        javaVersion:
                          recipe === "java" ? configuration.build.javaVersion : undefined,
                        dotnetVersion:
                          recipe === "dotnet" ? configuration.build.dotnetVersion : undefined,
                        // The PHP and Python recipes' asset stages, and the
                        // Ruby and Elixir builds' assets, install through the
                        // same Node install, so the choices survive the move.
                        nodeVersion:
                          recipe === "node" || installsAssetsWithNode(recipe)
                            ? configuration.build.nodeVersion
                            : undefined,
                        packageManager:
                          recipe === "node" || installsAssetsWithNode(recipe)
                            ? configuration.build.packageManager
                            : undefined,
                      })
                    }}
                  >
                    <SelectTrigger id="recipe" className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {/* Every recipe the builder actually has a toolchain
                          for, from the one list the product keeps. Three of
                          the eight were offered here, so a Rust or PHP
                          repository detection read correctly could not be
                          corrected when it read wrongly. */}
                      {RECIPE_LABELS.map(([recipe, label]) => (
                        <SelectItem key={recipe} value={recipe}>
                          {label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </Field>
              )}
              {configuration.build.method === "recipe" &&
                (configuration.build.recipe === "node" ||
                  (installsAssetsWithNode(configuration.build.recipe) &&
                    (flow.candidate?.nodeInstalls?.length ?? 0) > 0)) && (
                  <Field
                    label="Package manager"
                    htmlFor="package-manager"
                    hint={
                      packageManagerReading(flow.candidate, configuration.build.packageManager) ??
                      ((flow.candidate?.packageManagers?.length ?? 0) > 1 &&
                      !flow.candidate?.packageManager
                        ? `Multiple lockfiles. Choose ${flow.candidate?.packageManagers?.join(" or ")}.`
                        : undefined)
                    }
                  >
                    <Select
                      value={configuration.build.packageManager ?? "lockfile"}
                      onValueChange={(value) => {
                        const packageManager =
                          value === "lockfile" ? undefined : (value as NodePackageManager)
                        // The PHP, Ruby and Elixir recipes' commands are
                        // their own; only the asset install follows the
                        // manager, and it names its own.
                        updateBuild(
                          installsAssetsWithNode(configuration.build.recipe)
                            ? { packageManager }
                            : {
                                packageManager,
                                ...commandsForPackageManager(
                                  flow.candidate,
                                  configuration.build,
                                  packageManager,
                                ),
                              },
                        )
                      }}
                    >
                      <SelectTrigger id="package-manager" className="w-full">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem
                          value="lockfile"
                          hint={automaticPackageManagerHint(flow.candidate)}
                        >
                          From the lockfile
                        </SelectItem>
                        {packageManagerOptions(flow.candidate).map((option) => (
                          <SelectItem
                            key={option.value}
                            value={option.value}
                            hint={option.hint}
                            disabled={option.disabled}
                          >
                            {option.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </Field>
                )}
              {configuration.build.method === "recipe" && configuration.build.recipe === "go" && (
                <Field
                  label="Go main package"
                  htmlFor="go-package"
                  hint={
                    (flow.candidate?.goMainPackages?.length ?? 0) > 1
                      ? `Choose a command to build from ${goMainPackageList(flow.candidate)}.`
                      : "Leave empty to build the module's only command."
                  }
                >
                  <Input
                    id="go-package"
                    value={configuration.build.goPackage ?? ""}
                    onChange={(event) =>
                      updateBuild({
                        goPackage: event.target.value.replace(/^\.\//, "") || undefined,
                      })
                    }
                    placeholder={flow.candidate?.goPackage ?? "cmd/api"}
                    className="font-mono"
                  />
                </Field>
              )}
              {configuration.build.method === "recipe" &&
                configuration.build.recipe === "rust" &&
                (flow.candidate?.rust?.binaries?.length ?? 0) > 1 && (
                  <Field
                    label="Rust binary"
                    htmlFor="cargo-bin"
                    hint={
                      flow.candidate?.rust?.binary
                        ? `Defaults to ${flow.candidate.rust.binary}. Available binaries include ${flow.candidate.rust.binaries?.join(", ")}.`
                        : `Choose a binary to serve from ${flow.candidate?.rust?.binaries?.join(", ")}.`
                    }
                  >
                    <Input
                      id="cargo-bin"
                      value={configuration.build.cargoBin ?? ""}
                      onChange={(event) =>
                        updateBuild({ cargoBin: event.target.value.trim() || undefined })
                      }
                      placeholder={flow.candidate?.rust?.binary || "server"}
                      className="font-mono"
                    />
                  </Field>
                )}
              {configuration.build.method === "recipe" && configuration.build.recipe === "go" && (
                <Field
                  label="Go version"
                  htmlFor="go-version"
                  info="Leave empty to use .go-version or go.mod."
                >
                  <Input
                    id="go-version"
                    value={configuration.build.goVersion ?? ""}
                    onChange={(event) => updateBuild({ goVersion: event.target.value })}
                    placeholder={GO_VERSIONS.at(-1)}
                  />
                </Field>
              )}
              {configuration.build.method === "recipe" &&
                ((configuration.build.recipe ?? "node") === "node" ||
                  (installsAssetsWithNode(configuration.build.recipe) &&
                    (flow.candidate?.nodeInstalls?.length ?? 0) > 0)) && (
                  <Field
                    label="Node version"
                    htmlFor="node-version"
                    hint={
                      flow.candidate?.nodeVersion &&
                      `Defaults to Node ${flow.candidate.nodeVersion}.`
                    }
                    info="Leave empty to use .nvmrc, .node-version or engines.node."
                    error={errors.nodeVersion}
                  >
                    <Input
                      id="node-version"
                      value={configuration.build.nodeVersion ?? ""}
                      onChange={(event) =>
                        updateBuild({ nodeVersion: event.target.value || undefined })
                      }
                      placeholder="22"
                    />
                  </Field>
                )}
              {configuration.build.method === "recipe" &&
                configuration.build.recipe === "python" && (
                  <Field
                    label="Python version"
                    htmlFor="python-version"
                    info="Leave empty to use .python-version, runtime.txt, .tool-versions, Pipfile or pyproject.toml."
                    error={errors.pythonVersion}
                  >
                    <Input
                      id="python-version"
                      value={configuration.build.pythonVersion ?? ""}
                      onChange={(event) => updateBuild({ pythonVersion: event.target.value })}
                      placeholder="3.13"
                    />
                  </Field>
                )}
              {configuration.build.method === "recipe" && configuration.build.recipe === "java" && (
                <Field
                  label="Java version"
                  htmlFor="java-version"
                  hint={javaVersionReading(flow.candidate)}
                  info="The default comes from pom.xml, Gradle or a version file."
                  error={errors.javaVersion}
                >
                  <Select
                    value={configuration.build.javaVersion ?? "auto"}
                    onValueChange={(value) =>
                      updateBuild({ javaVersion: value === "auto" ? undefined : value })
                    }
                  >
                    <SelectTrigger id="java-version" className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="auto">From the build files</SelectItem>
                      {JAVA_VERSIONS.map((version) => (
                        <SelectItem key={version} value={version}>
                          Java {version}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </Field>
              )}
              {configuration.build.method === "recipe" &&
                configuration.build.recipe === "dotnet" && (
                  <Field
                    label=".NET version"
                    htmlFor="dotnet-version"
                    hint={dotnetVersionReading(flow.candidate)}
                    info="The default comes from the target framework and global.json."
                    error={errors.dotnetVersion}
                  >
                    <Select
                      value={configuration.build.dotnetVersion ?? "auto"}
                      onValueChange={(value) =>
                        updateBuild({ dotnetVersion: value === "auto" ? undefined : value })
                      }
                    >
                      <SelectTrigger id="dotnet-version" className="w-full">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="auto">From the project</SelectItem>
                        {DOTNET_VERSIONS.map((version) => (
                          <SelectItem key={version} value={version}>
                            .NET {version}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </Field>
                )}
              {configuration.build.method === "dockerfile" && (
                <Field label="Dockerfile path" htmlFor="dockerfile">
                  <Input
                    id="dockerfile"
                    className="font-mono"
                    value={configuration.build.dockerfile ?? "Dockerfile"}
                    // A stage belongs to the file it was read from; another
                    // file keeping it would fail with "not a stage".
                    onChange={(event) =>
                      updateBuild({ dockerfile: event.target.value, target: undefined })
                    }
                  />
                </Field>
              )}
              {configuration.build.method === "dockerfile" && (
                <Field
                  label="Stage"
                  htmlFor="dockerfile-target"
                  hint={dockerfileStageHint(flow.candidate?.dockerfileStages)}
                  error={errors.target}
                >
                  <Input
                    id="dockerfile-target"
                    className="font-mono"
                    value={configuration.build.target ?? ""}
                    onChange={(event) =>
                      updateBuild({ target: event.target.value.trim() || undefined })
                    }
                    placeholder="the last stage"
                  />
                </Field>
              )}
            </FieldRow>

            {configuration.build.method !== "dockerfile" && (
              <FieldRow columns={2}>
                <Field
                  label="Build command"
                  htmlFor="build-command"
                  hint={
                    configuration.build.method === "railpack"
                      ? "Defaults to the Railpack build plan."
                      : undefined
                  }
                >
                  <Input
                    id="build-command"
                    value={configuration.build.buildCommand ?? ""}
                    onChange={(event) => updateBuild({ buildCommand: event.target.value })}
                    placeholder="npm run build"
                    className="font-mono"
                  />
                </Field>
                <Field
                  label="Start command"
                  htmlFor="start-command"
                  error={missingOutput ? undefined : errors.startCommand}
                >
                  <Input
                    id="start-command"
                    value={configuration.build.startCommand ?? ""}
                    onChange={(event) => updateBuild({ startCommand: event.target.value })}
                    placeholder="npm run start"
                    className="font-mono"
                  />
                </Field>
              </FieldRow>
            )}

            <FieldRow columns={2}>
              <Field
                label="Root directory"
                htmlFor="root-directory"
                info="Set this to build a subdirectory of the repository."
              >
                <Input
                  id="root-directory"
                  value={configuration.build.rootDirectory ?? ""}
                  onChange={(event) => updateBuild({ rootDirectory: event.target.value })}
                  placeholder="apps/web"
                  className="font-mono"
                />
              </Field>
              <Field
                label="Output directory"
                htmlFor="output-directory"
                hint={
                  configuration.build.method === "recipe"
                    ? "For static sites, leave the start command empty."
                    : "Set only for a site with no server process."
                }
                error={
                  missingOutput ? "Set the directory to serve, such as dist or out." : undefined
                }
              >
                <Input
                  id="output-directory"
                  value={configuration.build.outputDirectory ?? ""}
                  onChange={(event) => updateBuild({ outputDirectory: event.target.value })}
                  placeholder="dist"
                  className="font-mono"
                />
              </Field>
            </FieldRow>

            {(configuration.build.method === "static" ||
              (configuration.build.method === "recipe" &&
                Boolean(configuration.build.outputDirectory))) && (
              <OptionRow
                title="Single-page application"
                checked={configuration.build.spaFallback ?? false}
                onCheckedChange={(spaFallback) =>
                  updateBuild({ spaFallback: spaFallback || undefined })
                }
              />
            )}
          </div>
        </Disclosure>
      )}

      {isGitSource && (
        <Disclosure summary="Build secrets & release tasks" facts={extraFacts}>
          <BuildExtras configuration={configuration} onChange={setConfiguration} errors={errors} />
        </Disclosure>
      )}
    </>
  )
}
