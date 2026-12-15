"use client"

import { Explain } from "@/components/explain"
import { useState } from "react"
import { Copy, Layers, LockClosed } from "@/components/icons"
import { ApiError, get, post, refusedIndex } from "@/lib/api"
import { copyText } from "@/lib/clipboard"
import { notify } from "@/lib/toast"
import { useAuth } from "@/hooks/use-auth"
import { usePoll } from "@/hooks/use-poll"
import type {
  DeploymentBuildEvidence,
  DeploymentConfiguration,
  DeploymentDetectedSystemPackage,
  DeploymentDetectionChange,
  DeploymentDetectionProposal,
  DeploymentEnvironmentConfiguration,
  DeploymentRecipe,
  DeploymentRunSnapshot,
  NodePackageManager,
  RailpackProvider,
} from "@/lib/types"
import { ChoiceGrid, ProductCard } from "@/components/choice-card"
import { Disclosure, Field, FieldRow, FormNote, OptionRow } from "@/components/form"
import {
  ProductGlyph,
  ProductGlyphs,
  ProductLogo,
  imageProduct,
  imageProducts,
  recipeProduct,
  variableProduct,
} from "@/components/product-logo"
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
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
  InputGroupText,
} from "@/components/ui/input-group"
import { useProject } from "@/components/deploy/project-context"
import {
  NODE_VERSION,
  PHP_VERSION,
  DOTNET_VERSION,
  DOTNET_VERSIONS,
  GO_VERSION,
  GO_VERSIONS,
  JAVA_VERSION,
  JAVA_VERSIONS,
  PYTHON_VERSION,
  automaticPackageManagerHint,
  commandsForPackageManager,
  dotnetVersionReading,
  goMainPackageList,
  installsAssetsWithNode,
  javaVersionReading,
  packageManagerOptions,
  packageManagerReading,
  publicBuildVariable,
  validateConfiguration,
} from "@/components/deploy/deployment-defaults"
import {
  RAILPACK_DEFAULT_VERSION,
  RAILPACK_PROVIDERS,
  RECIPE_SHORT,
  railpackProviderLabel,
} from "@/components/deploy/vocabulary"
import { useConfiguration, useSettingDraft } from "@/components/deploy/settings/use-configuration"
import { SettingForm, SettingSection, settingStatus } from "@/components/settings/setting-card"
import { SettingsPage } from "@/components/settings/settings-page"
import { ReleaseTasks, type ReleaseTask } from "@/components/deploy/settings/release-tasks"
import { RehearsalForm } from "@/components/deploy/settings/rehearsal"
import { VulnerabilityScanForm } from "@/components/deploy/settings/vulnerability-scan"
import { Segments } from "@/components/segments"
import { DockerfileView, dockerfileFacts } from "@/components/deploy/settings/dockerfile-view"
import { DetectionProposalPanel } from "@/components/deploy/settings/detection-proposal"
import {
  applyDetectionChanges,
  buildFieldChange,
  proposedValue,
} from "@/components/deploy/settings/detection-changes"

/**
 * How the release is built — which toolchain, from which directory, into
 * what image — and the tasks that run between the build and the release.
 *
 * It opens on four readings (§15 pass 2, which this page had skipped: twelve
 * grey fields and not one figure, on the one page that is about which
 * toolchain makes the project). What it builds with and the release tasks
 * are read from the draft, because what is being set is what the page is
 * about; how long the last build took and what it made are read from the live
 * release's own Build step, because that is the one thing the form cannot
 * say. The builder is a grid of the products themselves rather than a select
 * of their names (§14), and it offers all eight recipes the backend builds —
 * the select it replaced offered three.
 *
 * Two forms, two saves: Build (four sections, one PUT) and Release
 * tasks. Each keeps its own draft, keyed on its own saved value, so saving
 * one never restarts the other's unsaved edits.
 *
 * What a field needs while it is typed stays under it — what the repository
 * declares, what detection proposes; where Auto looks and why a field exists
 * is behind its ⓘ. A head says only what no field under it already shows,
 * and what a press reveals — a recipe's own fields, a proposal, a new answer
 * under a field — rises into place rather than snapping in.
 */

type BuildPlan = DeploymentConfiguration["build"]

/**
 * The part of the build plan the Build form edits. Release tasks are their
 * own form, and the framework is the server's to record — neither belongs in
 * this draft, or saving release tasks would restart it.
 */
type BuildDraft = Omit<BuildPlan, "releaseTasks" | "framework">

function buildDraftOf(build: BuildPlan): BuildDraft {
  const draft: BuildPlan = { ...build }
  delete draft.releaseTasks
  delete draft.framework
  return draft
}

function useBuildDraft(projectId: number, configuration: DeploymentEnvironmentConfiguration) {
  return useSettingDraft(`deploy.${projectId}.settings.build`, buildDraftOf(configuration.build))
}

function useTasksDraft(projectId: number, configuration: DeploymentEnvironmentConfiguration) {
  return useSettingDraft<ReleaseTask[]>(
    `deploy.${projectId}.settings.releaseTasks`,
    configuration.build.releaseTasks ?? [],
  )
}

/** The scalar `build.*` fields a validation refusal can name, and the field each is drawn in. */
const BUILD_FIELD_IDS: Record<string, string> = {
  "build.method": "build-method",
  "build.recipe": "build-method",
  "build.packageManager": "build-package-manager",
  "build.rootDirectory": "build-root",
  "build.goVersion": "build-go-version",
  "build.goPackage": "build-go-package",
  "build.cargoBin": "build-cargo-bin",
  "build.pythonVersion": "build-python-version",
  "build.nodeVersion": "build-node-version",
  "build.phpVersion": "build-php-version",
  "build.systemPackages": "build-system-packages",
  "build.javaVersion": "build-java-version",
  "build.dotnetVersion": "build-dotnet-version",
  "build.spaFallback": "build-spa",
  "build.dockerfile": "build-dockerfile",
  "build.target": "build-target",
  "build.railpackVersion": "build-method",
  "build.railpackProvider": "build-railpack-provider",
  "build.railpackConfig": "build-railpack-config",
  "build.primaryService": "build-primary-service",
  "build.buildCommand": "build-command",
  "build.startCommand": "build-start",
  "build.outputDirectory": "build-output",
  "build.targetPlatform": "build-platform",
}

/** Which section head a refused field belongs to, so the head says "Not saved" too. */
const FIELD_SECTION: Record<string, "build" | "commands" | "image"> = {
  "build-method": "build",
  "build-package-manager": "build",
  "build-go-version": "build",
  "build-go-package": "build",
  "build-cargo-bin": "build",
  "build-python-version": "build",
  "build-system-packages": "build",
  "build-java-version": "build",
  "build-dotnet-version": "build",
  "build-dockerfile": "build",
  "build-target": "build",
  "build-railpack-provider": "build",
  "build-railpack-config": "build",
  "build-primary-service": "build",
  "build-root": "commands",
  "build-command": "commands",
  "build-start": "commands",
  "build-output": "commands",
  "build-spa": "commands",
  "build-platform": "image",
}

const GO_ERROR = `Use Go ${GO_VERSIONS.slice(0, -1).join(", ")} or ${GO_VERSIONS.at(-1)}, or leave empty to follow go.mod.`

/**
 * A version picker is a row of segments, so there is no input to carry the
 * runtime's mark the way Go's version box does; it leads the label instead.
 */
function RuntimeLabel({ recipe, children }: { recipe: string; children: React.ReactNode }) {
  const product = recipeProduct(recipe)
  return (
    <>
      {product && <ProductGlyph id={product} />}
      {children}
    </>
  )
}

/**
 * A hint that answers the reader's last press — the install a package manager
 * runs, what detection proposes — keyed on its words, so a new answer rises in
 * (§11) rather than being repainted in place under the pointer.
 */
function answer(text: string | undefined) {
  return (
    text && (
      <span key={text} className="block animate-rise">
        {text}
      </span>
    )
  )
}

type Builder = {
  key: string
  label: string
  /** The product the card is drawn as; a builder with no logo of its own has `fallback`. */
  product?: string
  fallback?: typeof Layers
  detail: string
  method: "recipe" | "dockerfile" | "static" | "railpack"
  recipe?: DeploymentRecipe
}

/**
 * Every way a Git or local source can be built: the fifteen recipes the
 * backend's `validRecipe` accepts, then a Dockerfile of the project's own, a
 * static site and Railpack. The detail is a word about the toolchain or what
 * decides it, short enough for the five-across grid at 1280, where a card has
 * about 60px for it.
 */
const BUILDERS: Builder[] = [
  {
    key: "node",
    label: RECIPE_SHORT.node,
    product: "nodejs",
    detail: "JavaScript",
    method: "recipe",
    recipe: "node",
  },
  {
    key: "python",
    label: RECIPE_SHORT.python,
    product: "python",
    detail: "3.10–3.14",
    method: "recipe",
    recipe: "python",
  },
  {
    key: "go",
    label: RECIPE_SHORT.go,
    product: "go",
    detail: `${GO_VERSIONS[0]}–${GO_VERSIONS.at(-1)}`,
    method: "recipe",
    recipe: "go",
  },
  {
    key: "rust",
    label: RECIPE_SHORT.rust,
    product: "rust",
    detail: "Cargo",
    method: "recipe",
    recipe: "rust",
  },
  {
    key: "java",
    label: RECIPE_SHORT.java,
    product: "java",
    detail: "Maven/Gradle",
    method: "recipe",
    recipe: "java",
  },
  {
    key: "dotnet",
    label: RECIPE_SHORT.dotnet,
    product: "dotnet",
    detail: "ASP.NET Core",
    method: "recipe",
    recipe: "dotnet",
  },
  {
    key: "deno",
    label: RECIPE_SHORT.deno,
    product: "deno",
    detail: "deno.json",
    method: "recipe",
    recipe: "deno",
  },
  {
    key: "php",
    label: RECIPE_SHORT.php,
    product: "php",
    detail: "FrankenPHP",
    method: "recipe",
    recipe: "php",
  },
  {
    key: "site",
    // Shorter than the recipe's name, which a fifth of the settings column
    // cut to "Site genera…" at 1440 (PGD-29); the detail names the tools.
    label: "Static site",
    product: "nginx-static",
    detail: "Hugo · Jekyll",
    method: "recipe",
    recipe: "site",
  },
  {
    key: "ruby",
    label: RECIPE_SHORT.ruby,
    product: "ruby",
    detail: "Bundler",
    method: "recipe",
    recipe: "ruby",
  },
  {
    key: "elixir",
    label: RECIPE_SHORT.elixir,
    product: "elixir",
    detail: "mix release",
    method: "recipe",
    recipe: "elixir",
  },
  {
    key: "scala",
    label: RECIPE_SHORT.scala,
    product: "scala",
    detail: "sbt",
    method: "recipe",
    recipe: "scala",
  },
  {
    key: "clojure",
    label: RECIPE_SHORT.clojure,
    product: "clojure",
    detail: "uberjar",
    method: "recipe",
    recipe: "clojure",
  },
  {
    key: "dart",
    label: RECIPE_SHORT.dart,
    product: "dart",
    detail: "AOT exe",
    method: "recipe",
    recipe: "dart",
  },
  {
    key: "gleam",
    label: RECIPE_SHORT.gleam,
    product: "gleam",
    detail: "BEAM",
    method: "recipe",
    recipe: "gleam",
  },
  {
    key: "dockerfile",
    label: "Dockerfile",
    product: "docker",
    detail: "your own",
    method: "dockerfile",
  },
  {
    key: "static",
    label: "Static site",
    product: "nginx-static",
    detail: "nginx",
    method: "static",
  },
  {
    key: "railpack",
    label: "Railpack",
    // Railpack ships no mark this dashboard carries; the glyph says layers.
    fallback: Layers,
    detail: "its detection",
    method: "railpack",
  },
]

/**
 * Each manager's lockfile by name, for a project whose saved evidence predates
 * detection reading them; with it, each card says whether its lockfile
 * matches package.json.
 */
const LOCKFILE_NAMES: Record<NodePackageManager, string> = {
  bun: "bun.lock",
  npm: "package-lock",
  pnpm: "pnpm-lock",
  yarn: "yarn.lock",
}

const PYTHON_VERSIONS = ["3.10", "3.11", "3.12", "3.13", "3.14"]
const NODE_VERSIONS = ["20", "22", "24"]
const PHP_VERSIONS = ["8.2", "8.3", "8.4", "8.5"]

// `validateConfiguration` wants the plan's variable shape (a value or
// reference the operator typed); the read model's `DeploymentVariable` never
// carries a value and reports a typed reference as an object. Only the name
// and scopes matter to this validator, so that is all the adapter keeps.
function planVariables(configuration: DeploymentEnvironmentConfiguration) {
  return configuration.variables.map((variable) => ({
    name: variable.name,
    sensitivity: variable.sensitivity,
    scopes: variable.scopes as string[],
  }))
}

/**
 * The record of the build behind the live release: one read of that run's
 * steps, for what its Build step prepared — the toolchain and the base images
 * the Build and Image heads name. Read when the page opens rather than when
 * the form does, so it is usually in by the time the configuration is.
 */
function useLastBuild(projectId: number): DeploymentBuildEvidence | undefined {
  const project = useProject()
  const runId = project.liveRelease?.runId ?? project.liveRun?.id
  const snapshot = usePoll(
    (signal) => get<DeploymentRunSnapshot>(`/deploy/${projectId}/runs/${runId}`, undefined, signal),
    0,
    [projectId, runId],
    { enabled: runId !== undefined },
  )
  if (runId === undefined) return undefined
  const step = snapshot.data?.steps.filter((one) => one.key === "build_artifact").at(-1)
  return step?.evidence as DeploymentBuildEvidence | undefined
}

export function BuildSettings({
  projectId,
  environmentId,
}: {
  projectId: number
  environmentId: number
}) {
  const state = useConfiguration(projectId, environmentId)
  const lastBuild = useLastBuild(projectId)
  const legacy = state.configuration?.build.method === "legacy_compose"
  return (
    <SettingsPage state={state} pageKinds={["build"]}>
      {(configuration) =>
        legacy ? (
          <SettingSection
            id="build"
            title="Build"
            state={
              <span className="flex items-center gap-1.5">
                <ProductGlyph id="docker-compose" />
                Compose, as checked out
              </span>
            }
          >
            <FormNote>
              Legacy Compose projects build from their compose file directly and have no build
              settings here.
            </FormNote>
          </SettingSection>
        ) : (
          <>
            <BuildForm
              projectId={projectId}
              configuration={configuration}
              lastBuild={lastBuild}
              save={state.save}
            />
            <ReleaseTasksForm
              projectId={projectId}
              configuration={configuration}
              save={state.save}
            />
            <RehearsalForm
              projectId={projectId}
              environmentId={environmentId}
              configuration={configuration}
            />
            <VulnerabilityScanForm projectId={projectId} environmentId={environmentId} />
          </>
        )
      }
    </SettingsPage>
  )
}

type Save = ReturnType<typeof useConfiguration>["save"]

/**
 * The Build form: which builder, the commands it runs, the image it makes and
 * which variables reach which stage — four section heads, one save, because one
 * PUT writes all of it.
 */
function BuildForm({
  projectId,
  configuration,
  lastBuild,
  save,
}: {
  projectId: number
  configuration: DeploymentEnvironmentConfiguration
  lastBuild?: DeploymentBuildEvidence
  save: Save
}) {
  const { can } = useAuth()
  const canEdit = can("system.admin")
  const project = useProject()
  const { deployment } = project.detail
  const draft = useBuildDraft(projectId, configuration)
  const build = draft.value
  const setBuild = (next: BuildDraft) => draft.set(next)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string>()
  const [fieldError, setFieldError] = useState<{ id: string; message: string }>()
  const errorFor = (id: string) => (fieldError?.id === id ? fieldError.message : undefined)
  const refusedIn = (section: string) =>
    fieldError !== undefined && FIELD_SECTION[fieldError.id] === section

  // Detect again: the source read now, compared with the saved plan. Only the
  // build fields are this form's to apply, into the draft; a field already
  // matching what detection proposes has nothing left to offer.
  const [proposal, setProposal] = useState<DeploymentDetectionProposal>()
  const [detecting, setDetecting] = useState(false)
  const detect = async () => {
    setDetecting(true)
    try {
      setProposal(
        await post<DeploymentDetectionProposal>(
          `/deploy/${projectId}/environments/${project.environmentId}/detect`,
          {},
        ),
      )
    } catch (caught) {
      notify.error("Could not read the source again", caught)
    } finally {
      setDetecting(false)
    }
  }
  const draftValue = (field: string) =>
    field === "build.spaFallback"
      ? String(Boolean(build.spaFallback))
      : String(build[field.slice("build.".length) as keyof BuildDraft] ?? "")
  const proposed = (proposal?.changes ?? [])
    .filter(buildFieldChange)
    .filter((change) => draftValue(change.field) !== change.detected)
  const proposedFor = (field: string) => {
    const change = proposed.find((one) => one.field === field)
    return change && `Detection proposes ${proposedValue(change, change.detected)}.`
  }
  const applyProposed = (changes: DeploymentDetectionChange[]) =>
    setBuild(applyDetectionChanges(build, configuration.runtime, changes).build)

  const submit = async () => {
    // Said field by field rather than spread over the saved plan: a field the
    // draft cleared comes back from session storage absent, and a spread would
    // put the saved value back under it.
    const next: BuildPlan = {
      ...build,
      releaseTasks: configuration.build.releaseTasks,
      framework: configuration.build.framework,
    }
    if (
      next.method === "recipe" &&
      next.recipe === "go" &&
      next.goVersion &&
      !GO_VERSION.test(next.goVersion)
    ) {
      setFieldError({ id: "build-go-version", message: GO_ERROR })
      return false
    }
    const errors = validateConfiguration(
      { ...configuration, build: next, variables: planVariables(configuration) },
      deployment.profile,
    )
    if (errors.target) {
      setFieldError({ id: "build-target", message: errors.target })
      return false
    }
    if (errors.systemPackages) {
      setFieldError({ id: "build-system-packages", message: errors.systemPackages })
      return false
    }
    if (errors.railpackConfig) {
      setFieldError({ id: "build-railpack-config", message: errors.railpackConfig })
      return false
    }
    const refusal =
      errors.buildMethod ||
      errors.buildSecrets ||
      errors.pythonVersion ||
      errors.nodeVersion ||
      errors.phpVersion ||
      errors.javaVersion ||
      errors.dotnetVersion
    if (refusal) {
      setError(refusal)
      return false
    }
    setError(undefined)
    setFieldError(undefined)
    setSaving(true)
    try {
      // Release tasks and the detected framework are not this form's to
      // write, so they are taken from the copy the save goes out against.
      await save({
        build: (latest) => ({
          ...next,
          releaseTasks: latest.build.releaseTasks,
          framework: latest.build.framework,
        }),
      })
      return true
    } catch (caught) {
      if (caught instanceof ApiError && caught.field && BUILD_FIELD_IDS[caught.field]) {
        setFieldError({ id: BUILD_FIELD_IDS[caught.field], message: caught.message })
      } else if (caught instanceof ApiError && (caught.status === 422 || caught.status === 400)) {
        // Most plan refusals name no field — a path outside the source, a
        // recipe that cannot build this — so they are the form's sentence.
        setError(caught.message)
      } else {
        notify.error("Could not save build settings", caught)
      }
      return false
    } finally {
      setSaving(false)
    }
  }

  const buildable =
    build.method === "recipe" ||
    build.method === "dockerfile" ||
    build.method === "static" ||
    build.method === "railpack"
  // A Compose stack from a repository is built here too — every service's
  // image, from the root directory, for the target platform, with or without
  // the cache (build_artifacts.go) — so it keeps those fields. What it has no
  // use for is a builder: a card pressed in the grid would quietly turn the
  // project away from Compose.
  const builds = buildable || build.method === "compose"
  const picks = (deployment.sourceKind === "git" || deployment.sourceKind === "local") && buildable
  const recipe = build.recipe ?? "node"
  const evidence = lastBuild?.result
  const buildVariables = configuration.variables.filter((variable) =>
    variable.scopes.includes("build"),
  )
  const stageOf = (name: string) =>
    build.secrets?.find((binding) => binding.variable === name)?.step ?? "build"
  const installOnly = buildVariables.filter((variable) => stageOf(variable.name) === "install")
  const subdirectory = configuration.source?.subdirectory?.replace(/^\/+|\/+$/g, "")
  const root = build.rootDirectory?.replace(/^\/+|\/+$/g, "")
  const bunLastBuild = evidence?.prepared?.baseImages?.some((base) =>
    base.reference.startsWith("oven/bun"),
  )
  // What detection read for the code this build still describes; absent
  // once the build moved to a directory or recipe detection did not read.
  const detected = configuration.detected
  // "Lockfile" resolves to the manager detection chose, so a command left on
  // another manager's runner moves with it instead of staying behind on an
  // image that lacks that runner.
  const choosePackageManager = (packageManager: NodePackageManager | undefined) =>
    setBuild({
      ...build,
      packageManager,
      ...(installsAssetsWithNode(recipe)
        ? {}
        : commandsForPackageManager(detected, build, packageManager)),
    })
  // What the last build did is said only while the draft still builds the
  // same way: a Node toolchain or a Node Dockerfile under a Python recipe
  // would be a stale fact dressed as a current one.
  const asLastBuilt =
    evidence?.prepared?.method === build.method &&
    (build.method !== "recipe" || evidence.prepared.recipe === recipe)
  const preview = asLastBuilt ? evidence?.prepared?.dockerfilePreview?.trimEnd() : undefined
  const lastToolchain =
    asLastBuilt && evidence?.prepared?.toolchain
      ? [
          evidence.prepared.nodeVersion && `node ${evidence.prepared.nodeVersion}`,
          evidence.prepared.toolchain,
        ]
          .filter(Boolean)
          .join(" · ")
      : undefined
  const baseImages = evidence?.prepared?.baseImages?.map((base) => base.reference) ?? []
  // What Railpack decided for the last build, while the draft still builds with it.
  const lastRailpack = asLastBuilt ? evidence?.prepared?.railpack : undefined
  const reaching = buildVariables.length - installOnly.length

  const choose = (choice: Builder) => {
    // Pressing the builder already chosen changes nothing, not even a recipe
    // saved without one that the grid draws as Node.
    if (
      choice.method === "recipe"
        ? build.method === "recipe" && recipe === choice.recipe
        : build.method === choice.method
    )
      return
    if (choice.method === "recipe") {
      const next = choice.recipe
      setBuild({
        ...build,
        method: "recipe",
        recipe: next,
        secrets: build.method === "recipe" ? build.secrets : [],
        goVersion: next === "go" ? build.goVersion : undefined,
        goPackage: next === "go" ? build.goPackage : undefined,
        cargoBin: next === "rust" ? build.cargoBin : undefined,
        pythonVersion: next === "python" ? build.pythonVersion : undefined,
        phpVersion: next === "php" ? build.phpVersion : undefined,
        systemPackages: next === "python" ? build.systemPackages : undefined,
        javaVersion: next === "java" ? build.javaVersion : undefined,
        dotnetVersion: next === "dotnet" ? build.dotnetVersion : undefined,
        // The PHP and Python recipes' asset stages, and the Ruby and Elixir
        // builds' assets, install through the same Node install, so the
        // choices survive the move between them.
        nodeVersion:
          next === "node" || installsAssetsWithNode(next) ? build.nodeVersion : undefined,
        packageManager:
          next === "node" || installsAssetsWithNode(next) ? build.packageManager : undefined,
      })
      return
    }
    // A recipe is valid only for the automatic builder (planning_model.go),
    // so leaving it for a Dockerfile or a static site clears everything that
    // belongs to one — the save used to be refused for the recipe left behind.
    setBuild({
      ...build,
      method: choice.method,
      recipe: undefined,
      secrets: [],
      goVersion: undefined,
      goPackage: undefined,
      cargoBin: undefined,
      pythonVersion: undefined,
      nodeVersion: undefined,
      phpVersion: undefined,
      systemPackages: undefined,
      javaVersion: undefined,
      dotnetVersion: undefined,
      packageManager: undefined,
      spaFallback: choice.method === "static" ? build.spaFallback : undefined,
      target: choice.method === "dockerfile" ? build.target : undefined,
      // Railpack decides a static site's output itself, and its own
      // settings mean nothing to the other builders.
      outputDirectory: choice.method === "railpack" ? undefined : build.outputDirectory,
      railpackVersion: choice.method === "railpack" ? build.railpackVersion : undefined,
      railpackProvider: choice.method === "railpack" ? build.railpackProvider : undefined,
      railpackConfig: choice.method === "railpack" ? build.railpackConfig : undefined,
    })
  }

  return (
    <SettingForm
      name="Build"
      onSave={submit}
      dirty={draft.dirty}
      changes={draft.changes}
      saving={saving}
      canEdit={canEdit}
      onDiscard={() => {
        setError(undefined)
        setFieldError(undefined)
        draft.discard()
      }}
      applies="next-deployment"
      error={error}
    >
      <SettingSection
        id="build"
        title="Build"
        // The builder is the card picked below; the head keeps what only the
        // last build knows, with the toolchain itself the line's loudest
        // words. It rises when the run's record lands, and again when picking
        // the last build's builder back brings it back.
        state={
          lastToolchain && (
            <span key={lastToolchain} className="flex min-w-0 animate-rise items-baseline gap-1.5">
              <span className="shrink-0">last built with</span>
              <span className="truncate font-mono text-foreground" title={lastToolchain}>
                {lastToolchain}
              </span>
            </span>
          )
        }
        status={settingStatus({
          dirty: draft.changed([
            "method",
            "recipe",
            "packageManager",
            "goVersion",
            "goPackage",
            "cargoBin",
            "pythonVersion",
            "nodeVersion",
            "phpVersion",
            "systemPackages",
            "javaVersion",
            "dotnetVersion",
            "dockerfile",
            "target",
            "primaryService",
            "railpackVersion",
            "railpackProvider",
            "railpackConfig",
          ]),
          refused: refusedIn("build") || Boolean(error),
        })}
        actions={
          canEdit &&
          picks && (
            <Button
              type="button"
              variant="outline"
              size="xs"
              onClick={() => void detect()}
              pending={detecting}
            >
              Detect again
            </Button>
          )
        }
      >
        {proposal && (
          <div className="animate-rise">
            <DetectionProposalPanel
              projectId={projectId}
              title="Detection proposes"
              proposal={proposal}
              changes={proposed}
              canEdit={canEdit}
              onApply={applyProposed}
              onDismiss={() => setProposal(undefined)}
            />
          </div>
        )}
        {picks ? (
          <Field label="Builder" error={errorFor("build-method")}>
            <ChoiceGrid id="build-method" columns="compact" role="group" aria-label="Builder">
              {BUILDERS.map((choice) => (
                <ProductCard
                  key={choice.key}
                  product={choice.product}
                  fallback={choice.fallback}
                  label={choice.label}
                  detail={choice.detail}
                  selected={
                    choice.method === "recipe"
                      ? build.method === "recipe" && recipe === choice.recipe
                      : build.method === choice.method
                  }
                  disabled={!canEdit}
                  onClick={() => choose(choice)}
                />
              ))}
            </ChoiceGrid>
          </Field>
        ) : (
          <PrebuiltFact
            method={build.method}
            image={configuration.source?.image ?? deployment.sourceRepository}
            files={configuration.source?.composeFiles?.map((file) => file.path)}
          />
        )}

        {/* A recipe's own fields rise as its card is pressed: they are what
            the press revealed, not a page that happened to redraw. */}
        {build.method === "recipe" &&
          (recipe === "node" ||
            (installsAssetsWithNode(recipe) && (detected?.nodeInstalls?.length ?? 0) > 0)) && (
            <Field
              label="Package manager"
              // The install the pressed manager runs, under the cards as it
              // is picked.
              hint={answer(
                proposedFor("build.packageManager") ??
                  packageManagerReading(detected, build.packageManager),
              )}
              info="Pick one when the repository has more than one lockfile."
              error={errorFor("build-package-manager")}
              className="animate-rise"
            >
              <ChoiceGrid
                id="build-package-manager"
                columns="compact"
                role="group"
                aria-label="Package manager"
              >
                <ProductCard
                  fallback={LockClosed}
                  label="Lockfile"
                  detail={
                    automaticPackageManagerHint(detected) ||
                    (bunLastBuild ? "bun last build" : "decides")
                  }
                  selected={build.packageManager === undefined}
                  disabled={!canEdit}
                  onClick={() => choosePackageManager(undefined)}
                />
                {packageManagerOptions(detected).map((option) => (
                  <ProductCard
                    key={option.value}
                    product={option.value}
                    fallback={LockClosed}
                    label={option.label}
                    detail={option.hint || LOCKFILE_NAMES[option.value]}
                    selected={build.packageManager === option.value}
                    disabled={!canEdit || option.disabled}
                    onClick={() => choosePackageManager(option.value)}
                  />
                ))}
              </ChoiceGrid>
            </Field>
          )}

        {build.method === "recipe" &&
          (recipe === "node" ||
            (installsAssetsWithNode(recipe) && (detected?.nodeInstalls?.length ?? 0) > 0)) && (
            <Field
              label={<RuntimeLabel recipe="node">Node version</RuntimeLabel>}
              hint={detected?.nodeVersion && `Auto builds on Node ${detected.nodeVersion}`}
              info="Auto reads .nvmrc, .node-version, .tool-versions, volta and engines.node; a version here outranks the repository."
              error={errorFor("build-node-version")}
              className="animate-rise"
            >
              <Segments
                id="build-node-version"
                label="Node version"
                fill
                value={build.nodeVersion ?? "auto"}
                disabled={!canEdit}
                onChange={(next) =>
                  setBuild({ ...build, nodeVersion: next === "auto" ? undefined : next })
                }
                options={[
                  { value: "auto", label: "Auto" },
                  ...NODE_VERSIONS.map((version) => ({
                    value: version,
                    label: version,
                    mono: true,
                  })),
                  ...(build.nodeVersion && !NODE_VERSION.test(build.nodeVersion)
                    ? [{ value: build.nodeVersion, label: build.nodeVersion, mono: true }]
                    : []),
                ]}
              />
            </Field>
          )}

        {build.method === "recipe" && recipe === "python" && (
          <Field
            label={<RuntimeLabel recipe="python">Python version</RuntimeLabel>}
            info="Auto reads .python-version, runtime.txt, .tool-versions, Pipfile or pyproject.toml, and stays below a version a pinned package has no wheels for."
            error={errorFor("build-python-version")}
            className="animate-rise"
          >
            <Segments
              id="build-python-version"
              label="Python version"
              fill
              value={build.pythonVersion ?? "auto"}
              disabled={!canEdit}
              onChange={(next) =>
                setBuild({ ...build, pythonVersion: next === "auto" ? undefined : next })
              }
              options={[
                { value: "auto", label: "Auto" },
                ...PYTHON_VERSIONS.map((version) => ({
                  value: version,
                  label: version,
                  mono: true,
                })),
                // A version saved before the choices were closed, kept on
                // screen so the refusal under it names something visible.
                ...(build.pythonVersion && !PYTHON_VERSION.test(build.pythonVersion)
                  ? [{ value: build.pythonVersion, label: build.pythonVersion, mono: true }]
                  : []),
              ]}
            />
          </Field>
        )}

        {build.method === "recipe" && recipe === "php" && (
          <Field
            label={<RuntimeLabel recipe="php">PHP version</RuntimeLabel>}
            info="Auto reads composer.json, config.platform.php and what composer.lock's packages accept."
            error={errorFor("build-php-version")}
            className="animate-rise"
          >
            <Segments
              id="build-php-version"
              label="PHP version"
              fill
              value={build.phpVersion ?? "auto"}
              disabled={!canEdit}
              onChange={(next) =>
                setBuild({ ...build, phpVersion: next === "auto" ? undefined : next })
              }
              options={[
                { value: "auto", label: "Auto" },
                ...PHP_VERSIONS.map((version) => ({ value: version, label: version, mono: true })),
                ...(build.phpVersion && !PHP_VERSION.test(build.phpVersion)
                  ? [{ value: build.phpVersion, label: build.phpVersion, mono: true }]
                  : []),
              ]}
            />
          </Field>
        )}

        {build.method === "recipe" && recipe === "python" && (
          <SystemPackagesField
            value={build.systemPackages}
            automatic={(detected?.systemPackages ?? []).filter((pkg) => pkg.automatic)}
            canEdit={canEdit}
            error={errorFor("build-system-packages")}
            onChange={(systemPackages) => setBuild({ ...build, systemPackages })}
          />
        )}

        {build.method === "recipe" && recipe === "java" && (
          <Field
            label={<RuntimeLabel recipe="java">Java version</RuntimeLabel>}
            hint={javaVersionReading(detected)}
            info="Auto reads the build files, .java-version, .sdkmanrc, .tool-versions and mise.toml."
            error={errorFor("build-java-version")}
            className="animate-rise"
          >
            <Segments
              id="build-java-version"
              label="Java version"
              fill
              value={build.javaVersion ?? "auto"}
              disabled={!canEdit}
              onChange={(next) =>
                setBuild({ ...build, javaVersion: next === "auto" ? undefined : next })
              }
              options={[
                { value: "auto", label: "Auto" },
                ...JAVA_VERSIONS.map((version) => ({ value: version, label: version, mono: true })),
                ...(build.javaVersion && !JAVA_VERSION.test(build.javaVersion)
                  ? [{ value: build.javaVersion, label: build.javaVersion, mono: true }]
                  : []),
              ]}
            />
          </Field>
        )}

        {build.method === "recipe" && recipe === "dotnet" && (
          <Field
            label={<RuntimeLabel recipe="dotnet">.NET version</RuntimeLabel>}
            hint={dotnetVersionReading(detected)}
            info="Auto reads the project's target framework and the SDK global.json pins."
            error={errorFor("build-dotnet-version")}
            className="animate-rise"
          >
            <Segments
              id="build-dotnet-version"
              label=".NET version"
              fill
              value={build.dotnetVersion ?? "auto"}
              disabled={!canEdit}
              onChange={(next) =>
                setBuild({ ...build, dotnetVersion: next === "auto" ? undefined : next })
              }
              options={[
                { value: "auto", label: "Auto" },
                ...DOTNET_VERSIONS.map((version) => ({
                  value: version,
                  label: version,
                  mono: true,
                })),
                ...(build.dotnetVersion && !DOTNET_VERSION.test(build.dotnetVersion)
                  ? [{ value: build.dotnetVersion, label: build.dotnetVersion, mono: true }]
                  : []),
              ]}
            />
          </Field>
        )}

        {build.method === "recipe" && recipe === "go" && (
          <FieldRow className="animate-rise">
            <Field
              label="Go main package"
              htmlFor="build-go-package"
              hint={answer(
                proposedFor("build.goPackage") ??
                  (proposal?.candidate?.goMainPackages?.length && !proposal.elsewhere
                    ? `Main packages: ${goMainPackageList(proposal.candidate)}`
                    : undefined),
              )}
              info="The directory of the command to build, such as cmd/api; empty lets the recipe choose."
              error={errorFor("build-go-package")}
            >
              <InputGroup>
                <InputGroupAddon align="inline-start">
                  <InputGroupText className="font-mono">./</InputGroupText>
                </InputGroupAddon>
                <InputGroupInput
                  id="build-go-package"
                  value={build.goPackage ?? ""}
                  readOnly={!canEdit}
                  aria-invalid={Boolean(errorFor("build-go-package"))}
                  className="font-mono"
                  placeholder="recipe chooses"
                  autoComplete="off"
                  spellCheck={false}
                  onChange={(event) =>
                    setBuild({
                      ...build,
                      goPackage: event.target.value.replace(/^\.\//, "") || undefined,
                    })
                  }
                />
              </InputGroup>
            </Field>
            <Field
              label="Go version"
              htmlFor="build-go-version"
              error={errorFor("build-go-version")}
            >
              <InputGroup>
                <InputGroupAddon align="inline-start">
                  <ProductGlyph id="go" />
                </InputGroupAddon>
                <InputGroupInput
                  id="build-go-version"
                  value={build.goVersion ?? ""}
                  readOnly={!canEdit}
                  aria-invalid={Boolean(errorFor("build-go-version"))}
                  className="font-mono"
                  placeholder="go.mod decides"
                  onChange={(event) =>
                    setBuild({ ...build, goVersion: event.target.value || undefined })
                  }
                />
              </InputGroup>
            </Field>
          </FieldRow>
        )}

        {build.method === "recipe" && recipe === "rust" && (
          <Field
            label="Rust binary"
            htmlFor="build-cargo-bin"
            hint={answer(
              proposedFor("build.cargoBin") ??
                ((proposal?.candidate?.rust?.binaries?.length ?? 0) > 1 && !proposal?.elsewhere
                  ? `Binaries: ${proposal?.candidate?.rust?.binaries?.join(", ")}`
                  : undefined),
            )}
            info="The binary target to serve; empty lets the recipe choose (default-run, or the one that starts a server)."
            error={errorFor("build-cargo-bin")}
            className="animate-rise"
          >
            <Input
              id="build-cargo-bin"
              value={build.cargoBin ?? ""}
              readOnly={!canEdit}
              aria-invalid={Boolean(errorFor("build-cargo-bin"))}
              className="font-mono"
              placeholder={proposal?.candidate?.rust?.binary || "recipe chooses"}
              autoComplete="off"
              spellCheck={false}
              onChange={(event) =>
                setBuild({ ...build, cargoBin: event.target.value.trim() || undefined })
              }
            />
          </Field>
        )}

        {build.method === "dockerfile" && (
          <FieldRow className="animate-rise">
            <Field
              label="Dockerfile path"
              htmlFor="build-dockerfile"
              info="Relative to the root directory."
              error={errorFor("build-dockerfile")}
            >
              <InputGroup>
                <InputGroupAddon align="inline-start">
                  <InputGroupText className="max-w-32 font-mono">
                    <ProductGlyph id="docker" />
                    <span className="truncate">{root ? `${root}/` : "./"}</span>
                  </InputGroupText>
                </InputGroupAddon>
                <InputGroupInput
                  id="build-dockerfile"
                  value={build.dockerfile ?? ""}
                  readOnly={!canEdit}
                  aria-invalid={Boolean(errorFor("build-dockerfile"))}
                  className="font-mono"
                  placeholder="Dockerfile"
                  // A stage belongs to the file it was read from; another file
                  // keeping it would fail with "not a stage".
                  onChange={(event) =>
                    setBuild({ ...build, dockerfile: event.target.value, target: undefined })
                  }
                />
              </InputGroup>
            </Field>
            {/* "Leave empty to build the last stage" was the placeholder again. */}
            <Field
              label="Stage"
              htmlFor="build-target"
              hint={answer(proposedFor("build.target"))}
              error={errorFor("build-target")}
            >
              <Input
                id="build-target"
                value={build.target ?? ""}
                readOnly={!canEdit}
                aria-invalid={Boolean(errorFor("build-target"))}
                className="font-mono"
                placeholder="the last stage"
                onChange={(event) =>
                  setBuild({ ...build, target: event.target.value.trim() || undefined })
                }
              />
            </Field>
          </FieldRow>
        )}
        {build.method === "railpack" && (
          <div className="animate-rise space-y-5">
            <FormNote>
              Railpack {lastRailpack?.version ?? build.railpackVersion ?? RAILPACK_DEFAULT_VERSION}{" "}
              — the builder Railway and Coolify use — plans the build with its own detection and is
              pinned by digest; the builder and runtime images its plan names are Railpack&apos;s
              own.
            </FormNote>
            <FieldRow>
              <Field
                label="Provider"
                htmlFor="build-railpack-provider"
                hint={
                  detected?.railpackProvider
                    ? `Detection reads this directory as ${railpackProviderLabel(detected.railpackProvider)}.`
                    : lastRailpack?.providers?.[0]
                      ? `The last build was planned as ${railpackProviderLabel(lastRailpack.providers[0])}.`
                      : undefined
                }
                error={errorFor("build-railpack-provider")}
              >
                <Select
                  value={build.railpackProvider ?? "detect"}
                  disabled={!canEdit}
                  onValueChange={(value) =>
                    setBuild({
                      ...build,
                      railpackProvider:
                        value === "detect" ? undefined : (value as RailpackProvider),
                    })
                  }
                >
                  <SelectTrigger id="build-railpack-provider" className="w-full">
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
              <Field
                label="Configuration file"
                htmlFor="build-railpack-config"
                info="Railpack reads railpack.json in the root directory when the repository has one; name another file here."
                error={errorFor("build-railpack-config")}
              >
                <InputGroup>
                  <InputGroupAddon align="inline-start">
                    <InputGroupText className="max-w-32 font-mono">
                      <span className="truncate">{root ? `${root}/` : "./"}</span>
                    </InputGroupText>
                  </InputGroupAddon>
                  <InputGroupInput
                    id="build-railpack-config"
                    value={build.railpackConfig ?? ""}
                    readOnly={!canEdit}
                    aria-invalid={Boolean(errorFor("build-railpack-config"))}
                    className="font-mono"
                    placeholder="railpack.json"
                    onChange={(event) =>
                      setBuild({ ...build, railpackConfig: event.target.value.trim() || undefined })
                    }
                  />
                </InputGroup>
              </Field>
            </FieldRow>
          </div>
        )}
        {build.method === "compose" && (
          <Field
            label="Primary service"
            htmlFor="build-primary-service"
            info="The service readiness and the release's container follow. Empty takes the one detection chose: it builds or publishes a port, never a database."
            error={errorFor("build-primary-service")}
          >
            <Input
              id="build-primary-service"
              value={build.primaryService ?? ""}
              readOnly={!canEdit}
              aria-invalid={Boolean(errorFor("build-primary-service"))}
              className="font-mono"
              placeholder="detection chooses"
              onChange={(event) =>
                setBuild({ ...build, primaryService: event.target.value.trim() || undefined })
              }
            />
          </Field>
        )}
      </SettingSection>

      {builds && (
        // No state under the title: where it runs and what it runs were the
        // Root directory and Build command fields right under it, said again.
        <SettingSection
          id="commands"
          title="Commands"
          status={settingStatus({
            dirty: draft.changed([
              "rootDirectory",
              "buildCommand",
              "startCommand",
              "outputDirectory",
              "spaFallback",
            ]),
            refused: refusedIn("commands"),
          })}
        >
          <Field
            label="Root directory"
            htmlFor="build-root"
            info="Inside the source's own root directory, set on General."
            error={errorFor("build-root")}
          >
            <InputGroup>
              <InputGroupAddon align="inline-start">
                <InputGroupText className="max-w-32 font-mono">
                  <span className="truncate">{subdirectory ? `/${subdirectory}/` : "/"}</span>
                </InputGroupText>
              </InputGroupAddon>
              <InputGroupInput
                id="build-root"
                value={build.rootDirectory ?? ""}
                readOnly={!canEdit}
                aria-invalid={Boolean(errorFor("build-root"))}
                className="font-mono"
                placeholder="source root"
                onChange={(event) => setBuild({ ...build, rootDirectory: event.target.value })}
              />
            </InputGroup>
          </Field>

          {build.method === "railpack" && (
            // Railpack's plan has its own commands; these replace them.
            <FieldRow key={build.method} className="animate-rise">
              <CommandField
                id="build-command"
                label="Build command"
                value={build.buildCommand ?? ""}
                placeholder="Railpack's plan"
                error={errorFor("build-command")}
                readOnly={!canEdit}
                onChange={(buildCommand) => setBuild({ ...build, buildCommand })}
              />
              <CommandField
                id="build-start"
                label="Start command"
                value={build.startCommand ?? ""}
                placeholder={lastRailpack?.startCommand ?? "Railpack's plan"}
                error={errorFor("build-start")}
                readOnly={!canEdit}
                onChange={(startCommand) => setBuild({ ...build, startCommand })}
              />
            </FieldRow>
          )}
          {(build.method === "recipe" || build.method === "static") && (
            // Keyed on the builder, so moving between a recipe and a static
            // site, which swaps the commands, rises like any other reveal.
            <div key={build.method} className="animate-rise space-y-5">
              {build.method === "static" ? (
                <CommandField
                  id="build-command"
                  label="Build command"
                  value={build.buildCommand ?? ""}
                  hint={proposedFor("build.buildCommand")}
                  error={errorFor("build-command")}
                  readOnly={!canEdit}
                  onChange={(buildCommand) => setBuild({ ...build, buildCommand })}
                />
              ) : (
                // A static site has no start command: nginx serves its output.
                <FieldRow>
                  <CommandField
                    id="build-command"
                    label="Build command"
                    value={build.buildCommand ?? ""}
                    hint={proposedFor("build.buildCommand")}
                    error={errorFor("build-command")}
                    readOnly={!canEdit}
                    onChange={(buildCommand) => setBuild({ ...build, buildCommand })}
                  />
                  <CommandField
                    id="build-start"
                    label="Start command"
                    value={build.startCommand ?? ""}
                    hint={proposedFor("build.startCommand")}
                    error={errorFor("build-start")}
                    readOnly={!canEdit}
                    onChange={(startCommand) => setBuild({ ...build, startCommand })}
                  />
                </FieldRow>
              )}
              <Field
                label="Output directory"
                htmlFor="build-output"
                hint={answer(proposedFor("build.outputDirectory"))}
                error={errorFor("build-output")}
              >
                <InputGroup>
                  <InputGroupAddon align="inline-start">
                    <InputGroupText className="max-w-32 font-mono">
                      <span className="truncate">{root ? `${root}/` : "./"}</span>
                    </InputGroupText>
                  </InputGroupAddon>
                  <InputGroupInput
                    id="build-output"
                    value={build.outputDirectory ?? ""}
                    readOnly={!canEdit}
                    aria-invalid={Boolean(errorFor("build-output"))}
                    className="font-mono"
                    placeholder="dist"
                    onChange={(event) =>
                      setBuild({ ...build, outputDirectory: event.target.value })
                    }
                  />
                </InputGroup>
              </Field>
            </div>
          )}

          {(build.method === "static" ||
            (build.method === "recipe" && Boolean(build.outputDirectory))) && (
            // Rises as the output directory that makes it matter is typed.
            // The row is alone in this wrapper, so it loses the top padding
            // it keeps after a field, which the wrapper puts back.
            <div className="animate-rise pt-1.5">
              <OptionRow
                title="Single-page application"
                hint="A path with no file gets index.html, so client-side routes open"
                checked={build.spaFallback ?? false}
                onCheckedChange={(spaFallback) =>
                  setBuild({ ...build, spaFallback: spaFallback || undefined })
                }
                disabled={!canEdit}
              />
            </div>
          )}
        </SettingSection>
      )}

      {builds && (
        <SettingSection
          id="image"
          title="Image"
          // What the last image was built from, which only the run knows,
          // rising when it lands. Whether layers are reused is the switch
          // right under it, and was its second line.
          state={
            baseImages.length > 0 && (
              <span className="flex min-w-0 animate-rise items-center gap-1.5">
                last image from
                <ProductGlyphs ids={imageProducts(baseImages)} />
              </span>
            )
          }
          status={settingStatus({
            dirty: draft.changed(["targetPlatform", "noCache"]),
            refused: refusedIn("image"),
          })}
        >
          <Field
            label="Target platform"
            htmlFor="build-platform"
            info="Empty builds for this server."
            error={errorFor("build-platform")}
          >
            <Input
              id="build-platform"
              value={build.targetPlatform ?? ""}
              readOnly={!canEdit}
              aria-invalid={Boolean(errorFor("build-platform"))}
              className="font-mono"
              placeholder={
                evidence?.image?.os && evidence.image.architecture
                  ? `${evidence.image.os}/${evidence.image.architecture}`
                  : "linux/amd64"
              }
              onChange={(event) =>
                setBuild({ ...build, targetPlatform: event.target.value || undefined })
              }
            />
          </Field>
          <OptionRow
            title="Force a clean build"
            hint="Rebuilds every layer, ignoring the cache"
            checked={build.noCache ?? false}
            onCheckedChange={(noCache) => setBuild({ ...build, noCache: noCache || undefined })}
            disabled={!canEdit}
          />
          {preview && (
            <Disclosure
              quiet
              className="animate-rise"
              summary={
                evidence?.prepared?.method === "dockerfile"
                  ? "Dockerfile the last build used"
                  : evidence?.prepared?.method === "railpack"
                    ? "Plan Railpack wrote"
                    : "Dockerfile the recipe wrote"
              }
              facts={
                evidence?.prepared?.method === "railpack" ? undefined : dockerfileFacts(preview)
              }
            >
              <div className="space-y-1.5">
                <div className="flex justify-end">
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    onClick={() => void copyText(preview, "Dockerfile copied")}
                  >
                    <Copy />
                    Copy
                  </Button>
                </div>
                <DockerfileView source={preview} />
              </div>
            </Disclosure>
          )}
        </SettingSection>
      )}

      {build.method === "recipe" && buildVariables.length > 0 && (
        <SettingSection
          id="build-variables"
          title="Build variables"
          // The figure rises as a stage pressed below changes it.
          state={
            <span className="flex items-center gap-1.5">
              <span>
                <span key={reaching} className="numeric inline-block animate-rise">
                  {reaching}
                </span>{" "}
                reach the build
              </span>
              {/* What the three stages are for was a note closing the list. */}
              <Explain label="What each stage is for">
                Install only keeps a private registry token out of the build command. Both also
                mounts the value in the install, for a postinstall script that reads it.
              </Explain>
            </span>
          }
          status={settingStatus({ dirty: draft.changed(["secrets"]) })}
        >
          <ul className="divide-y divide-hairline" aria-label="Build variables">
            {buildVariables.map((variable) => {
              const stage = stageOf(variable.name)
              const product = variableProduct(variable.name)
              const ships =
                variable.sensitivity === "secret" &&
                stage !== "install" &&
                publicBuildVariable(variable.name)
              return (
                <li key={variable.name} className="min-w-0 py-2 first:pt-0 last:pb-0">
                  <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
                    <span className="flex min-w-0 flex-1 items-center gap-2">
                      {/* A slot of its own, so names line up whether or not a
                          variable is drawn as the service that holds it. */}
                      <span className="flex size-3.5 shrink-0 items-center justify-center">
                        {product ? (
                          <ProductGlyph id={product} />
                        ) : (
                          variable.sensitivity === "secret" && (
                            <LockClosed aria-hidden className="size-3.5 text-muted-foreground" />
                          )
                        )}
                      </span>
                      <span className="truncate font-mono text-body">{variable.name}</span>
                      {/* A secret drawn as its service still says it is one,
                          with the lock the Variables page draws a secret by. */}
                      {product && variable.sensitivity === "secret" && (
                        <LockClosed aria-hidden className="size-3 shrink-0 text-muted-foreground" />
                      )}
                      {variable.sensitivity === "secret" && <span className="sr-only">secret</span>}
                    </span>
                    <Segments
                      label={`Stage for ${variable.name}`}
                      value={stage}
                      disabled={!canEdit}
                      onChange={(step) =>
                        setBuild({
                          ...build,
                          secrets: [
                            ...(build.secrets ?? []).filter(
                              (binding) => binding.variable !== variable.name,
                            ),
                            // "build" is what an unmapped build value already gets.
                            ...(step === "build" ? [] : [{ variable: variable.name, step }]),
                          ],
                        })
                      }
                      options={[
                        { value: "build", label: "Build" },
                        { value: "install", label: "Install only" },
                        { value: "install_and_build", label: "Both" },
                      ]}
                    />
                  </div>
                  {ships && (
                    <FormNote tone="warning" className="mt-1.5 animate-rise">
                      {variable.name} is compiled into the JavaScript browsers download — secret or
                      not, it is public.
                    </FormNote>
                  )}
                </li>
              )
            })}
          </ul>
        </SettingSection>
      )}
    </SettingForm>
  )
}

/** A command the build runs, with the prompt it runs at. */
function CommandField({
  id,
  label,
  value,
  hint,
  error,
  readOnly,
  placeholder = "recipe default",
  onChange,
}: {
  id: string
  label: string
  value: string
  hint?: string
  error?: string
  readOnly: boolean
  /** What runs when the field is empty. */
  placeholder?: string
  onChange: (value: string) => void
}) {
  return (
    <Field label={label} htmlFor={id} hint={answer(hint)} error={error}>
      <InputGroup>
        <InputGroupAddon align="inline-start">
          <InputGroupText className="font-mono">$</InputGroupText>
        </InputGroupAddon>
        <InputGroupInput
          id={id}
          value={value}
          readOnly={readOnly}
          aria-invalid={Boolean(error)}
          className="font-mono"
          placeholder={placeholder}
          autoComplete="off"
          spellCheck={false}
          onChange={(event) => onChange(event.target.value)}
        />
      </InputGroup>
    </Field>
  )
}

/**
 * What a source that is not built here runs: a prebuilt image, a Compose
 * file, or nothing to build. A fact rather than a picker, because a builder
 * is not something an image or a stack can be given.
 */
function PrebuiltFact({
  method,
  image,
  files,
}: {
  method: BuildPlan["method"]
  image?: string
  files?: string[]
}) {
  const product =
    method === "image"
      ? image
        ? imageProduct(image)
        : "docker"
      : method === "compose"
        ? "docker-compose"
        : undefined
  const title =
    method === "image" ? "Prebuilt image" : method === "compose" ? "Compose" : "Nothing to build"
  const detail =
    method === "image"
      ? image
      : method === "compose"
        ? files?.join(" · ") || "compose.yml"
        : undefined
  return (
    <div className="flex min-w-0 items-center gap-3">
      <ProductLogo id={product} size="md" />
      <div className="min-w-0">
        <p className="text-body font-medium">{title}</p>
        {detail && (
          <p className="truncate font-mono text-xs text-muted-foreground" title={detail}>
            {detail}
          </p>
        )}
      </div>
    </div>
  )
}

/**
 * The tasks that run between the build and the release — a migration, a
 * cache warm — as their own form, because they are their own save.
 */
function ReleaseTasksForm({
  projectId,
  configuration,
  save,
}: {
  projectId: number
  configuration: DeploymentEnvironmentConfiguration
  save: Save
}) {
  const { can } = useAuth()
  const canEdit = can("system.admin")
  const { deployment } = useProject().detail
  const draft = useTasksDraft(projectId, configuration)
  const tasks = draft.value
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string>()
  const [rowError, setRowError] = useState<{ index: number; message: string }>()

  const submit = async () => {
    const build = { ...configuration.build, releaseTasks: tasks }
    const errors = validateConfiguration(
      { ...configuration, build, variables: planVariables(configuration) },
      deployment.profile,
    )
    if (errors.releaseTasks) {
      setError(errors.releaseTasks)
      return false
    }
    setError(undefined)
    setRowError(undefined)
    setSaving(true)
    try {
      await save({ build: (latest) => ({ ...latest.build, releaseTasks: tasks }) })
      return true
    } catch (caught) {
      const index =
        caught instanceof ApiError ? refusedIndex(caught.field, "build.releaseTasks") : undefined
      if (caught instanceof ApiError && index !== undefined) {
        setRowError({ index, message: caught.message })
      } else if (caught instanceof ApiError && (caught.status === 422 || caught.status === 400)) {
        setError(caught.message)
      } else {
        notify.error("Could not save release tasks", caught)
      }
      return false
    } finally {
      setSaving(false)
    }
  }

  return (
    <SettingForm
      name="Release tasks"
      onSave={submit}
      dirty={draft.dirty}
      changes={draft.changes}
      saving={saving}
      canEdit={canEdit}
      onDiscard={() => {
        setError(undefined)
        setRowError(undefined)
        draft.discard()
      }}
      applies="next-deployment"
      error={error}
    >
      {/* No state under the title: the editor's rows are the tasks and their
          budgets, and its release path says where and in what order they run. */}
      <SettingSection
        id="release-tasks"
        title="Release tasks"
        status={settingStatus({
          dirty: draft.dirty,
          refused: Boolean(error) || rowError !== undefined,
        })}
      >
        <ReleaseTasks
          tasks={tasks}
          variables={configuration.variables}
          buildMethod={configuration.build.method}
          disabled={!canEdit}
          onChange={(next) => draft.set(next)}
          rowError={(index) => (rowError?.index === index ? rowError.message : undefined)}
        />
      </SettingSection>
    </SettingForm>
  )
}

/**
 * Debian packages the Python recipe installs before the dependencies, typed as
 * a space-separated list. The text is kept as typed while it is edited, so a
 * space before the next name is not swallowed by the round trip through the
 * list the plan stores.
 */
function SystemPackagesField({
  value,
  automatic,
  canEdit,
  error,
  onChange,
}: {
  value?: string[]
  automatic: DeploymentDetectedSystemPackage[]
  canEdit: boolean
  error?: string
  onChange: (next: string[] | undefined) => void
}) {
  const joined = (value ?? []).join(" ")
  const [text, setText] = useState(joined)
  const [synced, setSynced] = useState(joined)
  if (joined !== synced) {
    // The draft changed underneath (discarded, or a detection applied).
    setSynced(joined)
    if (
      text
        .split(/[\s,]+/)
        .filter(Boolean)
        .join(" ") !== joined
    )
      setText(joined)
  }
  const installed = automatic.map((pkg) => pkg.name)
  return (
    <Field
      label="System packages"
      htmlFor="build-system-packages"
      // What is already there is what the reader needs while typing, so as
      // not to add it twice; the placeholder shows the separator.
      hint={
        installed.length > 0 && (
          <>
            Installed for the dependencies already:{" "}
            <span className="font-mono">{installed.join(" ")}</span>
          </>
        )
      }
      info="Debian packages installed before the dependencies, separated by spaces, such as libpq-dev."
      error={error}
      className="animate-rise"
    >
      <Input
        id="build-system-packages"
        value={text}
        readOnly={!canEdit}
        aria-invalid={Boolean(error)}
        className="font-mono"
        placeholder="libpq-dev libjpeg-dev"
        autoComplete="off"
        spellCheck={false}
        onChange={(event) => {
          setText(event.target.value)
          const names = event.target.value.split(/[\s,]+/).filter(Boolean)
          const next = names.length ? names : undefined
          setSynced((next ?? []).join(" "))
          onChange(next)
        }}
      />
    </Field>
  )
}
