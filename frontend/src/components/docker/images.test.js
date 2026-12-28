import { expect, test } from "bun:test"
import {
  assignments,
  suggestTag,
  tagError,
  cleanupAside,
  cleanupFreesTheirImages,
  cleanupFreesTheirUntagged,
  cleanupHeld,
  reclaimFailures,
  cleanupReach,
  DEFAULT_IMAGE_SORT,
  foldPull,
  freshness,
  imageBulkPlan,
  imageFreshness,
  registryAnswer,
  imageHref,
  imageKey,
  imageNames,
  imageRequest,
  imageSortOf,
  imageSortWord,
  imageSteps,
  imageTab,
  layerInstruction,
  parseSize,
  pullable,
  pullShare,
  reclaimCategories,
  reclaimTotal,
  registryName,
  splitReference,
  visibleImages,
} from "./images"

test("a reference splits the way a registry reads it", () => {
  expect(splitReference("nginx:1.27-alpine")).toEqual({
    registry: undefined,
    repository: "nginx",
    tag: "1.27-alpine",
    digest: undefined,
  })
  // A first segment without a dot, a port or localhost is a Docker Hub namespace.
  expect(splitReference("grafana/grafana:11.2.0").registry).toBeUndefined()
  expect(splitReference("grafana/grafana:11.2.0").repository).toBe("grafana/grafana")
  expect(splitReference("ghcr.io/acme/api:main")).toMatchObject({
    registry: "ghcr.io",
    repository: "acme/api",
    tag: "main",
  })
  // The port's colon is the registry's, not a tag.
  expect(splitReference("localhost:5000/tools")).toMatchObject({
    registry: "localhost:5000",
    repository: "tools",
    tag: undefined,
  })
  expect(splitReference("caddy@sha256:abc")).toMatchObject({
    repository: "caddy",
    digest: "sha256:abc",
  })
  expect(registryName("quay.io/prometheus/node-exporter:v1.8.2")).toBe("quay.io")
  expect(registryName("redis:7")).toBe("Docker Hub")
})

const image = (over) => ({
  id: "sha256:aa",
  repoTags: ["nginx:alpine"],
  repoDigests: ["nginx@sha256:bb"],
  size: 10,
  created: "2026-10-01T00:00:00Z",
  containers: 1,
  labels: {},
  dangling: false,
  ...over,
})

test("every image gets one answer, and one nothing runs is not called unchecked", () => {
  const checked = { ref: "nginx:alpine", checkedAt: "" }
  expect(freshness(image(), { ...checked, state: "outdated" })).toBe("outdated")
  expect(freshness(image(), { ...checked, state: "pinned" })).toBe("pinned")
  expect(freshness(image(), { ...checked, state: "unknown" })).toBe("unknown")
  expect(freshness(image(), undefined)).toBe("unknown")
  expect(freshness(image({ containers: 0 }), undefined)).toBe("unused")
  // Running and never pushed: there is no registry to ask.
  expect(freshness(image({ repoDigests: [] }), undefined)).toBe("local")
  expect(freshness(image({ repoTags: [], dangling: true }), undefined)).toBe("untagged")
})

test("secondary tags and digest references participate in image freshness", () => {
  const tagged = image({ repoTags: ["nginx:alpine", "nginx:stable"] })
  const stale = { state: "outdated", checkedAt: "2026-12-21T08:30:00Z" }
  expect(
    registryAnswer(tagged, {
      "nginx:alpine": { state: "current", checkedAt: "2026-12-21T08:00:00Z" },
      "nginx:stable": stale,
    }),
  ).toBe(stale)
  expect(imageFreshness(tagged, { "nginx:stable": { state: "outdated" } })).toBe("outdated")
  expect(
    imageFreshness(tagged, {
      "nginx:alpine": { state: "current" },
      "nginx:stable": { state: "unknown" },
    }),
  ).toBe("unknown")
  expect(imageFreshness(tagged, { "nginx@sha256:bb": { state: "pinned" } })).toBe("pinned")
  expect(imageFreshness(image({ containers: 0 }), {})).toBe("unused")
})

test("the table narrows by use, by answer and by text, largest first", () => {
  const images = [
    image({ id: "a", repoTags: ["nginx:alpine"], size: 5 }),
    image({ id: "b", repoTags: ["postgres:15"], size: 50, containers: 0 }),
    image({ id: "c", repoTags: [], dangling: true, size: 20, containers: 0 }),
    image({
      id: "d",
      repoTags: ["redis:7"],
      size: 9,
      labels: { "org.opencontainers.image.version": "7.4.1" },
    }),
  ]
  const states = new Map([
    ["a", "outdated"],
    ["b", "unused"],
    ["c", "untagged"],
    ["d", "current"],
  ])
  const ids = (options) =>
    visibleImages(images, {
      query: "",
      use: "all",
      state: "",
      sort: DEFAULT_IMAGE_SORT,
      states,
      ...options,
    }).map((i) => i.id)
  expect(ids({})).toEqual(["b", "c", "d", "a"])
  expect(ids({ use: "running" })).toEqual(["d", "a"])
  expect(ids({ use: "unused" })).toEqual(["b"])
  expect(ids({ use: "untagged" })).toEqual(["c"])
  expect(ids({ state: "outdated" })).toEqual(["a"])
  expect(ids({ query: "7.4" })).toEqual(["d"])
  // By name, an untagged layer has no name to place and goes last, either way.
  expect(ids({ sort: { key: "name", dir: "asc" } })).toEqual(["a", "b", "d", "c"])
  expect(ids({ sort: { key: "name", dir: "desc" } })).toEqual(["d", "b", "a", "c"])
  expect(ids({ sort: { key: "size", dir: "asc" } })).toEqual(["a", "d", "c", "b"])
  // What wants doing first: the update, then the answers, then what nobody uses.
  expect(ids({ sort: { key: "registry", dir: "asc" } })).toEqual(["a", "d", "b", "c"])
  // Most used first; the ties fall to the largest.
  expect(ids({ sort: { key: "containers", dir: "desc" } })).toEqual(["d", "a", "b", "c"])
  expect(images.map((i) => i.id)).toEqual(["a", "b", "c", "d"])
})

test("a remembered order is read as a heading and a direction, the old words included", () => {
  expect(imageSortOf("size")).toEqual({ key: "size", dir: "desc" })
  expect(imageSortOf("created")).toEqual({ key: "created", dir: "desc" })
  expect(imageSortOf("name")).toEqual({ key: "name", dir: "asc" })
  expect(imageSortOf("registry:desc")).toEqual({ key: "registry", dir: "desc" })
  expect(imageSortOf(imageSortWord({ key: "created", dir: "asc" }))).toEqual({
    key: "created",
    dir: "asc",
  })
  expect(imageSortOf("cpu:desc")).toEqual(DEFAULT_IMAGE_SORT)
  expect(imageSortOf("size:sideways")).toEqual(DEFAULT_IMAGE_SORT)
  expect(imageSortOf({ key: "size", dir: "asc" })).toEqual(DEFAULT_IMAGE_SORT)
  expect(imageSortOf(null)).toEqual(DEFAULT_IMAGE_SORT)
  expect(imageSortOf("constructor")).toEqual(DEFAULT_IMAGE_SORT)
})

test("a bulk pull reaches what a registry gave, and a removal what nothing uses", () => {
  const images = [
    image({ id: "hub", containers: 1 }),
    image({ id: "idle", containers: 0 }),
    image({ id: "built", repoDigests: [], containers: 0 }),
    image({ id: "bare", repoTags: [], repoDigests: [], dangling: true, containers: 0 }),
    // Docker's count missed the stopped container the container list has.
    image({ id: "stopped", containers: 0 }),
  ]
  const inUse = (i) => i.containers > 0 || i.id === "stopped"
  const ids = (list) => list.map((i) => i.id)
  expect(pullable(images[0])).toBe(true)
  expect(pullable(images[2])).toBe(false)
  expect(pullable(images[3])).toBe(false)
  const pull = imageBulkPlan(images, "pull", inUse)
  expect(ids(pull.apply)).toEqual(["hub", "idle", "stopped"])
  expect(ids(pull.left)).toEqual(["built", "bare"])
  const remove = imageBulkPlan(images, "remove", inUse)
  expect(ids(remove.apply)).toEqual(["idle", "built", "bare"])
  expect(ids(remove.left)).toEqual(["hub", "stopped"])
})

test("Reclaim offers the page's kinds in its order and adds up only what holds something", () => {
  const preview = [
    { key: "volumes", reclaimable: 900, items: 2 },
    { key: "containers", reclaimable: 6, items: 1 },
    { key: "build-cache", reclaimable: 200, items: 40 },
    { key: "networks", reclaimable: 0, items: 3 },
    { key: "unused-images", reclaimable: 400, items: 3 },
    { key: "dangling-images", reclaimable: 0, items: 0 },
  ]
  const kinds = reclaimCategories(preview)
  // Volumes are the data and networks free no disk: neither is offered here.
  expect(kinds.map((c) => c.key)).toEqual([
    "unused-images",
    "dangling-images",
    "build-cache",
    "containers",
  ])
  expect(reclaimCategories(undefined)).toEqual([])
  expect(reclaimTotal(kinds, new Set(["unused-images", "dangling-images", "build-cache"]))).toBe(
    600,
  )
  expect(reclaimTotal(kinds, new Set(["containers"]))).toBe(6)
  // A category with nothing in it adds nothing, whatever figure it carries.
  expect(reclaimTotal([{ key: "a", reclaimable: 50, items: 0 }], new Set(["a"]))).toBe(0)
})

test("a pull's stream folds into one row per layer with its bytes", () => {
  expect(parseSize("41.9MB")).toBe(41.9e6)
  expect(parseSize("512B")).toBe(512)
  expect(parseSize("1.2 GB")).toBe(1.2e9)
  expect(parseSize("soon")).toBeUndefined()

  const { layers, summary } = foldPull([
    { id: "8", status: "Pulling from valkey/valkey" },
    { id: "302e3ee49805", status: "Pulling fs layer" },
    { id: "a2318d6c47ec", status: "Already exists" },
    { id: "302e3ee49805", status: "Downloading", progress: "[==>   ]  6.29MB/31.4MB" },
    { id: "5f2c4b1c2a7d", status: "Downloading", progress: "[=====>]  41.9MB/57.6MB" },
    { id: "5f2c4b1c2a7d", status: "Download complete" },
    { id: "5f2c4b1c2a7d", status: "Extracting", progress: "[=>    ]  10MB/57.6MB" },
    { status: "Digest: sha256:abc" },
  ])
  expect(summary).toBe("Digest: sha256:abc")
  expect(layers.map((l) => [l.id, l.phase])).toEqual([
    ["302e3ee49805", "downloading"],
    ["a2318d6c47ec", "cached"],
    ["5f2c4b1c2a7d", "extracting"],
  ])
  // "Download complete" carries no bytes; the total from before it survives.
  expect(layers[2].total).toBe(57.6e6)
  // A layer already here is not part of what is being downloaded.
  expect(pullShare(layers)).toEqual({ moved: 6.29e6 + 57.6e6, total: 31.4e6 + 57.6e6 })
})

test("a history line reads as the instruction that wrote it", () => {
  expect(layerInstruction('/bin/sh -c #(nop)  CMD ["nginx"]')).toEqual({
    verb: "CMD",
    rest: '["nginx"]',
  })
  expect(layerInstruction("/bin/sh -c apk add curl")).toEqual({ verb: "RUN", rest: "apk add curl" })
  expect(layerInstruction("RUN /bin/sh -c set -x && make # buildkit")).toEqual({
    verb: "RUN",
    rest: "set -x && make",
  })
  expect(layerInstruction("COPY app /srv # buildkit")).toEqual({ verb: "COPY", rest: "app /srv" })
  expect(layerInstruction("")).toEqual({ verb: "", rest: "" })
})

test("a RUN's build arguments are read apart from its command", () => {
  // BuildKit, and the classic builder with the verb the server puts back.
  expect(
    layerInstruction("RUN |2 VERSION=1.2 TARGETARCH=amd64 /bin/sh -c apk add nginx # buildkit"),
  ).toEqual({ verb: "RUN", rest: "apk add nginx", args: ["VERSION=1.2", "TARGETARCH=amd64"] })
  expect(layerInstruction("|1 VERSION=1.2 /bin/sh -c make")).toEqual({
    verb: "RUN",
    rest: "make",
    args: ["VERSION=1.2"],
  })
  // A value with a space in it stays whole, up to the shell.
  expect(layerInstruction("RUN |2 NOTE=two words B=3 /bin/sh -c true").args).toEqual([
    "NOTE=two words",
    "B=3",
  ])
  // Exec form (`RUN ["make","all"]`, which history writes as its words): no
  // shell, so the arguments run to the next `NAME=` and the last is one word.
  expect(layerInstruction("RUN |1 A=1 make all # buildkit")).toEqual({
    verb: "RUN",
    rest: "make all",
    args: ["A=1"],
  })
  expect(layerInstruction("RUN |2 NOTE=two words TARGETARCH=amd64 true # buildkit")).toEqual({
    verb: "RUN",
    rest: "true",
    args: ["NOTE=two words", "TARGETARCH=amd64"],
  })
  // A value the server withheld is one argument, though its mark is two words.
  expect(layerInstruction("RUN |2 DB_PASSWORD=••• hidden A=1 make all")).toEqual({
    verb: "RUN",
    rest: "make all",
    args: ["DB_PASSWORD=••• hidden", "A=1"],
  })
  expect(layerInstruction("RUN |2 A=1 DB_PASSWORD=••• hidden make all")).toEqual({
    verb: "RUN",
    rest: "make all",
    args: ["A=1", "DB_PASSWORD=••• hidden"],
  })
  expect(layerInstruction("RUN |1 DB_PASSWORD=••• hidden /bin/sh -c ./migrate").args).toEqual([
    "DB_PASSWORD=••• hidden",
  ])
  // A long line is read in one pass, with a shell and without.
  for (const long of [
    `RUN |1 A=${"x ".repeat(100_000)}/bin/sh -c true`,
    `RUN |99999 ${"A=1 ".repeat(50_000)}true`,
    `RUN |3 ${" A".repeat(100_000)} true`,
    `RUN |2 A=1 ${"B=••• hidden ".repeat(20_000)}true`,
  ]) {
    const started = performance.now()
    layerInstruction(long)
    expect(performance.now() - started).toBeLessThan(500)
  }
  expect(layerInstruction(`RUN |1 A=${"x ".repeat(100_000)}/bin/sh -c true`).rest).toBe("true")
})

test("a history read step by step follows the shell its SHELL steps set", () => {
  // BuildKit's lines and the classic builder's, as `docker history --no-trunc`
  // printed them on Docker 29 for the same Dockerfile, newest first.
  const read = (lines) =>
    imageSteps(lines.map((createdBy) => ({ createdBy, size: 0, created: "" }))).map(
      ({ verb, rest, args }) => (args ? { verb, rest, args } : { verb, rest }),
    )
  const args = ["DB_PASSWORD=s3cret-arg", "NOTE=two words"]
  expect(
    read([
      "RUN |2 DB_PASSWORD=s3cret-arg NOTE=two words /bin/sh -o errexit -c echo custom > /c # buildkit",
      "RUN /bin/sh -o errexit -c echo plain # buildkit",
      "SHELL [/bin/sh -o errexit -c]",
      "RUN |2 DB_PASSWORD=s3cret-arg NOTE=two words /bin/sh -c echo shell-form > /a # buildkit",
      "ENV API_TOKEN=s3cret-env PLAIN=yes",
    ]),
  ).toEqual([
    { verb: "ENV", rest: "API_TOKEN=s3cret-env PLAIN=yes" },
    { verb: "RUN", rest: "echo shell-form > /a", args },
    { verb: "SHELL", rest: "[/bin/sh -o errexit -c]" },
    { verb: "RUN", rest: "echo plain" },
    { verb: "RUN", rest: "echo custom > /c", args },
  ])
  expect(
    read([
      "/bin/sh -o errexit -c #(nop)  ONBUILD RUN ./configure",
      "/bin/sh -o errexit -c echo plain",
      "|2 DB_PASSWORD=s3cret-arg NOTE=two words /bin/sh -o errexit -c echo custom > /c",
      "/bin/sh -o errexit -c #(nop)  SHELL [/bin/sh -o errexit -c]",
      "/bin/sh -c #(nop)  ENV API_TOKEN=s3cret-env PLAIN=yes",
    ]),
  ).toEqual([
    { verb: "ENV", rest: "API_TOKEN=s3cret-env PLAIN=yes" },
    { verb: "SHELL", rest: "[/bin/sh -o errexit -c]" },
    { verb: "RUN", rest: "echo custom > /c", args },
    { verb: "RUN", rest: "echo plain" },
    { verb: "ONBUILD", rest: "RUN ./configure" },
  ])
})

test("assignments are read whole, a label's name with its dots", () => {
  expect(assignments("SECRET_PHRASE=correct horse battery OTHER=1")).toEqual([
    "SECRET_PHRASE=correct horse battery",
    "OTHER=1",
  ])
  expect(assignments("app.webhook.secret=two words plain=yes", true)).toEqual([
    "app.webhook.secret=two words",
    "plain=yes",
  ])
  // Without the label's reading, a dotted name is part of the value before it.
  expect(assignments("a=1 b.c=2")).toEqual(["a=1 b.c=2"])
  expect(assignments("NPM_TOKEN")).toEqual(["NPM_TOKEN"])
})

test("an image's address is its id's hex, and a reference is one escaped segment", () => {
  const id = `sha256:${"a1".repeat(32)}`
  expect(imageKey(id)).toBe("a1".repeat(32))
  expect(imageHref(id)).toBe(`/docker/images/${"a1".repeat(32)}`)
  // The Overview is the page's own view; the others are said.
  expect(imageHref(id, "overview")).toBe(`/docker/images/${"a1".repeat(32)}`)
  expect(imageHref(id, "layers")).toBe(`/docker/images/${"a1".repeat(32)}?tab=layers`)
  expect(imageHref(id, "nonsense")).toBe(`/docker/images/${"a1".repeat(32)}`)
  // The views 0.9.22 folded land where they went.
  expect(imageHref(id, "history")).toBe(`/docker/images/${"a1".repeat(32)}?tab=layers`)
  expect(imageHref(id, "containers")).toBe(`/docker/images/${"a1".repeat(32)}`)
  expect(imageHref("ghcr.io/acme/api:main")).toBe("/docker/images/ghcr.io%2Facme%2Fapi%3Amain")
  expect(imageHref("localhost:5000/tools/api:1", "configuration")).toBe(
    "/docker/images/localhost%3A5000%2Ftools%2Fapi%3A1?tab=configuration",
  )
})

test("a path segment asks Docker for an id or for the reference as written", () => {
  expect(imageRequest("a1".repeat(32))).toBe(`sha256:${"a1".repeat(32)}`)
  expect(imageRequest(`sha256%3A${"a1".repeat(32)}`)).toBe(`sha256:${"a1".repeat(32)}`)
  expect(imageRequest("ghcr.io%2Facme%2Fapi%3Amain")).toBe("ghcr.io/acme/api:main")
  // Already unescaped by whoever read the address.
  expect(imageRequest("ghcr.io/acme/api:main")).toBe("ghcr.io/acme/api:main")
  // Twelve hex digits can be a repository's name; only the full id is an id.
  expect(imageRequest("deadbeefcafe")).toBe("deadbeefcafe")
  expect(imageRequest("100%25")).toBe("100%")
  expect(imageRequest("100%")).toBe("100%")
  expect(imageTab("history")).toBe("layers")
  expect(imageTab("containers")).toBe("overview")
  expect(imageTab("configuration")).toBe("configuration")
  expect(imageTab("shell")).toBe("overview")
  expect(imageTab(null)).toBe("overview")
})

test("the history is read in build order, each line as its instruction", () => {
  const steps = imageSteps([
    { createdBy: 'CMD ["nginx"]', size: 0, created: "2026-10-02T00:00:00Z" },
    {
      createdBy: "RUN /bin/sh -c apk add curl # buildkit",
      size: 40,
      created: "2026-10-02T00:00:00Z",
    },
    { createdBy: "", comment: "imported from a tarball", size: 7, created: "2026-10-01T00:00:00Z" },
  ])
  expect(steps.map((s) => s.step)).toEqual([1, 2, 3])
  expect(steps[0]).toMatchObject({ verb: "", rest: "imported from a tarball", size: 7 })
  expect(steps[1]).toMatchObject({ verb: "RUN", rest: "apk add curl", size: 40 })
  expect(steps[2]).toMatchObject({ verb: "CMD", rest: '["nginx"]', size: 0 })
  expect(imageNames({ repoTags: ["<none>:<none>"] })).toEqual([])
  expect(imageNames({ repoTags: ["a:1", "b:2"] })).toEqual(["a:1", "b:2"])
})

test("a cleanup's choice reaches what its prunes take with it", () => {
  const set = (...keys) => new Set(keys)
  // `image prune -a` takes the untagged with the unused, so choosing one chooses both.
  expect([...cleanupReach(set("unused-images", "build-cache"))].sort()).toEqual([
    "build-cache",
    "dangling-images",
    "unused-images",
  ])
  expect([...cleanupReach(set("dangling-images"))]).toEqual(["dangling-images"])
  expect(cleanupHeld("dangling-images", set("unused-images"))).toBe(true)
  expect(cleanupHeld("dangling-images", set("dangling-images"))).toBe(false)
  expect(cleanupHeld("build-cache", set("unused-images"))).toBe(false)
  // The containers go first: the unused images' prune then takes what they were made from.
  expect(cleanupFreesTheirImages(set("containers", "unused-images"))).toBe(true)
  expect(cleanupFreesTheirImages(set("containers", "dangling-images"))).toBe(false)
  expect(cleanupFreesTheirImages(set("unused-images"))).toBe(false)
  // Each row says it beside its name, and only the one held cannot be cleared.
  expect(cleanupAside("dangling-images", set("unused-images"))).toMatchObject({
    held: true,
    words: "with the unused",
  })
  expect(cleanupAside("containers", set("containers", "unused-images"))).toMatchObject({
    held: false,
    words: "and their images",
  })
  // With the untagged and not the unused, an untagged image only they use goes: a possibility
  // the preview cannot count, said under the row's `?` and not beside its name.
  expect(cleanupFreesTheirUntagged(set("containers", "dangling-images"))).toBe(true)
  expect(cleanupFreesTheirUntagged(set("containers", "unused-images"))).toBe(false)
  expect(cleanupFreesTheirUntagged(set("containers"))).toBe(false)
  expect(cleanupAside("containers", set("containers", "dangling-images"))).toMatchObject({
    held: false,
    words: "",
  })
  expect(cleanupAside("containers", set("containers"))).toBeUndefined()
  expect(cleanupAside("dangling-images", set("dangling-images"))).toBeUndefined()
  expect(cleanupAside("unused-images", set("unused-images", "containers"))).toBeUndefined()
})

test("a second name keeps a registry port distinct from a tag", () => {
  expect(suggestTag("registry.test:5000/api")).toBe("registry.test:5000/api:previous")
  expect(suggestTag("nginx:alpine")).toBe("nginx:alpine-previous")
  expect(suggestTag("a1".repeat(6))).toBe("kept:" + "a1".repeat(6))
  for (const name of ["nginx:alpine-previous", "registry.test:5000/api:1.2", "api"])
    expect(tagError(name)).toBeUndefined()
  for (const name of [
    "api:",
    ":missing",
    "app:bad tag",
    "app@sha256:abc",
    "https://example.test/app",
  ])
    expect(tagError(name)).toBeDefined()
})

test("a retry covers only failed reclaim operations, including an unnamed daemon failure", () => {
  expect(
    reclaimFailures(
      ["unused-images", "dangling-images", "build-cache", "containers"],
      [{ kind: "containers" }, { kind: "", error: "images refused" }, { kind: "build cache" }],
    ),
  ).toEqual([{ key: "unused-images", error: "images refused" }])
  expect(
    reclaimFailures(
      ["dangling-images", "build-cache"],
      [
        { kind: "images", error: "in use" },
        { kind: "build cache", error: "busy" },
      ],
    ),
  ).toEqual([
    { key: "dangling-images", error: "in use" },
    { key: "build-cache", error: "busy" },
  ])
})
