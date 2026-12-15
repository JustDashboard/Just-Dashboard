import { expect, test } from "bun:test"
import {
  checkRefs,
  imageLabels,
  largestSteps,
  maskSteps,
  openingStep,
  readImageSettings,
  readSteps,
  runningCount,
  shownSteps,
  sourceReading,
} from "./image-page-model"

const MB = 1024 * 1024

// Docker lists the last step first.
const LAYERS = [
  { id: "sha256:top", createdBy: 'CMD ["nginx"]', size: 0, created: "", tags: ["web:1"] },
  { id: "<missing>", createdBy: "COPY site / # buildkit", size: 2 * MB, created: "", tags: [] },
  {
    id: "<missing>",
    createdBy: "RUN |1 MODE=prod /bin/sh -c apk add curl",
    size: 6 * MB,
    created: "",
    tags: [],
  },
  { id: "<missing>", createdBy: "ENV A=1", size: 0, created: "", tags: [] },
  {
    id: "<missing>",
    createdBy: "/bin/sh -c #(nop) ADD file:abc in / ",
    size: 8 * MB,
    created: "",
    tags: ["<none>:<none>"],
  },
]

test("the steps read in build order, each layer with its share of what the layers hold", () => {
  const read = readSteps(LAYERS)
  expect(read.steps.map((step) => step.verb)).toEqual(["ADD", "ENV", "RUN", "COPY", "CMD"])
  expect(read.sized).toBe(3)
  expect(read.total).toBe(16 * MB)
  expect(read.steps[0].share).toBe(0.5)
  // A step that adds nothing has no share at all, not a share of nought.
  expect("share" in read.steps[1]).toBe(false)
  // The last step names the image it finishes; a `<none>` name is no name.
  expect(read.steps[4].tags).toEqual(["web:1"])
  expect(read.steps[0].tags).toBeUndefined()
  expect(read.steps[2].args).toEqual(["MODE=prod"])
})

test("an image with no layer that holds bytes has no shares to divide", () => {
  const read = readSteps([{ id: "a", createdBy: "ENV A=1", size: 0, created: "", tags: [] }])
  expect(read.sized).toBe(0)
  expect(read.total).toBe(0)
  expect(read.steps[0].share).toBeUndefined()
})

test("the views list the layers or every step, and the filter reads what the row draws", () => {
  const { steps } = readSteps(LAYERS)
  expect(shownSteps(steps, "layers", "").map((s) => s.step)).toEqual([1, 3, 4])
  expect(shownSteps(steps, "steps", "")).toHaveLength(5)
  expect(shownSteps(steps, "steps", "  CURL ").map((s) => s.step)).toEqual([3])
  // A build argument is found by its name.
  expect(shownSteps(steps, "steps", "mode=prod").map((s) => s.step)).toEqual([3])
  // A step that only set metadata is not a layer.
  expect(shownSteps(steps, "layers", "A=1")).toEqual([])
})

test("an instruction's credentials are masked until revealed, and only what can be revealed is counted", () => {
  const { steps } = readSteps([
    { id: "a", createdBy: "ENV DB_PASSWORD=s3cret-env NODE_ENV=production", size: 0, created: "" },
    {
      id: "b",
      createdBy:
        "RUN |2 API_TOKEN=s3cret-arg NOTE=two words /bin/sh -c ./setup --password s3cret-flag",
      size: MB,
      created: "",
    },
    // What the server already withheld below an administrator: nothing to reveal.
    { id: "c", createdBy: "ENV ADMIN_TOKEN=••• hidden", size: 0, created: "" },
    { id: "d", createdBy: "RUN |1 TOKEN= /bin/sh -c true", size: 0, created: "" },
    { id: "e", createdBy: "COPY . /app", size: MB, created: "" },
  ])
  const read = maskSteps(steps, "MASK")
  const text = JSON.stringify(read.steps)
  for (const secret of ["s3cret-env", "s3cret-arg", "s3cret-flag"])
    expect(text).not.toContain(secret)
  expect(read.masked).toBe(3)
  expect(read.steps.map((step) => step.rest)).toContain("DB_PASSWORD=MASK NODE_ENV=production")
  const run = read.steps.find((step) => step.verb === "RUN" && step.args?.length === 2)
  expect(run.args).toEqual(["API_TOKEN=MASK", "NOTE=two words"])
  expect(run.rest).toBe("./setup --password MASK")
  // A step with nothing to mask is the same object; the steps given are not written to.
  const copy = (list) => list.find((step) => step.verb === "COPY")
  expect(copy(read.steps)).toBe(copy(steps))
  expect(JSON.stringify(steps)).toContain("s3cret-arg")
  // ENV, ARG and LABEL record their values unquoted: a credential is masked whole.
  const spaced = maskSteps(
    readSteps([
      {
        id: "f",
        createdBy: "ENV SECRET_PHRASE=correct horse battery OTHER=kept words",
        size: 0,
        created: "",
      },
      {
        id: "g",
        createdBy: "LABEL app.webhook.secret=s3cret label value plain=yes",
        size: 0,
        created: "",
      },
      { id: "h", createdBy: "ARG NPM_TOKEN", size: 0, created: "" },
    ]).steps,
    "MASK",
  )
  expect(spaced.steps.map((step) => step.rest)).toEqual([
    "NPM_TOKEN",
    "app.webhook.secret=MASK plain=yes",
    "SECRET_PHRASE=MASK OTHER=kept words",
  ])
  expect(spaced.masked).toBe(2)
  // Nothing to mask: the same list.
  const clean = readSteps([{ id: "a", createdBy: "COPY . /app", size: 1, created: "" }]).steps
  expect(maskSteps(clean, "MASK")).toEqual({ steps: clean, masked: 0 })
})

test("Layers opens on the largest step, and the Overview names the largest few", () => {
  const { steps } = readSteps(LAYERS)
  expect(openingStep(steps)).toBe(1)
  expect(openingStep(steps.filter((s) => s.size === 0))).toBe(5)
  expect(openingStep([])).toBeUndefined()
  expect(largestSteps(steps, 2).map((s) => s.step)).toEqual([1, 3])
  // Ties keep build order.
  const tied = steps.map((s) => ({ ...s, size: s.size > 0 ? MB : 0 }))
  expect(largestSteps(tied).map((s) => s.step)).toEqual([1, 3, 4])
})

test("the source says where the image comes from and what its registry last answered", () => {
  const registry = { localBuild: false, dangling: false, checkable: true }
  expect(
    sourceReading(registry, "outdated", { ref: "a", state: "outdated", checkedAt: "2026-12-01" }),
  ).toEqual({
    origin: "registry",
    answer: { words: "Update available", tone: "warning", reason: undefined },
    checkedAt: "2026-12-01",
    checkable: true,
  })
  // An unreadable answer carries the registry's reason; nothing running it was never asked.
  expect(
    sourceReading(registry, "unknown", { ref: "a", state: "unknown", reason: "429" }).answer,
  ).toEqual({ words: "Not checked", reason: "429" })
  const unused = sourceReading(registry, "unused", { ref: "a", state: "unknown", checkedAt: "x" })
  expect(unused.answer?.words).toBe("Not asked: nothing runs it")
  expect(unused.checkedAt).toBeUndefined()
  expect(sourceReading({ ...registry, localBuild: true }, "local", undefined)).toEqual({
    origin: "here",
    checkable: false,
  })
  expect(sourceReading({ ...registry, dangling: true }, "untagged", undefined)).toEqual({
    origin: "nameless",
    checkable: false,
  })
})

test("Check asks about every name the image has, and no placeholder", () => {
  expect(checkRefs({ repoTags: ["a:1", "<none>:<none>", "", "b:2"] })).toEqual(["a:1", "b:2"])
})

test("the publisher's labels are facts, the version is the Overview's, the rest wait", () => {
  const { oci, rest } = imageLabels({
    "org.opencontainers.image.version": "1.2.3",
    "org.opencontainers.image.source": "https://example.test/app",
    "org.opencontainers.image.ref.name": "ubuntu",
    "org.opencontainers.image.title": "",
    maintainer: "someone",
  })
  expect(oci).toEqual([
    { key: "org.opencontainers.image.ref.name", label: "Ref name", value: "ubuntu", link: false },
    {
      key: "org.opencontainers.image.source",
      label: "Source",
      value: "https://example.test/app",
      link: true,
    },
  ])
  expect(rest).toEqual([["maintainer", "someone"]])
  expect(imageLabels(null)).toEqual({ oci: [], rest: [] })
})

test("only running containers count as running", () => {
  expect(
    runningCount([
      { id: "1", name: "a", state: "running" },
      { id: "2", name: "b", state: "exited" },
      { id: "3", name: "c", state: "restarting" },
    ]),
  ).toBe(1)
})

test("the settings are read from the inspect document, saying only what is not Docker's own", () => {
  const read = readImageSettings({
    Os: "linux",
    Architecture: "arm64",
    Variant: "v8",
    Config: {
      Entrypoint: ["/entry.sh"],
      Cmd: ["serve", "--name", "two words"],
      ExposedPorts: { "8080/tcp": {}, "443/tcp": {}, "53/udp": {}, "53/tcp": {} },
      Volumes: { "/data": {}, "/cache": {} },
      WorkingDir: "/",
      StopSignal: "SIGTERM",
      Shell: ["/bin/bash", "-c"],
      OnBuild: ["COPY . /app"],
      Labels: { a: "1", b: 2 },
      Healthcheck: { Test: ["CMD-SHELL", "curl -f localhost || exit 1"], Retries: 1 },
    },
  })
  expect(read.command).toBe("/entry.sh serve --name 'two words'")
  expect(read.user).toBe("root")
  expect(read.workingDir).toBeUndefined()
  expect(read.stopSignal).toBeUndefined()
  expect(read.shell).toBe("/bin/bash -c")
  expect(read.platform).toBe("linux/arm64/v8")
  expect(read.ports).toEqual(["53/tcp", "53/udp", "443/tcp", "8080/tcp"])
  expect(read.volumes).toEqual(["/cache", "/data"])
  expect(read.onBuild).toEqual(["COPY . /app"])
  expect(read.labels).toEqual({ a: "1" })
  expect(read.health?.disabled).toBe(false)
  expect(read.health?.command).toBe("curl -f localhost || exit 1")

  const bare = readImageSettings({ Config: { User: "1000", StopSignal: "SIGQUIT" } })
  expect(bare.command).toBeUndefined()
  expect(bare.user).toBe("1000")
  expect(bare.stopSignal).toBe("SIGQUIT")
  expect(bare.platform).toBeUndefined()
  expect(readImageSettings({}).ports).toEqual([])
})
