"use client"

import { useMemo, useState } from "react"
import Link from "next/link"
import { INLINE_LINK } from "@/components/inline-link"
import { ArrowUpRight, GridMasonry, Warning } from "@/components/icons"
import { get, post } from "@/lib/api"
import { bytes, plural } from "@/lib/format"
import { usePoll } from "@/hooks/use-poll"
import { useSessionState } from "@/lib/view-state"
import type {
  BlueprintDetail,
  BlueprintInput,
  BlueprintService,
  BlueprintSummary,
  GameImportPreview,
  GameVersionList,
} from "@/lib/types"
import { Disclosure, Field, FormNote } from "@/components/form"
import { FlowActions, FlowPanel, FlowPanelBody, FlowPanelHeader } from "@/components/flow"
import { cn } from "@/lib/utils"
import { ChoiceCard, ChoiceGrid } from "@/components/choice-card"
import { Group, Panel, PanelBody, PanelHeader } from "@/components/panel"
import { SearchInput } from "@/components/search-input"
import { EmptyNote, EmptyState, ErrorState, Notice } from "@/components/state"
import { LoadingRows } from "@/components/loading"
import { ChipCount, ChipStrip, FilterChip } from "@/components/chips"
import { Tag } from "@/components/tag"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Select, SelectItem } from "@/components/ui/select"
import { AccessPromise, AccessTag } from "@/components/deploy/first-sign-in"
import { deploymentName } from "@/components/deploy/vocabulary"
import { ProductLogo, ProductLogos, hasProductLogo, imageProduct } from "@/components/product-logo"
import { inspectAndPrepare, type ConfigureFlow } from "@/components/deploy/new-project/draft"
import { isUserTemplate, splitCatalogue, templateProvenance } from "@/components/deploy/templates"
import { breakpointQuery } from "@/lib/breakpoints"
import { useSourceInspection } from "./use-source-inspection"
import { BlueprintField, useSuggestedDomain } from "./blueprint-field"
import { templateDraftSource, templateInputErrors } from "./template-inputs"
import { scrollIntoViewRespectingMotion } from "@/lib/motion"

/**
 * What a template is *for*, which is how somebody looking for one thinks.
 *
 * The server's own `category` says how a blueprint is deployed — behind the
 * proxy, as a tool, as a game server — and grouped by it the catalogue opened
 * on twenty-eight "Web applications" in one run: a film server beside a
 * password manager beside a URL shortener. These are the shelves a reader
 * scans instead, in the order they are reached for. A blueprint the server
 * adds without a shelf here lands on the one its category implies, so a new
 * template is never missing from the picker.
 */
const TOPICS = [
  { key: "productivity", label: "Productivity" },
  { key: "media", label: "Media" },
  { key: "monitoring", label: "Monitoring" },
  { key: "automation", label: "Automation" },
  { key: "ai", label: "AI" },
  { key: "developer", label: "Developer tools" },
  { key: "databases", label: "Databases" },
  { key: "web", label: "Web & files" },
  { key: "games", label: "Game servers" },
] as const

type TopicKey = (typeof TOPICS)[number]["key"]

/** The backend's blueprint identifier: lowercase, digits and inner dashes. */
const BLUEPRINT_ID = /^[a-z0-9]([a-z0-9-]{0,62}[a-z0-9])?$/

const TOPIC_OF: Record<string, TopicKey> = {
  actual: "productivity",
  docmost: "productivity",
  docuseal: "productivity",
  drawio: "productivity",
  "firefly-iii": "productivity",
  freshrss: "productivity",
  linkding: "productivity",
  mattermost: "productivity",
  memos: "productivity",
  miniflux: "productivity",
  nextcloud: "productivity",
  "nextcloud-mariadb": "productivity",
  nocodb: "productivity",
  "paperless-ngx": "productivity",
  planka: "productivity",
  "stirling-pdf": "productivity",
  trilium: "productivity",
  vaultwarden: "productivity",
  wallabag: "productivity",
  wikijs: "productivity",
  audiobookshelf: "media",
  jellyfin: "media",
  kavita: "media",
  navidrome: "media",
  seerr: "media",
  beszel: "monitoring",
  dozzle: "monitoring",
  grafana: "monitoring",
  healthchecks: "monitoring",
  matomo: "monitoring",
  metabase: "monitoring",
  "metabase-postgres": "monitoring",
  plausible: "monitoring",
  prometheus: "monitoring",
  "uptime-kuma": "monitoring",
  gotify: "automation",
  listmonk: "automation",
  n8n: "automation",
  "n8n-postgres": "automation",
  ntfy: "automation",
  ollama: "ai",
  "open-webui": "ai",
  adminer: "developer",
  authentik: "developer",
  "code-server": "developer",
  cyberchef: "developer",
  directus: "developer",
  "directus-postgres": "developer",
  forgejo: "developer",
  gitea: "developer",
  "gitea-postgres": "developer",
  "it-tools": "developer",
  jupyter: "developer",
  keycloak: "developer",
  "mongo-express": "developer",
  opengist: "developer",
  pgadmin: "developer",
  phpmyadmin: "developer",
  portainer: "developer",
  whoami: "developer",
  caddy: "web",
  filebrowser: "web",
  ghost: "web",
  homepage: "web",
  minio: "web",
  "nginx-static": "web",
  searxng: "web",
  shlink: "web",
  syncthing: "web",
  wordpress: "web",
}

const CATEGORY_TOPIC: Record<BlueprintSummary["category"], TopicKey> = {
  http: "web",
  database: "databases",
  tool: "developer",
  automation: "automation",
  game: "games",
}

function topicOf(entry: BlueprintSummary): TopicKey {
  return TOPIC_OF[entry.id] ?? CATEGORY_TOPIC[entry.category] ?? "web"
}

/**
 * The mark a template is drawn with: a built-in's own, or for one added on
 * this dashboard the product its public image is, since its id names nothing
 * the logo table knows.
 */
function templateLogo(entry: Pick<BlueprintSummary, "id" | "image">) {
  return isUserTemplate(entry.id) ? imageProduct(entry.image) : entry.id
}

function matchesSearch(entry: BlueprintSummary, needle: string) {
  return (
    !needle ||
    entry.name.toLowerCase().includes(needle) ||
    entry.description.toLowerCase().includes(needle)
  )
}

function asError(error: unknown) {
  return error instanceof Error ? error : new Error(String(error))
}

/**
 * The reviewed catalogue, and the chosen blueprint's own inputs — ported from
 * `blueprint-picker.tsx`, minus the profile pre-filter the old intent step
 * gave it: everything the server reviews is shown, on the shelves above, and
 * one "Use" inspects with whatever inputs are filled in.
 */
export function SourceTemplate({
  onInspected,
  initialTemplate,
}: {
  onInspected: (flow: ConfigureFlow) => void
  /** A blueprint id from the address, chosen on arrival. */
  initialTemplate?: string
}) {
  const catalogue = usePoll(
    (signal) => get<BlueprintSummary[]>("/deploy/blueprints/", undefined, signal),
    0,
  )
  const [filter, setFilter] = useSessionState("deploy.new.template.filter", "")
  const [topic, setTopic] = useSessionState<TopicKey | "all" | "yours">(
    "deploy.new.template.topic",
    "all",
  )
  // The id comes from the address and becomes a request path, so only a
  // blueprint identifier's shape is taken from it.
  const [selectedId, setSelectedId] = useSessionState(
    "deploy.new.template.selected",
    "",
    initialTemplate && BLUEPRINT_ID.test(initialTemplate) ? initialTemplate : undefined,
  )
  const [inputs, setInputs] = useSessionState<Record<string, string>>(
    `deploy.new.template.inputs.${selectedId}`,
    {},
  )
  const [showAdvanced, setShowAdvanced] = useSessionState(
    `deploy.new.template.advanced.${selectedId}`,
    false,
  )
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<Error>()
  const inspection = useSourceInspection(onInspected)

  const detail = usePoll(
    (signal) => get<BlueprintDetail>(`/deploy/blueprints/${selectedId}`, undefined, signal),
    0,
    [selectedId],
    { enabled: Boolean(selectedId) },
  )
  const definition = detail.data?.id === selectedId ? detail.data : undefined

  // The templates added on this dashboard are a section of their own above
  // the shelves: they are what this server's operators chose to keep, and a
  // shelf of the reviewed catalogue is no place to look for them. Every shelf
  // that has a match is listed in shelf order — the chips count what the
  // search left on each, so a search that empties a shelf says so before the
  // shelf is opened.
  const needle = filter.trim().toLowerCase()
  const { shelves, yoursMatched, listed } = useMemo(() => {
    const search = filter.trim().toLowerCase()
    const { builtIn, yours } = splitCatalogue(catalogue.data ?? [])
    const map = new Map<TopicKey, BlueprintSummary[]>()
    for (const entry of builtIn) {
      if (!matchesSearch(entry, search)) continue
      const key = topicOf(entry)
      map.set(key, [...(map.get(key) ?? []), entry])
    }
    return {
      shelves: TOPICS.filter((shelf) => map.has(shelf.key)).map((shelf) => ({
        ...shelf,
        entries: map.get(shelf.key)!,
      })),
      yoursMatched: yours.filter((entry) => matchesSearch(entry, search)),
      listed: builtIn.length + yours.length,
    }
  }, [catalogue.data, filter])
  const shown =
    topic === "all" ? shelves : topic === "yours" ? [] : shelves.filter((s) => s.key === topic)
  const showYours = topic === "all" || topic === "yours"
  const matched =
    shelves.reduce((total, shelf) => total + shelf.entries.length, 0) + yoursMatched.length
  const visible = shown.reduce(
    (count, shelf) => count + shelf.entries.length,
    showYours ? yoursMatched.length : 0,
  )

  const select = (entry: BlueprintSummary) => {
    if (entry.id !== selectedId) {
      inspection.cancel()
      setBusy(false)
      setSelectedId(entry.id)
      setAttempted(false)
      setFailure(undefined)
    }
    // Tab should enter the chosen form even if dozens of cards follow this one.
    requestAnimationFrame(() => {
      const panel = document.getElementById("template-settings")
      panel?.focus({ preventScroll: true })
      if (!window.matchMedia(breakpointQuery("xl")).matches) scrollIntoViewRespectingMotion(panel)
    })
  }

  const declared = definition?.inputs ?? []
  const stackServices = definition?.services ?? []
  const stackFootprint = stackServices.reduce(
    (total, service) => total + service.resources.memoryMb,
    0,
  )
  // A required answer must never be hidden behind a fold.
  const basic = declared.filter((input) => !input.advanced || input.required)
  const advanced = declared.filter((input) => input.advanced && !input.required)
  // A stack's preset reached by a link: it is offered on the Stacks tab, with
  // what the stack sets up beside it, and is not used from here.
  const inStack = Boolean(definition?.stack)
  const blocked = definition?.deploymentSupported === false || inStack

  const projectName = definition ? deploymentName(definition.name) : ""
  const suggestion = useSuggestedDomain(definition, projectName, setInputs)

  // Catch missing answers before starting a draft. The same errors drive
  // the inline hints and the note by the command, even as answers change.
  const [attempted, setAttempted] = useState(false)
  const errors = templateInputErrors(declared, inputs)
  const invalid = [...basic, ...advanced].find((input) => errors[input.name])
  const field = (input: BlueprintInput) => (
    <div key={input.name} data-template-error={attempted && errors[input.name] ? "" : undefined}>
      <BlueprintField
        input={input}
        value={inputs[input.name] ?? input.default ?? ""}
        error={attempted ? errors[input.name] : undefined}
        suggested={input.kind === "domain" ? suggestion : undefined}
        onChange={(value) => setInputs((current) => ({ ...current, [input.name]: value }))}
      />
    </div>
  )

  const use = async () => {
    if (!definition || blocked || busy) return
    setAttempted(true)
    setFailure(undefined)
    if (invalid) {
      if (advanced.some((input) => errors[input.name])) setShowAdvanced(true)
      // Wait for the fold to open. A switch, unlike a text field, has no blueprint id.
      requestAnimationFrame(() => {
        const target = document.querySelector("#template-settings [data-template-error]")
        target?.querySelector<HTMLElement>("input, button")?.focus({ preventScroll: true })
        scrollIntoViewRespectingMotion(target, { block: "center" })
      })
      return
    }
    setBusy(true)
    let current = true
    try {
      const { profile, source } = templateDraftSource(definition, inputs)
      current = await inspection.inspect(() =>
        inspectAndPrepare(deploymentName(definition.name), profile, source, {
          sourceLabel: definition.name,
        }),
      )
    } catch (error) {
      setFailure(asError(error))
    } finally {
      if (current) setBusy(false)
    }
  }

  const featured = shown
    .flatMap((shelf) => shelf.entries.map((entry) => entry.id))
    .filter(hasProductLogo)
    .slice(0, 3)
  const chosen = catalogue.data?.find((entry) => entry.id === selectedId)

  return (
    // The catalogue and the chosen template's own inputs, side by side, each
    // the height of the window with its own scroll: choosing a template never
    // scrolls the catalogue away, and comparing two never means scrolling back
    // up to find the first. The second column is always there at this width —
    // it says what will open in it until something does, so choosing the
    // first template does not reflow every card in the grid.
    <div className="grid min-w-0 items-start gap-x-6 gap-y-6 xl:h-full xl:min-h-0 xl:grid-cols-[minmax(0,1fr)_24rem] xl:grid-rows-fill xl:items-stretch">
      {/* On a phone the form loads above the catalogue. Anchoring to a card
          while it loads would scroll the new heading and first fields away. */}
      <Panel
        id="template-catalogue"
        aria-label="Application templates"
        tabIndex={-1}
        className="min-w-0 scroll-mt-4 max-xl:[overflow-anchor:none] xl:min-h-0"
      >
        <PanelHeader
          title="Application templates"
          count={
            catalogue.data && (
              <span role="status">
                {visible !== listed && `${visible} of `}
                {plural(listed, "template")}
              </span>
            )
          }
        />
        <PanelBody className="flex min-h-0 flex-1 flex-col gap-3">
          {catalogue.error && (
            <ErrorState error={catalogue.error} onRetry={catalogue.refresh} what="the templates" />
          )}
          <SearchInput
            clearable
            stopEscape
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
            placeholder="Search templates"
            aria-label="Search templates"
            containerClassName="sm:w-full"
          />
          {catalogue.data && (
            // The shelves, as the fleet's filters are drawn: a chip narrows
            // the catalogue to one shelf and says how many are on it, and a
            // shelf with nothing on it gets no chip unless it is the one
            // chosen — a filter that can only return nothing is furniture.
            <ChipStrip role="group" aria-label="Template topics">
              <FilterChip selected={topic === "all"} onClick={() => setTopic("all")}>
                All <ChipCount>{matched}</ChipCount>
              </FilterChip>
              {(yoursMatched.length > 0 || topic === "yours") && (
                <FilterChip
                  selected={topic === "yours"}
                  onClick={() => setTopic(topic === "yours" ? "all" : "yours")}
                >
                  Yours <ChipCount>{yoursMatched.length}</ChipCount>
                </FilterChip>
              )}
              {TOPICS.map((shelf) => {
                const count = shelves.find((one) => one.key === shelf.key)?.entries.length ?? 0
                if (count === 0 && topic !== shelf.key) return null
                return (
                  <FilterChip
                    key={shelf.key}
                    selected={topic === shelf.key}
                    onClick={() => setTopic(topic === shelf.key ? "all" : shelf.key)}
                  >
                    {shelf.label} <ChipCount>{count}</ChipCount>
                  </FilterChip>
                )
              })}
            </ChipStrip>
          )}
          {catalogue.loading && !catalogue.data && (
            <div role="status" aria-label="Loading templates">
              <LoadingRows rows={4} />
            </div>
          )}
          {catalogue.data && visible === 0 && (needle || !showYours) && (
            <EmptyNote
              action={
                matched > 0
                  ? { label: "Show all topics", onClick: () => setTopic("all") }
                  : undefined
              }
            >
              {matched === 0 ? "No template matches that search." : "No matches in this topic."}
            </EmptyNote>
          )}
          {/* Padded by the cards' own lit edge, which would otherwise run
              under the scrollbar, and pulled back out so the cards still start
              where the search field does. */}
          <div className="-mx-3 space-y-5 px-3 pt-1 pb-3 xl:min-h-0 xl:flex-1 xl:overflow-y-auto xl:scroll-fade-foot">
            {catalogue.data && showYours && (yoursMatched.length > 0 || !needle) && (
              <section aria-label="Your templates">
                {yoursMatched.length > 0 ? (
                  <TemplateShelf
                    label="Your templates"
                    entries={yoursMatched}
                    selectedId={selectedId}
                    onSelect={select}
                  />
                ) : (
                  // One line and the way to make one: the Templates page says
                  // how, from a Compose file or a running deployment.
                  <EmptyNote
                    as="div"
                    dense
                    className="flex flex-wrap items-center gap-2 p-0 text-left"
                  >
                    Templates you add appear here.
                    <Button size="xs" variant="outline" asChild>
                      <Link href="/deploy/templates">Open Templates</Link>
                    </Button>
                  </EmptyNote>
                )}
              </section>
            )}
            {/* The shelves stand in the cards' own columns. One with several
                templates takes the row and lays them across it; one with a
                single template is as wide as its card, so three shelves of
                one — a search's answer, a short catalogue — sit side by side
                rather than as a narrow column with the width empty beside it. */}
            <div className={SHELVES}>
              {shown.map((shelf) => (
                <TemplateShelf
                  key={shelf.key}
                  label={shelf.label}
                  entries={shelf.entries}
                  selectedId={selectedId}
                  onSelect={select}
                />
              ))}
            </div>
          </div>
        </PanelBody>
      </Panel>

      {selectedId ? (
        // The one surface with depth on this screen (§16). Until a template is
        // chosen there is no foreground at all and the advance is the cards'
        // own lit edges; once one is chosen, what is being decided is its
        // inputs and the command that leaves the screen, so that is what takes
        // the depth. The catalogue stays plain: a second framed surface is two
        // foregrounds, which is none.
        <FlowPanel
          id="template-settings"
          aria-label="Selected template settings"
          tabIndex={-1}
          className="order-first min-w-0 scroll-mt-4 xl:order-last xl:max-h-full xl:min-h-0 xl:self-start"
          aria-busy={detail.loading || busy}
        >
          <FlowPanelHeader
            className="flex-nowrap"
            title={
              <span className="flex min-w-0 items-center gap-2.5">
                <ProductLogo
                  id={templateLogo({ id: selectedId, image: chosen?.image ?? "" })}
                  size="sm"
                />
                <span className="wrap-anywhere whitespace-normal">
                  {definition?.name ?? chosen?.name ?? "Template"}
                </span>
              </span>
            }
            actions={
              <>
                {definition && <Tag mono>v{definition.version}</Tag>}
                <Button
                  size="xs"
                  variant="outline"
                  className="xl:hidden"
                  aria-label="Change template"
                  onClick={() =>
                    scrollIntoViewRespectingMotion(document.getElementById("template-catalogue"), {
                      focus: true,
                    })
                  }
                >
                  Change
                </Button>
              </>
            }
          />
          <FlowPanelBody
            key={selectedId}
            className="space-y-4 xl:min-h-0 xl:flex-1 xl:overflow-y-auto"
          >
            {detail.loading && (
              <div role="status" aria-label="Loading template settings">
                <LoadingRows rows={6} />
              </div>
            )}
            {detail.error && (
              <ErrorState
                what="this template"
                error={detail.error}
                onRetry={detail.refresh}
                retryable
              />
            )}
            {definition && (
              <fieldset disabled={busy} className="min-w-0 space-y-4 wrap-anywhere">
                {inStack ? (
                  <Notice title="This is a preset of a stack">
                    Choose it on the Stacks tab, which says what the stack sets up and what it
                    cannot do.
                  </Notice>
                ) : (
                  blocked && (
                    <Notice tone="warning" icon={Warning} title="Blueprint deployment unavailable">
                      {definition.unavailableReason || "Choose a different template."}
                    </Notice>
                  )
                )}

                <div className="space-y-1 text-hint text-muted-foreground">
                  {stackServices.length > 0 ? (
                    <Tag>Compose stack</Tag>
                  ) : (
                    <p className="font-id text-foreground">{definition.image.reference}</p>
                  )}
                  <p className="numeric">
                    {stackServices.length > 0
                      ? `Memory limits add up to ${stackFootprint} MB across ${plural(stackServices.length, "service")}.`
                      : `${definition.resources.memoryMb} MB of memory recommended.`}
                  </p>
                </div>
                <AccessPromise access={definition.access} />

                {definition.profile === "game" && (
                  <ExistingServerImport
                    key={definition.id}
                    onAdopt={(preview) => {
                      const adopted: Record<string, string> = {}
                      if (preview.version) adopted.version = preview.version
                      const properties = preview.properties ?? {}
                      for (const [key, name] of [
                        ["motd", "server-name"],
                        ["max-players", "max-players"],
                        ["difficulty", "difficulty"],
                      ] as const) {
                        if (properties[key]) adopted[name] = properties[key]
                      }
                      setInputs((current) => ({ ...current, ...adopted }))
                    }}
                  />
                )}

                {definition.profile === "game" && (
                  <GameVersionField
                    blueprintId={definition.id}
                    value={inputs.version ?? ""}
                    onChange={(value) => setInputs((current) => ({ ...current, version: value }))}
                  />
                )}

                {basic.map(field)}

                {/* Controlled so a failed validation can open the fold. */}
                {advanced.length > 0 && (
                  <Disclosure
                    quiet
                    summary="Advanced blueprint settings"
                    open={showAdvanced}
                    onOpenChange={setShowAdvanced}
                  >
                    {showAdvanced && <div className="space-y-4">{advanced.map(field)}</div>}
                  </Disclosure>
                )}

                {/* What will happen by itself is a line of hint, not a notice
                    (§14): nobody has anything to decide about these. */}
                {(definition.secrets?.length ?? 0) > 0 && (
                  <div className="space-y-1.5">
                    <FormNote>Generated on this server when you save the plan</FormNote>
                    <ul className="min-w-0 space-y-1 text-hint leading-relaxed">
                      {definition.secrets?.map((secret) => (
                        <li key={secret.name} className="min-w-0">
                          <span className="text-foreground">{secret.label}</span>
                          <span className="text-muted-foreground">
                            {" — "}
                            {secret.description ?? `${secret.length} characters`}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                {stackServices.length > 0 && <StackServices services={stackServices} />}
                <TemplateProvenance definition={definition} />
              </fieldset>
            )}
          </FlowPanelBody>
          {failure && <ErrorState className="mx-4 mb-3" error={failure} />}
          <FlowActions
            className="max-sm:[&>div]:w-full"
            note={
              attempted &&
              invalid && (
                <span className="text-destructive">
                  {invalid.label}: {errors[invalid.name]}
                </span>
              )
            }
          >
            <Button
              className="max-sm:w-full"
              pending={busy}
              disabled={!definition || blocked}
              onClick={() => void use()}
            >
              Use this template
            </Button>
          </FlowActions>
        </FlowPanel>
      ) : visible > 0 ? (
        // Only at the width that draws the two columns: stacked, a promise
        // above the catalogue is a block of nothing between the reader and it.
        <EmptyState
          className="hidden xl:flex xl:self-start"
          icon={GridMasonry}
          // What opens here is one of these, so the promise is drawn as three
          // of them rather than as a grid glyph on a plate.
          mark={featured.length > 0 ? <ProductLogos ids={featured} size="md" /> : undefined}
          title="Pick a template"
          description="Its settings open here. Nothing is created until you deploy it."
        />
      ) : null}
    </div>
  )
}

function TemplateProvenance({ definition }: { definition: BlueprintDetail }) {
  return (
    <div className="space-y-1 text-hint text-muted-foreground">
      <p>{templateProvenance(definition)}</p>
      <p>Licence · {definition.provenance.license}</p>
      {definition.update.notes && <p>{definition.update.notes}</p>}
      <div className="flex flex-wrap gap-x-4">
        <Link
          href={definition.docsUrl}
          target="_blank"
          rel="noreferrer noopener"
          className={cn(
            INLINE_LINK,
            "inline-flex min-h-9 items-center gap-1 pointer-coarse:min-h-11",
          )}
        >
          Documentation <ArrowUpRight aria-hidden className="size-3" />
        </Link>
        <Link
          href={definition.provenance.upstreamUrl}
          target="_blank"
          rel="noreferrer noopener"
          className={cn(
            INLINE_LINK,
            "inline-flex min-h-9 items-center gap-1 pointer-coarse:min-h-11",
          )}
        >
          Upstream project <ArrowUpRight aria-hidden className="size-3" />
        </Link>
      </div>
    </div>
  )
}

/** The shelves' grid: the columns `ChoiceGrid columns="fill"` lays its cards in, and its gap. */
const SHELVES = "grid grid-cols-[repeat(auto-fill,minmax(16rem,1fr))] gap-x-3 gap-y-5"

function TemplateShelf({
  label,
  entries,
  selectedId,
  onSelect,
}: {
  label: string
  entries: BlueprintSummary[]
  selectedId: string
  onSelect: (entry: BlueprintSummary) => void
}) {
  return (
    <div className={cn("flex min-w-0 flex-col gap-2", entries.length > 1 && "col-span-full")}>
      <h3 className="eyebrow">{label}</h3>
      <ChoiceGrid columns="fill" role="group" aria-label={label} className="flex-1">
        {entries.map((entry, index) => (
          <TemplateCard
            key={entry.id}
            entry={entry}
            index={index}
            selected={selectedId === entry.id}
            onSelect={() => onSelect(entry)}
          />
        ))}
      </ChoiceGrid>
    </div>
  )
}

/**
 * One template on a shelf or in Your templates: its mark, name and what it is
 * for, with how it is signed into and what it runs said where it is chosen.
 */
function TemplateCard({
  entry,
  index,
  selected,
  onSelect,
}: {
  entry: BlueprintSummary
  index: number
  selected: boolean
  onSelect: () => void
}) {
  const usable = entry.deploymentSupported !== false
  return (
    <ChoiceCard
      index={index}
      logo={<ProductLogo id={templateLogo(entry)} />}
      title={entry.name}
      // The control's name is the verb and the template, not the card's
      // whole contents — see ChoiceCard (§12).
      verb={`Use ${entry.name}`}
      description={
        usable
          ? entry.description
          : entry.unavailableReason ||
            "This blueprint cannot be deployed by this dashboard version."
      }
      // How it is signed into stays on the card, where the template is
      // chosen (first-sign-in.tsx). The image moved to the settings beside
      // it: a registry path in every card was the widest thing in the grid
      // and what made one card a line taller than its neighbour.
      trailing={
        <span className="mt-auto flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 pt-0.5">
          <AccessTag access={entry.access} />
          {/* A stack says so where it is chosen: what it runs is part of
              what is being picked. */}
          {(entry.services?.length ?? 0) > 0 && (
            <Tag>{plural(entry.services?.length ?? 0, "service")}</Tag>
          )}
          {entry.requiresAcceptance && <Tag tone="warning">licence</Tag>}
          {entry.privileged && <Tag tone="danger">privileged</Tag>}
          {!usable && <Tag tone="warning">Preview only</Tag>}
        </span>
      }
      selected={selected}
      // A template this dashboard cannot deploy is still drawn and still
      // says why, and is dimmed and unpressable rather than silently inert:
      // when the card is the control, a card with the control taken out of
      // it looks exactly like one that works.
      disabled={!usable}
      onClick={onSelect}
    />
  )
}

/**
 * What a multi-service template runs, and what deploying it does by itself.
 *
 * The stack is part of what is being chosen — an application with its own
 * database is a different thing to adopt from one that needs a server found
 * for it — so its services are listed where the template is decided, each
 * with its role, image and limit, and the one that owns the domain marked.
 * What happens without anybody deciding it is hint text (§14): the private
 * network, the stop-first release, and what a backup of a running database
 * is and is not.
 */
function StackServices({ services }: { services: BlueprintService[] }) {
  const publicService = services.find((service) =>
    service.ports?.some((port) => port.exposure === "proxy"),
  )
  const privateServices = services.filter((service) => service !== publicService)
  const outbound = privateServices.filter((service) => service.egress)
  return (
    <div className="min-w-0 space-y-2">
      <p className="eyebrow">Services</p>
      <ul className="min-w-0 divide-y divide-hairline" aria-label="Services this template runs">
        {services.map((service) => {
          const owner = service === publicService
          return (
            <li key={service.name} className="flex min-w-0 items-start gap-2.5 py-2 first:pt-0">
              <ProductLogo id={imageProduct(service.image.reference)} size="sm" />
              <span className="min-w-0 flex-1 space-y-0.5">
                <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                  <span className="font-id text-body text-foreground">{service.name}</span>
                  <Tag tone={owner ? "success" : "default"}>
                    {owner ? "Public" : ROLE_LABELS[service.role]}
                  </Tag>
                  <span className="numeric ml-auto text-hint text-muted-foreground">
                    {service.resources.memoryMb} MB
                  </span>
                </span>
                <span className="block text-hint leading-relaxed text-muted-foreground">
                  {service.purpose}
                </span>
                <span className="block font-id text-hint wrap-anywhere text-muted-foreground">
                  {service.image.reference}
                </span>
              </span>
            </li>
          )
        })}
      </ul>
      <ul className="min-w-0 list-disc space-y-1 pl-4 text-hint leading-relaxed text-muted-foreground">
        {publicService && (
          <li>
            Only <span className="font-id text-foreground">{publicService.name}</span> is reachable,
            through the project&apos;s address.{" "}
            {privateServices.length > 0 &&
              (privateServices.length === 1
                ? `${listNames(privateServices)} publishes no port and stays on a private network with no route out`
                : `${listNames(privateServices)} publish no ports and stay on a private network with no route out`) +
                (outbound.length > 0
                  ? `, except ${listNames(outbound)} for outbound requests.`
                  : ".")}
          </li>
        )}
        <li>
          Each deploy stops the running stack before starting the new one. Expect a short
          interruption.
        </li>
        <li>
          This server generates and shares passwords with the services that need them. You can
          reveal them later.
        </li>
        <li>
          Backups include all volumes. A running database&apos;s files are not a consistent dump.
          Stop the stack before restoring.
        </li>
      </ul>
    </div>
  )
}

const ROLE_LABELS: Record<BlueprintService["role"], string> = {
  app: "Application",
  worker: "Worker",
  database: "Database",
  cache: "Cache",
}

function listNames(services: BlueprintService[]) {
  const names = services.map((service) => service.name)
  return names.length <= 1
    ? (names[0] ?? "")
    : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`
}

/**
 * Minecraft versions come from the upstream manifest. When that cannot be
 * reached, the field says so and still accepts an exact version the operator
 * knows exists — it never substitutes an unverified one.
 */
function GameVersionField({
  blueprintId,
  value,
  onChange,
}: {
  blueprintId: string
  value: string
  onChange: (value: string) => void
}) {
  const versions = usePoll(
    (signal) =>
      get<GameVersionList>(`/deploy/blueprints/${blueprintId}/versions`, undefined, signal),
    0,
    [blueprintId],
  )
  const list = versions.data
  const usable = list?.status === "available" || list?.status === "stale"
  const offered = useMemo(() => {
    const entries = list?.versions ?? []
    if (!value || entries.some((version) => version.id === value)) return entries
    // An imported server may be on a version the upstream list no longer
    // offers; keeping it selectable is the difference between importing that
    // server and silently upgrading it.
    return [{ id: value, kind: "release", recommended: false }, ...entries]
  }, [list?.versions, value])
  return (
    <Field
      label="Minecraft version"
      htmlFor="blueprint-version"
      hint={
        list?.status === "available"
          ? `${list.versions.length} releases read from the upstream manifest.`
          : list?.reason ||
            (versions.loading
              ? "Reading the upstream version list…"
              : usable
                ? "Showing the last available version list."
                : "Version list unavailable. Enter an exact version.")
      }
    >
      {usable ? (
        <Select
          value={value}
          onValueChange={onChange}
          id="blueprint-version"
          className="w-full"
          placeholder="Choose a version"
        >
          {offered.map((version) => (
            <SelectItem key={version.id} value={version.id}>
              {version.id}
              {version.recommended ? " · recommended" : ""}
              {!list.versions.some((known) => known.id === version.id)
                ? " · not in the upstream list"
                : ""}
            </SelectItem>
          ))}
        </Select>
      ) : (
        <Input
          id="blueprint-version"
          value={value}
          placeholder="LATEST"
          className="font-id"
          onChange={(event) => onChange(event.target.value)}
        />
      )}
    </Field>
  )
}

/**
 * An existing server, inspected in place. Nothing is copied, started or
 * changed to produce this: it reads names and the server's own settings
 * file, and says what it concluded and why so the operator can correct it.
 */
function ExistingServerImport({ onAdopt }: { onAdopt: (preview: GameImportPreview) => void }) {
  const [open, setOpen] = useSessionState("deploy.new.template.import.open", false)
  const [path, setPath] = useSessionState("deploy.new.template.import.path", "")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const [preview, setPreview] = useState<GameImportPreview | null>(null)

  const inspect = async () => {
    setBusy(true)
    setError("")
    try {
      const result = await post<GameImportPreview>("/deploy/game/import/preview", { path })
      setPreview(result)
      onAdopt(result)
    } catch (caught) {
      setPreview(null)
      setError(caught instanceof Error ? caught.message : String(caught))
    } finally {
      setBusy(false)
    }
  }

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => {
          setOpen(true)
          requestAnimationFrame(() => document.getElementById("game-import-path")?.focus())
        }}
        className={cn(
          INLINE_LINK,
          "inline-flex min-h-9 items-center text-body pointer-coarse:min-h-11",
        )}
      >
        I already have a server on this machine
      </button>
    )
  }
  return (
    <Group className="space-y-3">
      <Field
        label="Server directory"
        htmlFor="game-import-path"
        hint="Read-only settings inspection. World files, mods and plugins are not copied."
      >
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <Input
            id="game-import-path"
            disabled={busy}
            value={path}
            placeholder="/srv/minecraft"
            className="min-w-0 flex-1 font-id"
            onChange={(event) => setPath(event.target.value)}
          />
          <Button
            size="sm"
            variant="outline"
            disabled={busy || !path.trim()}
            onClick={() => void inspect()}
          >
            {busy ? "Inspecting…" : "Inspect"}
          </Button>
        </div>
      </Field>
      {error && (
        <Notice title="That directory was not usable" tone="warning" icon={Warning}>
          {error}
        </Notice>
      )}
      {preview && (
        <div className="min-w-0 space-y-2 text-xs">
          <p className="flex min-w-0 flex-wrap items-center gap-2">
            <Tag>{preview.edition}</Tag>
            <Tag>{preview.software}</Tag>
            {preview.version && <Tag mono>{preview.version}</Tag>}
            <Tag mono>port {preview.port}</Tag>
            <Tag>{bytes(preview.totalBytes)}</Tag>
            {preview.eulaAccepted ? (
              <Tag tone="success">EULA accepted</Tag>
            ) : (
              <Tag tone="warning">EULA not accepted</Tag>
            )}
          </p>
          <dl className="grid min-w-0 gap-1 sm:grid-cols-[8rem_minmax(0,1fr)]">
            {(
              [
                ["Worlds", preview.worldPaths],
                ["Mods and plugins", preview.modPaths],
                ["Configuration", preview.configPaths],
                ["Left behind", preview.ignoredPaths],
              ] as const
            ).map(([label, values]) => (
              <div key={label} className="contents">
                <dt className="text-muted-foreground">{label}</dt>
                <dd className="min-w-0 break-all">
                  {values.length === 0 ? "None found" : values.join(", ")}
                </dd>
              </div>
            ))}
          </dl>
          {preview.evidence.length > 0 && (
            <div className="space-y-1">
              <p className="text-muted-foreground">How it was identified</p>
              <ul className="list-disc space-y-0.5 pl-4 text-muted-foreground">
                {preview.evidence.map((item) => (
                  <li key={item.path + item.reason} className="break-all">
                    <span className="font-id">{item.path}</span> — {item.reason}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {preview.warnings.length > 0 && (
            <Notice title="Read before importing" tone="warning" icon={Warning}>
              <ul className="list-disc space-y-1 pl-4">
                {preview.warnings.map((warning) => (
                  <li key={warning}>{warning}</li>
                ))}
              </ul>
            </Notice>
          )}
          <p className="text-muted-foreground">
            Review the settings below. This creates a new server. Transfer your world files, mods
            and plugins separately to keep them.
          </p>
        </div>
      )}
    </Group>
  )
}
