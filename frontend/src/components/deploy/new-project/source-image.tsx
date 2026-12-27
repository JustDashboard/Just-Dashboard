"use client"

import { useEffect, useRef, useState } from "react"
import { get } from "@/lib/api"
import { usePoll } from "@/hooks/use-poll"
import { useSessionState } from "@/lib/view-state"
import { bytes, plural, relativeTime } from "@/lib/format"
import { scrollIntoViewRespectingMotion } from "@/lib/motion"
import { cn } from "@/lib/utils"
import type { ComposeStack, Container, DockerImage } from "@/lib/types"
import { CredentialSelect } from "@/components/deploy/credentials-page"
import { Field } from "@/components/form"
import {
  FlowActions,
  FlowPanel,
  FlowPanelBody,
  FlowPanelHeader,
  StickyFlowFooter,
} from "@/components/flow"
import { ChoiceList, ChoiceListSkeleton, ChoiceRow, GroupRule } from "@/components/choice-row"
import { Panel, PanelBody, PanelHeader } from "@/components/panel"
import { SearchInput } from "@/components/search-input"
import { EmptyNote, EmptyState, ErrorState } from "@/components/state"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group"
import { deploymentName } from "@/components/deploy/vocabulary"
import { ProductGlyph, ProductLogo, hostProduct, imageProduct } from "@/components/product-logo"
import { CODE } from "@/components/code"
import { useSourceInspection } from "./use-source-inspection"
import {
  imageName,
  inspectAndPrepare,
  type ConfigureFlow,
} from "@/components/deploy/new-project/draft"
import {
  containersByImage,
  deployableStacks,
  imageStack,
  imageStackName,
  stackSource,
  usedBy,
  type ServerImage,
} from "@/components/deploy/new-project/server-sources"

function asError(error: unknown) {
  return error instanceof Error ? error : new Error(String(error))
}

function referenceMark(reference: string) {
  const named = imageProduct(reference)
  return named !== "docker" ? named : (hostProduct(reference) ?? "docker")
}

/**
 * What this server already runs or holds, offered first: the Compose stacks
 * whose files are here, deployed from those files, and every image tag, alone
 * or several together as one stack. The free-text field is for anything in a
 * registry that is not here yet.
 */
export function SourceImage({
  onInspected,
  initialReference,
}: {
  onInspected: (flow: ConfigureFlow) => void
  /** An image reference from the address, filled in on arrival. */
  initialReference?: string
}) {
  const images = usePoll((signal) => get<DockerImage[]>("/docker/images", undefined, signal), 0)
  // Who runs each image and which stacks have files here. Neither is what the
  // tab is for, so a failure of either leaves the images to choose from and
  // says nothing: the rows lose a description, the stacks are not offered.
  const containers = usePoll(
    (signal) => get<Container[]>("/docker/containers/", undefined, signal),
    0,
  )
  const stacks = usePoll((signal) => get<ComposeStack[]>("/docker/stacks/", undefined, signal), 0)
  const [filter, setFilter] = useSessionState("deploy.new.image.filter", "")
  const [reference, setReference] = useSessionState(
    "deploy.new.image.reference",
    "",
    initialReference,
  )
  const [credentialId, setCredentialId] = useSessionState<number | undefined>(
    "deploy.new.image.credential",
    undefined,
  )
  const [selected, setSelected] = useSessionState<string[]>("deploy.new.image.selected", [])
  // Which press is in flight — a row's tag, a stack, the selection or the
  // registry field — so the light runs round the thing that was pressed and
  // nothing else.
  const [busy, setBusy] = useState("")
  const [failure, setFailure] = useState<{ registry: boolean; error: Error }>()
  const errorRef = useRef<HTMLDivElement>(null)
  const registryRef = useRef<HTMLInputElement>(null)
  const inspection = useSourceInspection(onInspected)

  useEffect(() => {
    if (failure) scrollIntoViewRespectingMotion(errorRef.current, { block: "nearest" })
  }, [failure])

  const focusRegistry = () => {
    registryRef.current?.focus({ preventScroll: true })
    scrollIntoViewRespectingMotion(registryRef.current, { block: "center" })
  }

  const run = async (key: string, prepare: () => Promise<ConfigureFlow>) => {
    if (busy) return
    setBusy(key)
    setFailure(undefined)
    try {
      await inspection.inspect(prepare)
    } catch (error) {
      setFailure({ registry: key === "registry", error: asError(error) })
    } finally {
      setBusy("")
    }
  }

  // A tag already pulled onto this server needs no credential to reuse — the
  // picker only matters for a reference typed by hand, which is also the one
  // that might name a private registry.
  const doInspect = (chosen: string, via: "row" | "registry" | "selection" = "row") => {
    const trimmed = chosen.trim()
    if (!trimmed) return
    void run(via === "row" ? trimmed : via, () =>
      inspectAndPrepare(
        deploymentName(imageName(trimmed)),
        "image",
        {
          kind: "image",
          mode: "image_reference",
          image: trimmed,
          credentialId: via === "registry" ? credentialId : undefined,
        },
        { sourceLabel: trimmed },
      ),
    )
  }

  const byImage = containersByImage(containers.data ?? [])
  const needle = filter.trim().toLowerCase()
  const tags = (images.data ?? [])
    .flatMap((image) => image.repoTags.map((tag) => ({ tag, image })))
    .filter(
      ({ tag }) =>
        tag && tag !== "<none>:<none>" && (!needle || tag.toLowerCase().includes(needle)),
    )
    .sort((a, b) => a.tag.localeCompare(b.tag))
  const offeredStacks = deployableStacks(stacks.data ?? [], containers.data ?? []).filter(
    (stack) => !needle || stack.name.toLowerCase().includes(needle),
  )

  // The container list decides which stacks belong to a deployment. Wait for
  // it before offering a stack that might disappear under the pointer.
  const listing = images.loading || stacks.loading || containers.loading
  const hasChoices = tags.length > 0 || offeredStacks.length > 0
  const canFilter = listing || hasChoices || Boolean(needle)

  // In the order they were chosen, which is the order the stack lists them;
  // a tag removed from the server since it was ticked drops out here.
  const chosen: ServerImage[] = selected.flatMap((tag) => {
    const image = (images.data ?? []).find((entry) => entry.repoTags.includes(tag))
    return image ? [{ tag, containers: byImage.get(image.id) ?? [] }] : []
  })
  const toggle = (tag: string, on: boolean) =>
    setSelected((current) =>
      on
        ? [...current.filter((entry) => entry !== tag), tag]
        : current.filter((entry) => entry !== tag),
    )

  const deployStack = (stack: ComposeStack) => {
    const source = stackSource(stack)
    if (!source) return
    void run(`stack:${stack.name}`, () =>
      inspectAndPrepare(deploymentName(stack.name), "compose", source, {
        sourceLabel: `${stack.name} Compose stack`,
      }),
    )
  }

  const deployChosen = () => {
    if (chosen.length === 1) return doInspect(chosen[0].tag, "selection")
    void run("selection", () =>
      inspectAndPrepare(deploymentName(imageStackName(chosen)), "compose", imageStack(chosen), {
        sourceLabel: plural(chosen.length, "image"),
      }),
    )
  }

  const inspectionError = failure && (
    <div ref={errorRef} className="scroll-my-4">
      <ErrorState error={failure.error} />
    </div>
  )

  return (
    <div className="grid min-w-0 gap-6 xl:h-full xl:min-h-0 xl:grid-cols-[minmax(0,1fr)_22rem] xl:grid-rows-fill">
      {/* Below xl the whole page scrolls. Clip the corners without making a
          scroll container so the selection can stay at the foot of the screen. */}
      <FlowPanel className="xl:max-h-full xl:min-h-0 xl:self-start">
        <FlowPanelHeader
          title="Choose from this server"
          actions={
            canFilter && (
              <Button variant="outline" size="xs" className="xl:hidden" onClick={focusRegistry}>
                Use registry
              </Button>
            )
          }
        />
        {canFilter && (
          <div className="shrink-0 px-4 pt-4">
            <SearchInput
              clearable
              clearLabel="Clear filter"
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
              placeholder="Filter stacks and images"
              aria-label="Filter stacks and images"
              containerClassName="sm:w-full"
            />
          </div>
        )}
        {/* Let the selection stick over the list only, below the shortcut
            and filter even on a short screen. */}
        <FlowPanelBody flush className="flex min-h-0 flex-1 flex-col">
          <span className="sr-only" role="status">
            {busy
              ? "Inspecting source…"
              : listing
                ? "Loading stacks and images…"
                : [
                    !stacks.error && plural(offeredStacks.length, "Compose stack"),
                    !images.error && plural(tags.length, "image"),
                    chosen.length > 0 && `${chosen.length} selected`,
                  ]
                    .filter(Boolean)
                    .join(", ")}
          </span>
          <div
            aria-busy={listing}
            className="mx-1 my-4 space-y-4 px-3 xl:min-h-0 xl:flex-1 xl:overflow-y-auto"
          >
            {!failure?.registry && inspectionError}
            {images.error && (
              <ErrorState error={images.error} what="Docker images" onRetry={images.refresh} />
            )}
            {listing && <ChoiceListSkeleton rows={6} lines={2} />}
            {!listing &&
              !hasChoices &&
              !images.error &&
              (needle ? (
                <EmptyNote>No stacks or images match this filter.</EmptyNote>
              ) : (
                <EmptyState
                  mark={<ProductLogo id="docker" />}
                  title="No local images or Compose stacks available"
                  action={
                    <Button size="sm" variant="outline" onClick={focusRegistry}>
                      Use registry
                    </Button>
                  }
                />
              ))}
            {!listing && offeredStacks.length > 0 && (
              <div className="animate-rise space-y-2">
                <GroupRule label="Compose stacks" count={offeredStacks.length} />
                <ChoiceList aria-label="Compose stacks on this server">
                  {offeredStacks.map((stack) => (
                    <ChoiceRow
                      key={stack.name}
                      wrapTitle
                      verb={`Deploy the ${stack.name} stack`}
                      onSelect={() => deployStack(stack)}
                      busy={busy === `stack:${stack.name}`}
                      leading={<ProductLogo id="docker-compose" size="sm" />}
                      title={stack.name}
                      description={
                        <span className="flex items-center gap-1">
                          <span className="truncate font-mono">{stack.configFiles[0]}</span>
                          {stack.configFiles.length > 1 && (
                            <span className="shrink-0">+{stack.configFiles.length - 1} more</span>
                          )}
                        </span>
                      }
                      trailing={
                        <span className="numeric text-hint text-muted-foreground @max-3xs/choice:max-w-12 @max-3xs/choice:wrap-anywhere">
                          {plural(stack.total || stack.services.length, "service")}
                        </span>
                      }
                    />
                  ))}
                </ChoiceList>
              </div>
            )}
            {!listing && tags.length > 0 && (
              <div className="animate-rise space-y-2">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <div className="min-w-0 flex-1 basis-24">
                    <GroupRule label="Images" count={tags.length} />
                  </div>
                  <span id="image-selection-hint" className="text-hint text-muted-foreground">
                    Select several for Compose
                  </span>
                </div>
                <ChoiceList aria-label="Images on this server">
                  {tags.map(({ tag, image }) => (
                    <ImageRow
                      key={tag}
                      tag={tag}
                      image={image}
                      users={byImage.get(image.id) ?? []}
                      selected={selected.includes(tag)}
                      busy={busy === tag}
                      onSelect={() => doInspect(tag)}
                      onCheck={(checked) => toggle(tag, checked)}
                    />
                  ))}
                </ChoiceList>
              </div>
            )}
          </div>
          {chosen.length > 0 && (
            <StickyFlowFooter>
              <FlowActions
                className="max-sm:[&>div]:w-full"
                note={
                  chosen.length > 1
                    ? `${chosen.length} images selected · One Compose service per image`
                    : "1 image selected"
                }
                secondary={
                  <Button
                    variant="ghost"
                    aria-label="Clear selected images"
                    disabled={busy === "selection"}
                    onClick={() => setSelected([])}
                  >
                    Clear
                  </Button>
                }
              >
                <Button
                  className="max-sm:flex-1"
                  aria-label={`Continue with ${plural(chosen.length, "image")}`}
                  pending={busy === "selection"}
                  disabled={Boolean(busy)}
                  onClick={deployChosen}
                >
                  Continue
                </Button>
              </FlowActions>
            </StickyFlowFooter>
          )}
        </FlowPanelBody>
      </FlowPanel>

      {/* Keep the focus ring clear of the registry column's scrollbar. */}
      <Panel
        plain
        className="min-w-0 xl:-mx-3 xl:-my-1 xl:min-h-0 xl:overflow-y-auto xl:px-3 xl:py-1"
      >
        <PanelHeader className="xl:mt-3.5" title="Pull from a registry" />
        <PanelBody>
          <form
            className="space-y-4"
            onSubmit={(event) => {
              event.preventDefault()
              doInspect(reference, "registry")
            }}
          >
            <Field
              label="Image reference"
              htmlFor="image-reference"
              info="Inspection resolves the tag to a fixed image digest."
            >
              <InputGroup>
                <InputGroupAddon aria-hidden className="px-3">
                  <ProductGlyph id={referenceMark(reference)} />
                </InputGroupAddon>
                <InputGroupInput
                  ref={registryRef}
                  id="image-reference"
                  value={reference}
                  onChange={(event) => setReference(event.target.value)}
                  placeholder="ghcr.io/owner/app:tag"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  className="font-mono"
                />
              </InputGroup>
            </Field>
            <Field label="Credential for private images" htmlFor="image-credential">
              <CredentialSelect
                id="image-credential"
                kind="registry"
                value={credentialId}
                onChange={setCredentialId}
              />
            </Field>
            {failure?.registry && inspectionError}
            {/* An active selection still owns the command when a filter hides
                every checked row. */}
            <Button
              type="submit"
              className="w-full"
              variant={listing || hasChoices || chosen.length > 0 ? "outline" : "default"}
              pending={busy === "registry"}
              disabled={!reference.trim() || Boolean(busy)}
            >
              Continue
            </Button>
          </form>
        </PanelBody>
      </Panel>
    </div>
  )
}

function ImageRow({
  tag,
  image,
  users,
  selected,
  busy,
  onSelect,
  onCheck,
}: {
  tag: string
  image: DockerImage
  users: Container[]
  selected: boolean
  busy: boolean
  onSelect: () => void
  onCheck: (checked: boolean) => void
}) {
  const slash = tag.lastIndexOf("/")
  const colon = tag.lastIndexOf(":")
  const path = tag.slice(0, slash + 1)
  const name = tag.slice(slash + 1, colon > slash ? colon : undefined)
  const version = colon > slash ? tag.slice(colon) : ""
  const usage =
    usedBy(users) ??
    (image.containers > 0 ? `Used by ${plural(image.containers, "container")}` : undefined)

  return (
    <ChoiceRow
      verb={`Use ${tag}`}
      onSelect={onSelect}
      wrapTitle
      busy={busy}
      className="max-sm:gap-2"
      leading={
        <span className="flex items-center gap-3">
          <Checkbox
            aria-label={`Select ${tag}`}
            aria-describedby="image-selection-hint"
            checked={selected}
            onCheckedChange={(state) => onCheck(state === true)}
          />
          <ProductLogo id={imageProduct(tag)} size="sm" />
        </span>
      }
      // A long registry path used to hide the only difference between two
      // versions. Give the tag first claim on the line, then the repository.
      title={
        <span className="flex min-w-0 font-mono @max-3xs/choice:inline">
          <span className="flex min-w-0 @max-3xs/choice:inline">
            {path && (
              <span className="hidden truncate text-muted-foreground sm:inline">{path}</span>
            )}
            <span className="max-w-full shrink-0 truncate @max-3xs/choice:whitespace-normal">
              {name}
            </span>
          </span>
          {version && (
            <span
              className={cn(
                "max-w-2/3 shrink-0 truncate @max-3xs/choice:whitespace-normal",
                CODE.string,
              )}
            >
              {version}
            </span>
          )}
        </span>
      }
      description={
        <>
          <span className="sm:hidden">
            {path && <span className="font-mono">{path.slice(0, -1)} · </span>}
            {bytes(image.size)}
            {usage && " · "}
          </span>
          {usage}
        </>
      }
      trailing={
        <span className="numeric hidden items-center gap-2 text-hint text-muted-foreground sm:flex">
          {image.created && <span>{relativeTime(image.created)}</span>}
          <span className="w-16 text-right">{bytes(image.size)}</span>
        </span>
      }
    />
  )
}
