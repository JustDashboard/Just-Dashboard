"use client"

import { useCallback, useMemo, useState } from "react"
import { useRouter } from "next/navigation"
import { Download, Layers, Warning, Wrench } from "@/components/icons"
import { get } from "@/lib/api"
import { bytes, plural } from "@/lib/format"
import { notify } from "@/lib/toast"
import type { Container, DockerDiskUsage, DockerImage, ImageUpdateStatus } from "@/lib/types"
import { useSessionState, useViewState } from "@/lib/view-state"
import { useAuth } from "@/hooks/use-auth"
import { usePoll, type PollState } from "@/hooks/use-poll"
import { ConfirmDialog, type Question } from "@/components/confirm-dialog"
import { BuildDialog } from "@/components/docker/build-dialog"
import { DockerIdentity, useDockerHost } from "@/components/docker/docker-identity"
import { VerdictButton } from "@/components/verdict-button"
import { useImageActions, type ImageReading } from "@/components/docker/image-actions"
import { InventorySort } from "@/components/docker/inventory-toolbar"
import { useInventoryLayout } from "@/components/docker/use-table-room"
import { useImageChoice } from "@/components/docker/image-bulk"
import { ImageList } from "@/components/docker/image-list"
import { ReclaimButton, useImageReclaim } from "@/components/docker/image-reclaim"
import { ImageToolbar } from "@/components/docker/image-toolbar"
import {
  IMAGE_FILTER_KEYS,
  IMAGE_FIRST_DIR,
  imageFreshness,
  imageHref,
  imageSortOf,
  imageSortWord,
  REGISTRY_ANSWERS,
  visibleImages,
  type Freshness,
  type ImageSortKey,
  type Use,
} from "@/components/docker/images"
import { useInspectionOrder } from "@/components/procs/inspection-order"
import { Fact } from "@/components/fact-line"
import { Page, PageContext } from "@/components/page"
import { EmptyState, ErrorState } from "@/components/state"
import { Status } from "@/components/status-dot"
import { Button } from "@/components/ui/button"
import { TextShimmer } from "@/components/ui/text-shimmer"
import { VerbMenu } from "@/components/verbs"
import { Workspace } from "@/components/workspace/workspace"

const USES = new Set<string>(["running", "unused", "untagged"])
const ANSWERS = new Set<string>(REGISTRY_ANSWERS)

/** Whether the keyboard is in the page's search, where Escape clears what was typed. */
function searchHasFocus() {
  return document.activeElement?.matches("[data-page-search], [data-workspace-search]") === true
}

/**
 * Keep the exclusions with the open question. If a container takes an image
 * into use and then lets it go, only another removal may include that image.
 */
function useImageRemoval(
  images: PollState<DockerImage[]>,
  containers: PollState<Container[]>,
  users: ReadonlyMap<string, Container[]>,
) {
  const [review, setReview] = useState<{
    question: Question<ImageReading>
    excluded: ReadonlySet<string>
    nth: number
  }>()
  const confirm = useCallback(
    (question: Question<ImageReading>) =>
      setReview((last) => ({ question, excluded: new Set(), nth: (last?.nth ?? 0) + 1 })),
    [],
  )
  if (!review) return { confirm, dialog: null }

  // Neither a remembered answer nor an absent container list proves an image is free.
  const waiting =
    images.error || containers.error
      ? "Docker could not confirm which images are in use."
      : images.loading || containers.loading || !images.data || !containers.data
        ? "Waiting for Docker to confirm which images are in use."
        : undefined
  const excluded = new Set(review.excluded)
  const byId = new Map(images.data?.map((image) => [image.id, image]))
  const current: ImageReading = (image) => {
    const now = byId.get(image.id)
    // Either answer can rule out an image before the other arrives. A later
    // refresh can overtake that second read, so record the exclusion now.
    const unavailable =
      !images.loading && !images.error && images.data && (!now || now.containers > 0)
    const taken = !containers.loading && !containers.error && users.has(image.id)
    if (image.inUse || unavailable || taken) excluded.add(image.id)
    if (waiting || !now) return undefined
    const used = now.containers > 0 || users.has(image.id)
    if (excluded.has(image.id) && !used) return undefined
    return { ...now, inUse: used }
  }
  const { question } = review
  const request = typeof question === "function" ? question(current) : question
  if (excluded.size !== review.excluded.size) setReview({ ...review, excluded })
  const dialog = (
    <ConfirmDialog
      question={review.nth}
      request={{
        ...request,
        restsOn: [images, containers],
        held: Boolean(waiting) || request.held,
        description: waiting || request.description,
      }}
      onOpenChange={(open) => !open && setReview(undefined)}
    />
  )
  return { confirm, dialog }
}

/**
 * Every image on this server: what it is, who runs it, what its registry
 * says, how old and how large it is, and what can be done to it. The
 * Containers page's shape (30 Nov 2026), for images (10 Dec 2026, at the
 * operator's request: "the same approach … so the pages look alike, but a bit
 * different since it's the images page", keeping Reclaim and integrating it
 * better).
 *
 * Docker first, as the line every Docker page opens on (`DockerIdentity`):
 * the registry's verdict beside the page's name (how many images have an
 * update, which narrows the list to them, or that the tags in use are
 * current), how many images there are, what their layers hold on disk, how
 * many are in use and how many a rebuild left untagged, Pull as the one
 * command and Build behind the menu.
 *
 * Then the list, which is the page: no band over it and no frame round it.
 * The band of what Docker holds beside what the registries say went, as the
 * Containers page's did (`BarReading`, since retired). What it said is the list's
 * now: the registry's answer is a column and a menu in the toolbar, with when
 * the registries were last asked and Check now at the toolbar's end; and what
 * it reclaimed is the toolbar's Reclaim, which names what it gives back and
 * opens the choice of what goes (`useImageReclaim`), and the rows nothing
 * uses say "reclaimable" under their size. The heading row holds to the top
 * of the sheet and sorts by any column, largest first by default.
 *
 * From `xl` images can be chosen and pulled or removed together, from a bar
 * at the foot of the page (`useImageChoice`): pulling every image with an
 * update is two presses.
 *
 * An image's own detail was a sheet over this list (`?image=`). It is a page
 * now, `/docker/images/<id>`; the old address still arrives there (the
 * route's `page.tsx` redirects it).
 */
export function ImagesPage() {
  const router = useRouter()
  const { can } = useAuth()
  const host = useDockerHost()
  const [query, setQuery] = useSessionState(IMAGE_FILTER_KEYS.query, "")
  const [rememberedUse, setUse] = useSessionState<string>(IMAGE_FILTER_KEYS.use, "all")
  const use = (USES.has(rememberedUse) ? rememberedUse : "all") as Use
  const [rememberedState, setState] = useSessionState<string>(IMAGE_FILTER_KEYS.state, "")
  const [storedSort, setSort] = useViewState(IMAGE_FILTER_KEYS.sort, "size")
  const sort = useMemo(() => imageSortOf(storedSort), [storedSort])
  const [building, setBuilding] = useState(false)
  const [checking, setChecking] = useState(false)
  const [checkFailed, setCheckFailed] = useState(false)

  // The three reads are keyed polls, so an image's page reads the registry's
  // answers this list last read rather than asking again.
  const images = usePoll(
    (signal) => get<DockerImage[]>("/docker/images/", undefined, signal),
    30_000,
    [],
    { key: "/docker/images/", retainOnChange: true },
  )
  /*
   * Whether the tags in use still point where they did when they were pulled —
   * the one question a self-hoster has about an image, which Watchtower
   * answers by restarting things unasked and Portainer behind a licence. One
   * registry request per tag, cached half an hour on the server; slow here
   * because the answer changes when a publisher pushes, and Docker Hub
   * rate-limits by address.
   */
  const updates = usePoll(
    (signal) => get<Record<string, ImageUpdateStatus>>("/docker/images/updates", undefined, signal),
    15 * 60_000,
    [],
    { key: "/docker/images/updates" },
  )
  // What the layers hold on disk, said once on the identity line.
  const usage = usePoll(
    (signal) => get<DockerDiskUsage>("/docker/disk-usage", undefined, signal),
    60_000,
  )
  const containers = usePoll(
    (signal) => get<Container[]>("/docker/containers/", undefined, signal),
    30_000,
    [],
    { key: "/docker/containers/", retainOnChange: true },
  )
  const engine = usePoll(
    (signal) => get<{ serverVersion?: string }>("/docker/ping", undefined, signal),
    0,
  ).data

  const list = useMemo(() => images.data ?? [], [images.data])
  const states = useMemo(
    () => new Map(list.map((image) => [image.id, imageFreshness(image, updates.data)] as const)),
    [list, updates.data],
  )
  const users = useMemo(() => {
    const map = new Map<string, Container[]>()
    for (const c of containers.data ?? []) map.set(c.imageId, [...(map.get(c.imageId) ?? []), c])
    return map
  }, [containers.data])
  // Docker's own count can miss a stopped container; the container list does not.
  const inUse = useCallback(
    (image: DockerImage) => image.containers > 0 || (users.get(image.id)?.length ?? 0) > 0,
    [users],
  )

  const answers = useMemo(() => {
    const out: Partial<Record<Freshness, number>> = {}
    for (const state of states.values()) out[state] = (out[state] ?? 0) + 1
    return out
  }, [states])
  // A remembered answer waits for the registries' answers, the list in its
  // ghosts meanwhile: dropped at once, every image showed and the list
  // narrowed a moment later. An answer nobody gives any more is no filter.
  const answersPending =
    ANSWERS.has(rememberedState) && updates.data === undefined && updates.error === undefined
  const state = (
    ANSWERS.has(rememberedState) &&
    (answersPending || (answers[rememberedState as Freshness] ?? 0) > 0)
      ? rememberedState
      : ""
  ) as Freshness | ""

  const matching = useMemo(
    () => visibleImages(list, { query, use, state, sort, states }),
    [list, query, use, state, sort, states],
  )
  const inspection = useInspectionOrder(
    matching,
    (image) => image.id,
    JSON.stringify([query, use, state, sort]),
  )
  const visible = inspection.rows
  const listKey = [query, use, state].join("\u0000")

  const refresh = () => {
    images.refresh()
    usage.refresh()
    containers.refresh()
    updates.refresh()
  }

  const reclaim = useImageReclaim({ onDone: refresh })
  const changed = () => {
    refresh()
    reclaim.refresh()
  }
  const { confirm, dialog } = useImageRemoval(images, containers, users)
  const actions = useImageActions({ confirm, onChanged: changed, onRemoved: changed })
  const { ref: inventoryRef, wide } = useInventoryLayout()
  const choice = useImageChoice({
    wide,
    images: list,
    canPull: !images.loading && !images.error,
    inUse,
    confirm,
    onChanged: changed,
    scope: JSON.stringify([query, use, state]),
  })
  const pulling = useMemo(
    () => new Set([actions.pulling, choice.pulling].filter((ref): ref is string => !!ref)),
    [actions.pulling, choice.pulling],
  )
  const rowVerbs = useCallback(
    (image: DockerImage) => actions.verbsFor({ ...image, inUse: inUse(image) }),
    [actions, inUse],
  )
  const openImage = useCallback((id: string) => router.push(imageHref(id)), [router])

  const recheck = async () => {
    setChecking(true)
    try {
      await get("/docker/images/updates", { refresh: true })
      setCheckFailed(false)
      updates.refresh()
      notify.success("Checked with the registries")
    } catch (err) {
      setCheckFailed(true)
      notify.error("Could not check for updates", err)
    } finally {
      setChecking(false)
    }
  }

  const chooseSort = (key: ImageSortKey) =>
    setSort(
      imageSortWord(
        sort.key === key
          ? { key, dir: sort.dir === "asc" ? "desc" : "asc" }
          : { key, dir: IMAGE_FIRST_DIR[key] },
      ),
    )
  const clearFilters = () => {
    setQuery("")
    setUse("all")
    setState("")
  }
  // The verdict narrows to what has an update, whoever uses it: an answer is
  // only asked for the tags in use, so a use chip left on could hide them all.
  const toggleOutdated = () => {
    setState(state === "outdated" ? "" : "outdated")
    setUse("all")
  }

  const loaded = images.data !== undefined && !answersPending
  const failed = images.data === undefined && images.error !== undefined
  const narrowed = query.trim() !== "" || use !== "all" || state !== ""
  const counts = {
    running: list.filter((i) => i.containers > 0).length,
    unused: list.filter((i) => i.containers <= 0 && !i.dangling).length,
    untagged: list.filter((i) => i.dangling).length,
  }
  const outdated = answers.outdated ?? 0
  const unverified = list.filter((i) => i.containers > 0 && states.get(i.id) === "unknown").length
  const verified = list.filter((i) => i.containers > 0 && states.get(i.id) === "current").length
  const checkedAt = Object.values(updates.data ?? {})
    .map((u) => u.checkedAt)
    .sort()
    .at(-1)

  const pullButton = can("service.control") && (
    <Button size="sm" onClick={() => actions.openPull("")}>
      <Download className="size-4" />
      Pull image
    </Button>
  )

  return (
    <Workspace
      name="Images"
      refresh={refresh}
      escape={() => {
        // A run under way holds what it was started on, and the filters whose
        // change would let go of it.
        if (choice.busy) return true
        if (query && searchHasFocus()) {
          setQuery("")
          return true
        }
        // What is chosen lets go before any filter does.
        if (choice.chosen && choice.chosen.size > 0) {
          choice.clear()
          return true
        }
        if (query) {
          setQuery("")
          return true
        }
        // The answer narrows within a use, so it lets go first.
        if (state) {
          setState("")
          return true
        }
        if (use !== "all") {
          setUse("all")
          return true
        }
        return false
      }}
      commands={[
        ...(outdated > 0
          ? [
              {
                id: "outdated",
                label: state === "outdated" ? "Show every image" : "Show images with an update",
                run: toggleOutdated,
              },
            ]
          : []),
        ...choice.commands,
      ]}
    >
      <Page rise {...inspection.bindings}>
        {dialog}
        <PageContext eyebrow="Docker" title="Images" />

        {/* The engine the images belong to, on the line a project opens on:
            Docker as the mark, the registry's verdict beside its name (a
            press narrows the list to what is behind), what Docker holds as
            facts, and at the far end the one command, Pull, with the other
            way an image arrives behind the menu. */}
        <DockerIdentity
          page="Images"
          version={engine?.serverVersion}
          host={host}
          state={
            outdated > 0 ? (
              <VerdictButton
                pressed={state === "outdated"}
                label={`${plural(outdated, "update")} available, only those images`}
                onPress={toggleOutdated}
              >
                <Status verdict="warning" label={`${plural(outdated, "update")} available`} />
              </VerdictButton>
            ) : updates.error || checkFailed ? (
              <Status verdict="warning" label="Registry checks unavailable" />
            ) : unverified > 0 ? (
              <Status verdict="warning" label={`${plural(unverified, "image")} unverified`} />
            ) : verified > 0 && checkedAt ? (
              <Status verdict="ok" label="Tags in use are current" />
            ) : undefined
          }
          // One line, left off from the end where it has no room
          // (`DockerIdentity`): how many first, the untagged last.
          facts={
            <>
              {!failed && (
                <Fact className="numeric font-medium text-foreground">
                  {loaded ? (
                    plural(list.length, "image")
                  ) : (
                    <TextShimmer>Reading the images…</TextShimmer>
                  )}
                </Fact>
              )}
              {usage.data && (
                <Fact className="numeric max-sm:hidden">
                  {bytes(usage.data.layersSize)} of layers
                </Fact>
              )}
              {loaded && <Fact className="numeric">{counts.running} in use</Fact>}
              {counts.untagged > 0 && (
                <Fact className="numeric max-sm:hidden">{counts.untagged} untagged</Fact>
              )}
            </>
          }
          command={pullButton}
          menu={
            can("service.control") && (
              <VerbMenu
                label="More image actions"
                verbs={[
                  {
                    key: "build",
                    label: "Build image…",
                    icon: Wrench,
                    run: () => setBuilding(true),
                  },
                ]}
              />
            )
          }
        />

        {/* No frame and no title: the page is the list, and the identity line
            above names it. The toolbar and the rows are one block, so they sit
            closer than the page's sections do. */}
        <section ref={inventoryRef} aria-label="Every image" className="min-w-0 space-y-4">
          <ImageToolbar
            sort={
              !wide && (
                <InventorySort
                  order={sort}
                  labels={{
                    name: "Image",
                    containers: "Containers",
                    registry: "Registry",
                    created: "Created",
                    size: "Size",
                  }}
                  onSort={chooseSort}
                />
              )
            }
            query={query}
            onQuery={setQuery}
            counts={counts}
            use={use}
            onUse={setUse}
            answers={answers}
            state={state}
            onState={setState}
            checkedAt={checkedAt}
            checking={checking}
            checkFailed={checkFailed || (updates.error !== undefined && !updates.data)}
            onCheck={recheck}
            reclaim={reclaim.offer && <ReclaimButton offer={reclaim.offer} />}
            shown={visible.length}
            total={list.length}
            loaded={loaded}
            onClear={clearFilters}
          />
          {images.error && !images.data ? (
            <ErrorState error={images.error} what="the images" onRetry={images.refresh} />
          ) : loaded && list.length === 0 ? (
            <EmptyState
              icon={Layers}
              title="No images on this server"
              description="Pull one from a registry, or build one from a directory on this server."
              className="my-4"
              action={pullButton}
            />
          ) : loaded && visible.length === 0 ? (
            <EmptyState
              icon={narrowed ? Warning : Layers}
              title="Nothing matches those filters"
              description="Clear the search, or look under a different answer."
              className="my-4"
              action={
                <Button size="sm" variant="outline" onClick={clearFilters}>
                  Clear filters
                </Button>
              }
            />
          ) : (
            <ImageList
              wide={wide}
              key={listKey}
              rows={visible}
              loading={!loaded}
              sort={sort}
              onSort={chooseSort}
              users={users}
              states={states}
              updates={updates.data}
              inUse={inUse}
              pulling={pulling}
              verbs={rowVerbs}
              onOpen={openImage}
              chosen={choice.chosen}
              onChoose={choice.choose}
            />
          )}
        </section>

        {choice.bar}
        {reclaim.dialog}
        <BuildDialog open={building} onOpenChange={setBuilding} onBuilt={changed} />
        {actions.dialogs}
      </Page>
    </Workspace>
  )
}
