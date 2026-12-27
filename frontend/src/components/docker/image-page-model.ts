import type { ImageDetail, ImageUpdateStatus } from "@/lib/types"
import { assignments, imageSteps, type Freshness, type ImageStep } from "@/components/docker/images"
import { healthOf, shellLine, type HealthReading } from "@/components/docker/container-settings"
import {
  REDACTED_ENV_VALUE,
  isSecretEnv,
  maskCredentials,
  maskLabelValue,
} from "@/components/docker/container-env"

/**
 * The decisions an image's page makes about what it read, apart from how it
 * draws them, so `image-page-model.test.js` can hold each one still.
 */

/** The `--tag-*` hue an instruction's verb takes: what kind of step it was. */
const VERB_HUE: Record<string, string> = {
  RUN: "var(--tag-blue)",
  COPY: "var(--tag-green)",
  ADD: "var(--tag-green)",
  ENV: "var(--tag-violet)",
  ARG: "var(--tag-violet)",
  LABEL: "var(--tag-violet)",
  CMD: "var(--tag-cyan)",
  ENTRYPOINT: "var(--tag-cyan)",
}

export function verbHue(verb: string): string {
  return VERB_HUE[verb] ?? "var(--tag-slate)"
}

/** Which steps the Layers view lists: those that hold bytes, or every one. */
export type StepsView = "layers" | "steps"

/** The steps in build order, each with its share of what the layers hold. */
export type ReadStep = ImageStep & {
  /** 0–1 of the bytes every layer holds; undefined for a step that adds none. */
  share?: number
  /**
   * The names of the image this step finishes, where Docker keeps one: a base
   * image built or pulled here ends at its last step, and that is where the
   * build on top of it begins.
   */
  tags?: string[]
}

/**
 * The image's build as the Layers view reads it: every step in build order,
 * and each step that wrote bytes with its share of them. The shares are of
 * what the layers hold together rather than of the image's size, which can
 * differ by what Docker counts beside them, so they always add up to the
 * whole.
 */
export function readSteps(layers: ImageDetail["layers"]): {
  steps: ReadStep[]
  sized: number
  total: number
} {
  const steps = imageSteps(layers)
  // Docker lists the last step first; `imageSteps` turned it round.
  const built = [...layers].reverse()
  const total = steps.reduce((sum, step) => sum + Math.max(step.size, 0), 0)
  return {
    steps: steps.map((step, index): ReadStep => {
      const tags = (built[index]?.tags ?? []).filter((tag) => tag && tag !== "<none>:<none>")
      return {
        ...step,
        ...(step.size > 0 && total > 0 ? { share: step.size / total } : {}),
        ...(tags.length > 0 ? { tags } : {}),
      }
    }),
    sized: steps.filter((step) => step.size > 0).length,
    total,
  }
}

/**
 * The steps a view lists, narrowed by the filter. The filter reads the words
 * the row draws (the verb, the instruction, the build arguments), so a masked
 * value is never found by searching for what it hid.
 */
export function shownSteps(steps: ReadStep[], view: StepsView, query: string): ReadStep[] {
  const needle = query.trim().toLowerCase()
  return steps.filter((step) => {
    if (view === "layers" && step.size <= 0) return false
    if (!needle) return true
    return [step.verb, step.rest, ...(step.args ?? []), step.comment ?? ""]
      .join(" ")
      .toLowerCase()
      .includes(needle)
  })
}

/**
 * The steps with the credentials their instructions carry masked, and how
 * many: an `ENV DB_PASSWORD=…`, a LABEL's, a `--password` on a RUN, a URL's
 * password, a build argument under a credential's name. The server withholds
 * them below an administrator; an administrator gets them, and Layers puts
 * them behind the same deliberate reveal Configuration does, or the image's
 * environment hidden one view over would be printed here unprompted. ENV,
 * ARG and LABEL record their values unquoted, so each assignment is masked
 * whole rather than to its first space. A value the server already withheld
 * is not counted: there is nothing to reveal.
 */
export function maskSteps(steps: ReadStep[], mask: string): { steps: ReadStep[]; masked: number } {
  let masked = 0
  const out = steps.map((step) => {
    let count = 0
    const assigning = step.verb === "ENV" || step.verb === "ARG" || step.verb === "LABEL"
    let rest = step.rest
    if (assigning) {
      rest = assignments(step.rest, step.verb === "LABEL")
        .map((part) => {
          const read = maskAssignment(part, mask, step.verb === "LABEL")
          count += read.masked
          return read.text
        })
        .join(" ")
    } else {
      const read = maskCredentials(step.rest, mask)
      count += read.masked
      rest = read.text
    }
    const args = step.args?.map((arg) => {
      const read = maskAssignment(arg, mask, false)
      count += read.masked
      return read.text
    })
    if (count === 0) return step
    masked += count
    return { ...step, rest, ...(args ? { args } : {}) }
  })
  return { steps: masked > 0 ? out : steps, masked }
}

/** One `NAME=value`, its value masked whole when it is a credential: a variable's by its name or what it carries, a label's as labels are read. */
function maskAssignment(
  part: string,
  mask: string,
  label: boolean,
): { text: string; masked: number } {
  const eq = part.indexOf("=")
  const name = eq > 0 ? part.slice(0, eq) : ""
  const value = eq > 0 ? part.slice(eq + 1) : part
  if (!name || !value || value === mask || value === REDACTED_ENV_VALUE)
    return name ? { text: part, masked: 0 } : maskCredentials(part, mask)
  if (label) {
    const read = maskLabelValue(name, value, mask)
    return { text: `${name}=${read.text}`, masked: read.masked }
  }
  return isSecretEnv(name, value)
    ? { text: `${name}=${mask}`, masked: 1 }
    : { text: part, masked: 0 }
}

/** The step a view opens on: the largest layer, which is what "why is it this big" asks for. */
export function openingStep(steps: ReadStep[]): number | undefined {
  let best: ReadStep | undefined
  for (const step of steps) if (step.size > (best?.size ?? 0)) best = step
  return (best ?? steps.at(-1))?.step
}

/** The few layers that hold most of the image, largest first, for the Overview. */
export function largestSteps(steps: ReadStep[], count = 3): ReadStep[] {
  return steps
    .filter((step) => step.size > 0)
    .sort((a, b) => b.size - a.size || a.step - b.step)
    .slice(0, count)
}

/**
 * What the registry, or the lack of one, says about the image, as the
 * Overview's Source section says it: where it comes from and when that was
 * last asked. A pull in flight is said in place of an old answer.
 */
export type SourceReading = {
  /** Where the image comes from, in its operator's words. */
  origin: "registry" | "here" | "nameless"
  /** The answer to say beside "Checked", or why there is none. */
  answer?: { words: string; tone?: "success"; reason?: string }
  /** When the registry was last asked, for an answer that came from one. */
  checkedAt?: string
  /** Whether Check can ask the registry: a named image with a registry copy. */
  checkable: boolean
}

const ANSWER: Record<Freshness, SourceReading["answer"]> = {
  // The header already calls out the update. Source keeps the check time.
  outdated: undefined,
  current: { words: "Current", tone: "success" },
  pinned: { words: "Pinned by digest" },
  local: { words: "Built here" },
  unknown: { words: "Not checked" },
  unused: { words: "Not asked: nothing runs it" },
  untagged: undefined,
}

export function sourceReading(
  detail: Pick<ImageDetail, "localBuild" | "dangling" | "checkable">,
  state: Freshness,
  update: ImageUpdateStatus | undefined,
): SourceReading {
  if (detail.dangling) return { origin: "nameless", checkable: false }
  if (detail.localBuild) return { origin: "here", checkable: false }
  const answer = ANSWER[state]
  return {
    origin: "registry",
    answer: answer && { ...answer, reason: state === "unknown" ? update?.reason : undefined },
    checkedAt: state === "unused" ? undefined : update?.checkedAt,
    checkable: detail.checkable,
  }
}

/** The references the registry is asked about for this image: each of its names. */
export function checkRefs(detail: Pick<ImageDetail, "repoTags">): string[] {
  return detail.repoTags.filter((tag) => tag && tag !== "<none>:<none>")
}

const OCI = "org.opencontainers.image."

/** A publisher's OCI label as a reader asks for it, with whether its value is an address. */
export type OciFact = { key: string; label: string; value: string; link: boolean }

/**
 * The labels split the way the Settings view reads them: the publisher's OCI
 * labels as facts (the version is said on the Overview, so it is left out),
 * and every other label behind its count.
 */
export function imageLabels(labels: Record<string, string> | null | undefined): {
  oci: OciFact[]
  rest: [string, string][]
} {
  const entries = Object.entries(labels ?? {}).sort(([a], [b]) => a.localeCompare(b))
  const oci: OciFact[] = []
  const rest: [string, string][] = []
  for (const [key, value] of entries) {
    if (!key.startsWith(OCI)) {
      rest.push([key, value])
      continue
    }
    const name = key.slice(OCI.length)
    if (name === "version" || !value) continue
    oci.push({
      key,
      label: name[0].toUpperCase() + name.slice(1).replace(/\./g, " "),
      value,
      link: /^https?:\/\/[^\s]+$/.test(value),
    })
  }
  return { oci, rest }
}

/** How many of the image's containers run, for a section's count. */
export function runningCount(usedBy: ImageDetail["usedBy"]): number {
  return usedBy.filter((user) => user.state === "running").length
}

type Doc = Record<string, unknown>

const obj = (value: unknown): Doc =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Doc) : {}
const str = (value: unknown): string => (typeof value === "string" ? value : "")
const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : []

const DEFAULT_STOP = new Set(["", "SIGTERM", "15", "TERM"])

/** What a container made from the image runs with, read from its inspect document. */
export type ImageSettings = {
  /** The entrypoint and the command as one command line, or nothing when it sets neither. */
  command?: string
  /** Who the process runs as; root where the image says nobody. */
  user: string
  /** Where it starts, when it is not `/`. */
  workingDir?: string
  /** The signal a stop sends, when it is not Docker's own. */
  stopSignal?: string
  /** The shell a shell-form instruction runs in, when the image chose one. */
  shell?: string
  /** `os/architecture` with its variant, as `docker` writes a platform. */
  platform?: string
  ports: string[]
  /** Paths Docker gives an unnamed volume when nothing is mounted there. */
  volumes: string[]
  /** Instructions a build on top of it runs first. */
  onBuild: string[]
  health?: HealthReading
  labels: Record<string, string>
}

/**
 * The image's inspect document (masked as the reader chose) as the settings a
 * container made from it starts with. The document is the one source: the
 * Settings view is it read, Inspect is it whole, so the two can never
 * disagree about the same field.
 */
export function readImageSettings(doc: Doc): ImageSettings {
  const config = obj(doc.Config)
  const argv = [...strings(config.Entrypoint), ...strings(config.Cmd)]
  const os = str(doc.Os)
  const arch = str(doc.Architecture)
  const variant = str(doc.Variant)
  const workingDir = str(config.WorkingDir)
  const stop = str(config.StopSignal)
  const shell = strings(config.Shell)
  const labels: Record<string, string> = {}
  for (const [key, value] of Object.entries(obj(config.Labels)))
    if (typeof value === "string") labels[key] = value
  return {
    command: argv.length > 0 ? shellLine(argv) : undefined,
    user: str(config.User) || "root",
    workingDir: workingDir && workingDir !== "/" ? workingDir : undefined,
    stopSignal: DEFAULT_STOP.has(stop) ? undefined : stop,
    shell: shell.length > 0 ? shell.join(" ") : undefined,
    platform: os || arch ? [os || "?", arch || "?", variant].filter(Boolean).join("/") : undefined,
    ports: Object.keys(obj(config.ExposedPorts)).sort(portOrder),
    volumes: Object.keys(obj(config.Volumes)).sort(),
    onBuild: strings(config.OnBuild),
    health: healthOf(config.Healthcheck),
    labels,
  }
}

/** `80/tcp` before `443/tcp` before `8080/tcp`: by number, then protocol. */
function portOrder(a: string, b: string) {
  const [pa, protoA = ""] = a.split("/")
  const [pb, protoB = ""] = b.split("/")
  return Number(pa) - Number(pb) || protoA.localeCompare(protoB)
}
