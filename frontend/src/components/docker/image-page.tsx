"use client"

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import Link from "next/link"
import { useParams, useRouter } from "next/navigation"
import { Fact } from "@/components/fact-line"
import { Layers } from "@/components/icons"
import { ApiError, get } from "@/lib/api"
import { bytes, plural, relativeTime, timestamp } from "@/lib/format"
import { notify } from "@/lib/toast"
import type { ImageDetail, ImageUpdateStatus } from "@/lib/types"
import { cn } from "@/lib/utils"
import { usePoll } from "@/hooks/use-poll"
import { useConfirm } from "@/components/confirm-dialog"
import { useDetailTab } from "@/components/detail-page"
import { useImageActions } from "@/components/docker/image-actions"
import { ImageConfiguration } from "@/components/docker/image-configuration"
import { ImageLayersView } from "@/components/docker/image-layers"
import { ImageLogo, ReferenceWords, RegistryState } from "@/components/docker/image-marks"
import { ImageOverview, OVERVIEW_WAITING } from "@/components/docker/image-overview"
import { checkRefs, readSteps } from "@/components/docker/image-page-model"
import {
  imageFreshness,
  imageHref,
  imageRequest,
  primaryTag,
  shortId,
} from "@/components/docker/images"
import { IdentityHeader } from "@/components/identity-header"
import { LoadingRows } from "@/components/loading"
import { Page, PageContext } from "@/components/page"
import { EmptyState, ErrorState } from "@/components/state"
import { ViewTabList, type TabView } from "@/components/tabs"
import { Button } from "@/components/ui/button"
import { Tabs, TabsContent } from "@/components/ui/tabs"
import { TextShimmer } from "@/components/ui/text-shimmer"
import { VerbMenu } from "@/components/verbs"
import { Workspace, WorkspaceHelp } from "@/components/workspace/workspace"

/**
 * Every view an image's page has, in the strip's order. `history` and
 * `containers` are not drawn: they were views of their own until 0.9.22 and
 * are now Layers on every step and the Overview, so an old link lands there.
 */
const VIEWS = ["overview", "layers", "configuration", "history", "containers"] as const
type View = (typeof VIEWS)[number]

/** The page's gutter, said once for the head, the strip and the reading view. */
const GUTTER = "px-(--page-inset) [--page-inset:1.25rem] md:[--page-inset:2rem]"

/**
 * A workbench view's box (Layers, Configuration): a surface to work in rather
 * than a page to read, so it runs to the sheet's edges with the window's
 * height under the strip's hairline, draws no frame of its own and owns its
 * scrolling (`recipes/workbench.md`).
 */
const WORKBENCH_PANE = "flex min-h-0 flex-1 flex-col bg-card"

/**
 * One image, as a place of its own.
 *
 * It was a `SidePanel` over the image table until 0.8.7, then a page with the
 * table's list beside it from `xl` as a rail and a picture of where it comes
 * from and who runs it over four views. On 10 Dec 2026 the operator asked
 * for it to be overhauled as a container's page was in 0.9.22: no rail and no
 * walk (the list is one press back), no picture, fewer words, every view
 * reworked. The page is the back line, the image's line, its views under a
 * hairline, and the open view the full width.
 *
 * The Overview is read in the page's gutter: where it comes from, who runs
 * it and where its size went. Layers (what were Layers and History, the same
 * steps twice) and Configuration (with the inspect document it is read from)
 * are workbenches that run to the sheet's edges.
 *
 * The address names the image by its id (`images.ts`, `imageKey`). A
 * reference in its place, escaped into one segment, is resolved and the
 * address then replaced by the image's own, so one image has one address.
 */
export function ImagePage() {
  const params = useParams<{ id: string }>()
  const request = imageRequest(params.id ?? "")
  const refresh = useRef<() => void>(() => {})
  const onRefresh = useCallback((run: () => void) => {
    refresh.current = run
  }, [])
  return (
    <Workspace
      name="Image"
      stateKey={`image.${request}`}
      refresh={() => refresh.current()}
      search={false}
      rows={false}
    >
      <Page fill="workspace">
        <ImageBody key={request} request={request} onRefresh={onRefresh} />
      </Page>
    </Workspace>
  )
}

function ImageBody({
  request,
  onRefresh,
}: {
  /** What the address asks Docker for: an id with its `sha256:`, or a reference. */
  request: string
  /** Hands the page what its refresh key reads again. */
  onRefresh: (run: () => void) => void
}) {
  const router = useRouter()
  const { confirm, dialog } = useConfirm()
  const [asked, setAsked] = useDetailTab(VIEWS, { remember: "docker.image.view" })
  const tab: View = asked === "history" ? "layers" : asked === "containers" ? "overview" : asked
  // The step the Overview opened Layers on, handed to the pane once.
  const [step, setStep] = useState<number>()
  const setTab = useCallback(
    (next: string, opening?: number) => {
      setStep(opening)
      setAsked(next)
    },
    [setAsked],
  )

  const reading = usePoll<ImageDetail>(
    (signal) =>
      get<ImageDetail>(`/docker/images/${encodeURIComponent(request)}`, undefined, signal),
    30_000,
    [request],
  )
  const detail = reading.data
  const missing = reading.error instanceof ApiError && reading.error.status === 404
  // One registry request per tag in use, kept half an hour on the server: the
  // list's own read, shared by its key.
  const updates = usePoll(
    (signal) => get<Record<string, ImageUpdateStatus>>("/docker/images/updates", undefined, signal),
    15 * 60_000,
    [],
    { key: "/docker/images/updates" },
  )
  // What Check asked about this image's names, over the list's answers: an
  // image nothing runs is not among those, and Check is how it is asked.
  const [checked, setChecked] = useState<Record<string, ImageUpdateStatus>>({})
  const [checking, setChecking] = useState(false)
  const answers = useMemo(() => ({ ...updates.data, ...checked }), [updates.data, checked])

  // One image, one address: a reference that resolved is replaced in the
  // address bar by the image's own. Written to the history rather than
  // navigated to, because a navigation mounts the page again and the image
  // just read would blink back to its skeleton.
  useEffect(() => {
    if (detail && detail.id !== request) {
      window.history.replaceState(null, "", imageHref(detail.id, tab))
    }
  }, [detail, request, tab])

  const refreshReading = reading.refresh
  const refreshUpdates = updates.refresh
  const changed = useCallback(() => {
    refreshReading()
    refreshUpdates()
  }, [refreshReading, refreshUpdates])
  useEffect(() => onRefresh(changed), [onRefresh, changed])

  const check = async () => {
    if (!detail || checking) return
    setChecking(true)
    try {
      const refs = checkRefs(detail)
      const answer = await get<Record<string, ImageUpdateStatus>>("/docker/images/updates", {
        refs: refs.join(","),
        refresh: true,
      })
      setChecked((held) => ({ ...held, ...answer }))
    } catch (error) {
      notify.error("Could not ask the registry", error instanceof Error ? error.message : undefined)
    } finally {
      setChecking(false)
    }
  }

  const tag = detail ? primaryTag(detail) : undefined
  const name = detail ? (tag ?? `untagged ${shortId(detail.id)}`) : "the image"

  // Pulling a tag moves it to the new copy, and the image on screen is then
  // the old one under no name. The reader pulled a name, so the page follows
  // the name to wherever it points now.
  const following = useRef(false)
  const follow = async () => {
    if (!detail || !tag || following.current) return
    following.current = true
    try {
      const now = await get<ImageDetail>(`/docker/images/${encodeURIComponent(tag)}`)
      if (now.id !== detail.id) router.replace(imageHref(now.id, tab))
    } catch {
      // The name no longer resolves: the page keeps the image it has.
    } finally {
      following.current = false
    }
  }
  const actions = useImageActions({
    confirm,
    onChanged: changed,
    onPulled: () => void follow(),
    // The list reads the images again when it mounts.
    onRemoved: () => router.replace("/docker/images"),
  })

  const known = detail && { ...detail, containers: detail.usedBy.length }
  const state = known ? imageFreshness(known, answers) : undefined
  const update = detail
    ? [...detail.repoTags, ...detail.repoDigests]
        .map((reference) => answers[reference])
        .find(Boolean)
    : undefined
  const pulling = tag !== undefined && actions.pulling === tag

  const verbs = known ? actions.verbsFor({ ...known, inUse: known.containers > 0 }) : []
  // One command, brand-faced: Pull where a registry can serve the image
  // again, a second name where none can. The rest are words in the menu,
  // Remove last.
  const command = verbs.find((verb) => verb.key === "pull") ?? verbs.find((v) => v.key === "tag")
  const rest = verbs
    .filter((verb) => verb !== command)
    .map((verb) => ({ ...verb, inline: false }))
    .sort((a, b) => Number(Boolean(a.danger)) - Number(Boolean(b.danger)))
  const remove = verbs.find((verb) => verb.key === "remove")

  const sized = useMemo(() => (detail ? readSteps(detail.layers).sized : 0), [detail])
  // The count's room is held while the image is read: an image's layers are
  // one or two figures, so Configuration stands where it lands (D11).
  const views: TabView<View>[] = [
    { key: "overview", label: "Overview" },
    { key: "layers", label: "Layers", count: detail ? sized : undefined, countRoom: 2 },
    { key: "configuration", label: "Configuration" },
  ]

  return (
    <>
      <div className={cn("flex min-w-0 shrink-0 flex-col gap-4 pt-5 md:pt-6", GUTTER)}>
        {/* The way back and the shortcuts' `?`, as every detail page opens. */}
        <PageContext
          back={{ href: "/docker/images", label: "Images" }}
          title={detail ? (tag ?? `Image ${shortId(detail.id)}`) : "Image"}
          actions={
            <span className="flex items-center max-sm:hidden">
              <WorkspaceHelp />
            </span>
          }
        />
        {!missing && !(reading.error && !detail) && (
          <IdentityHeader
            slot="image-identity"
            label={detail ? `About ${name}` : undefined}
            className="shrink-0 animate-rise"
            logo={
              <ImageLogo
                image={detail ?? { repoTags: [] }}
                size="md"
                className="size-10 rounded-lg [&_img]:size-6"
              />
            }
            title={
              !detail ? (
                <TextShimmer>Reading the image…</TextShimmer>
              ) : tag ? (
                <span className="min-w-0 truncate font-mono" title={detail.repoTags.join(", ")}>
                  <ReferenceWords reference={tag} />
                </span>
              ) : (
                // A layer with no name is called by the one handle it has.
                <span className="min-w-0 truncate font-mono">{shortId(detail.id)}</span>
              )
            }
            state={
              state ? (
                <RegistryState state={state} pulling={pulling} />
              ) : (
                // Holds the state's line open on a phone, where it has a row of its own.
                <span aria-hidden className="text-xs">
                  &nbsp;
                </span>
              )
            }
            facts={
              detail && known ? (
                <>
                  <Fact className="numeric font-medium text-foreground">{bytes(detail.size)}</Fact>
                  <Fact title={timestamp(detail.created)}>
                    built {relativeTime(detail.created)}
                  </Fact>
                  {/* An image nothing runs says so as its state, beside its name,
                      unless the registry's answer is its state. */}
                  {known.containers > 0 ? (
                    <Fact className="numeric">used by {plural(known.containers, "container")}</Fact>
                  ) : (
                    state !== "unused" && <Fact>not in use</Fact>
                  )}
                </>
              ) : (
                <span aria-hidden>&nbsp;</span>
              )
            }
            command={
              command && (
                <Button size="sm" onClick={command.run} disabled={pulling}>
                  <command.icon className="size-4" />
                  {command.label}
                </Button>
              )
            }
            menu={rest.length > 0 && <VerbMenu verbs={rest} label={`More actions for ${name}`} />}
          />
        )}
      </div>

      {missing ? (
        <div className={cn("py-6", GUTTER)}>
          <EmptyState
            icon={Layers}
            title="That image is not on this server"
            description="It may have been removed, or the address names one that was never here."
            action={
              <Button size="sm" variant="outline" asChild>
                <Link href="/docker/images">Back to the images</Link>
              </Button>
            }
          />
        </div>
      ) : reading.error && !detail ? (
        <div className={cn("py-6", GUTTER)}>
          <ErrorState error={reading.error} onRetry={reading.refresh} />
        </div>
      ) : (
        <Tabs
          value={tab}
          onValueChange={(next) => setTab(next)}
          className="flex min-h-0 flex-1 flex-col gap-0"
        >
          {/* The strip stands in its final shape while the image is read. */}
          <ViewTabList
            label={`Views of ${name}`}
            views={views}
            value={tab}
            className={cn("mt-3", GUTTER)}
          />

          <TabsContent
            value="overview"
            className={cn("min-h-0 flex-1 overflow-y-auto", tab === "overview" && "animate-rise")}
          >
            <div className={cn("mx-auto w-full max-w-[1440px] py-6 md:py-8", GUTTER)}>
              {detail && state ? (
                <ImageOverview
                  detail={detail}
                  state={state}
                  update={update}
                  pulling={pulling}
                  checking={checking}
                  onCheck={() => void check()}
                  onRemove={remove && !remove.disabled ? remove.run : undefined}
                  onStep={(opening) => setTab("layers", opening)}
                />
              ) : (
                <div className={cn(OVERVIEW_WAITING, "py-0 md:py-0")}>
                  <LoadingRows rows={6} />
                </div>
              )}
            </div>
          </TabsContent>

          {/* The workbenches: the window's height, the sheet's edges. */}
          <TabsContent value="layers" className={WORKBENCH_PANE}>
            {tab === "layers" &&
              (detail ? (
                <ImageLayersView
                  key={detail.id}
                  detail={detail}
                  initialView={asked === "history" ? "steps" : "layers"}
                  initialStep={step}
                  onRetry={reading.refresh}
                />
              ) : (
                <div className="px-4 pt-6 md:px-6">
                  <LoadingRows rows={6} />
                </div>
              ))}
          </TabsContent>

          <TabsContent value="configuration" className={WORKBENCH_PANE}>
            {tab === "configuration" &&
              (detail ? (
                <ImageConfiguration key={detail.id} detail={detail} />
              ) : (
                <div className="mx-auto w-full max-w-3xl px-4 pt-6 md:px-6">
                  <LoadingRows rows={6} />
                </div>
              ))}
          </TabsContent>
        </Tabs>
      )}
      {dialog}
      {actions.dialogs}
    </>
  )
}
