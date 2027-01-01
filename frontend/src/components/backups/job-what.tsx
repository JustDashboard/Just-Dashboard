"use client"

import { useMemo, useState } from "react"
import { unusableReason } from "@/lib/db-connections"
import { cn } from "@/lib/utils"
import type { BackupResource, BackupResourceKind, Container, DbConnection } from "@/lib/types"
import { ChoiceCard, ChoiceCardTitle, ChoiceGrid } from "@/components/choice-card"
import { ChoiceMark } from "@/components/pick-surface"
import { ChipCount, ChipStrip, FilterChip } from "@/components/chips"
import { Disclosure, Field, FormNote } from "@/components/form"
import { IconAction } from "@/components/icon-action"
import { Cross, Plus } from "@/components/icons"
import { useGrouped } from "@/components/panel"
import { SearchInput } from "@/components/search-input"
import { EmptyNote } from "@/components/state"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { FilterChoices } from "@/components/filter-choices"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import {
  addFolder,
  dumpLeftLabel,
  folderProblem,
  optionsFacts,
  pickable,
  removeManual,
  resourceKey,
  type JobDraft,
} from "@/components/backups/job-draft"
import { ResourceMark, resourceProducts } from "@/components/backups/marks"
import {
  backupInputs,
  editPickedInput,
  pickedInputs,
  toggleResourcePick,
  type ResourcePicks,
} from "@/components/backups/resource-picks"
import {
  RESOURCE_KIND_GROUP,
  RESOURCE_KIND_LABEL,
  RESOURCE_KIND_ORDER,
  lines,
} from "@/components/backups/shared"

type Shown = BackupResourceKind | "all" | "picked"

// Both the flow and the editor need enough room for a source's name,
// path and coverage note. A second column only fits in a wide panel.
export const backupChoiceLayout =
  "@max-lg/backup:[&_[data-slot=choice-grid]]:grid-cols-1 @max-3xs/backup:wrap-anywhere @max-3xs/backup:[&_[data-slot=choice-card]]:grid @max-3xs/backup:[&_[data-slot=choice-card]]:grid-cols-1 @max-3xs/backup:[&_[data-slot=choice-card]]:gap-1 @max-3xs/backup:[&_[data-slot=choice-card]_.truncate]:whitespace-normal"

/** What was typed in by hand and can be taken out again: one list, a step up from the question. */
const PICKED = "flex min-w-0 flex-col divide-y divide-hairline rounded-lg bg-row-hover"

// At large type the picker can be taller than the visible page. Let a swipe
// anywhere on either list move the question, including in short landscape.
const openList =
  "@max-3xs/backup:max-h-none @max-3xs/backup:overflow-visible sm:@max-lg/backup:max-h-none sm:@max-lg/backup:overflow-visible"

/**
 * What a backup takes, answered by picking: every database, volume, stack,
 * deployment and repository the dashboard already knows is a card, and a pick
 * brings what that thing needs to come back whole (its native dump, the
 * SQLite file to snapshot, the containers to hold still), so nobody has to
 * know that a Postgres is dumped and a volume is copied while its container
 * is paused.
 *
 * It was a name, a folded-away picker, two textareas of paths and globs, and
 * further down the form a textarea of SQLite files and two walls of
 * checkboxes (every saved connection, every container on the server). The
 * same settings are all still here: a folder is typed into one field and
 * listed, and what a pick brought can be adjusted under Options, which says
 * what it holds while it is shut.
 */
export function WhatFields({
  compactFilters,
  draft,
  onPicks,
  resources,
  containers,
  connections,
  dockerDown,
}: {
  /** Keep the type filters to one control in a settings column. */
  compactFilters?: boolean
  draft: JobDraft
  onPicks: (picks: ResourcePicks) => void
  resources: BackupResource[]
  /** For the marks, and the containers a job can hold still. */
  containers: Container[]
  /** A connection that no longer opens cannot be dumped, and says why. */
  connections: DbConnection[]
  dockerDown?: boolean
}) {
  const [filter, setFilter] = useState("")
  const [shown, setShown] = useState<Shown>("all")
  // What was picked when the screen opened leads the list (a job being
  // edited, a thing a link named), so it is not below the fold of a list
  // that scrolls. Only then: a card that moved as it was pressed would leave
  // the pointer over another one.
  const [first] = useState(() => new Set(Object.keys(draft.picks.picks)))
  const things = useMemo(() => ordered(pickable(resources), first), [resources, first])
  const inputs = pickedInputs(draft.picks)
  const picked = (resource: BackupResource) => Boolean(draft.picks.picks[resourceKey(resource)])
  const kinds = RESOURCE_KIND_ORDER.map((kind) => ({
    kind,
    count: things.filter((resource) => resource.kind === kind).length,
  })).filter(({ count }) => count > 0)
  const pickedCount = things.filter(picked).length
  // The Picked chip is only there while something is picked: taking the last
  // pick away while it is chosen shows everything again rather than nothing.
  const view = shown === "picked" && pickedCount === 0 ? "all" : shown
  const needle = filter.trim().toLowerCase()
  const visible = things.filter(
    (resource) =>
      (view === "all" || (view === "picked" ? picked(resource) : resource.kind === view)) &&
      (!needle ||
        resource.name.toLowerCase().includes(needle) ||
        (resource.detail ?? "").toLowerCase().includes(needle) ||
        (resource.paths ?? []).some((path) => path.toLowerCase().includes(needle))),
  )
  const unusable = (resource: BackupResource) => {
    if (!resource.connectionId) return undefined
    const connection = connections.find((item) => item.id === resource.connectionId)
    return connection ? unusableReason(connection) : undefined
  }
  const toggle = (resource: BackupResource) =>
    onPicks(
      toggleResourcePick(
        draft.picks,
        resourceKey(resource),
        backupInputs(resource.suggest),
        !picked(resource),
      ),
    )

  return (
    <div className={cn("flex min-w-0 flex-col gap-5", compactFilters && "@container/backup")}>
      {things.length > 0 && (
        <div className={cn("flex min-w-0 flex-col gap-3", compactFilters && backupChoiceLayout)}>
          <div
            className={cn(
              "min-w-0 items-center gap-2",
              compactFilters
                ? "grid grid-cols-1 sm:grid-cols-2 sm:@max-lg/backup:grid-cols-1"
                : "flex flex-wrap",
            )}
          >
            <SearchInput
              dense
              clearable
              stopEscape
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
              placeholder="Find by name or path"
              aria-label="Find something to back up"
              // A saved job's form is around it: Enter here filters, it does not save.
              onKeyDown={(event) => {
                if (event.key === "Enter") event.preventDefault()
              }}
              containerClassName={
                compactFilters ? "w-full sm:w-full" : "w-full sm:w-64 sm:@max-lg/backup:w-full"
              }
            />
            <ChipStrip
              className={cn(
                "min-w-0 flex-1",
                // The kinds take a line of their own: beside the search they broke into three.
                compactFilters
                  ? "@max-3xs/backup:flex-wrap"
                  : "basis-full sm:@max-lg/backup:flex-nowrap sm:@max-lg/backup:overflow-x-auto sm:@max-lg/backup:overflow-y-hidden",
              )}
            >
              <FilterChip selected={view === "all"} onClick={() => setShown("all")}>
                All
                <ChipCount>{things.length}</ChipCount>
              </FilterChip>
              {pickedCount > 0 && (
                <FilterChip selected={view === "picked"} onClick={() => setShown("picked")}>
                  Picked
                  <ChipCount>{pickedCount}</ChipCount>
                </FilterChip>
              )}
              {kinds.length > 1 &&
                (compactFilters ? (
                  <FilterChoices<Shown>
                    menuLabel="Source type"
                    value={view}
                    onChange={setShown}
                    options={kinds.map(({ kind, count }) => ({
                      value: kind,
                      label: RESOURCE_KIND_GROUP[kind],
                      count,
                    }))}
                  />
                ) : (
                  kinds.map(({ kind, count }) => (
                    <FilterChip key={kind} selected={view === kind} onClick={() => setShown(kind)}>
                      {RESOURCE_KIND_GROUP[kind]}
                      <ChipCount>{count}</ChipCount>
                    </FilterChip>
                  ))
                ))}
            </ChipStrip>
          </div>
          {/* Leave room for the folder field above Continue on a phone.
              On a wide flow page the whole question already scrolls. */}
          <div
            className={cn(
              // Every height ends in the middle of a card, so a list that goes
              // on is seen to.
              "-mx-1 overflow-y-auto px-1 py-1 sm:max-h-[25.5rem] xl:in-data-[register=flow]:max-h-none xl:in-data-[register=flow]:overflow-visible",
              // Leave a glimpse of the next source and room for Options above Continue.
              compactFilters
                ? "max-h-[14.5rem]"
                : "max-h-[calc(round(clamp(8rem,22svh,16rem),3.875rem)-1.5rem)]",
              openList,
            )}
          >
            {visible.length === 0 ? (
              <EmptyNote>Nothing matches.</EmptyNote>
            ) : (
              <ChoiceGrid
                columns={2}
                role="group"
                aria-label="On this server"
                // One track that can shrink below `sm`: the grid names none
                // there, and an implicit one is as wide as a card's path.
                className="grid-cols-1 gap-2"
              >
                {visible.map((resource) => (
                  <PickCard
                    key={resourceKey(resource)}
                    resource={resource}
                    ids={resourceProducts(resource, containers, resources)}
                    picked={picked(resource)}
                    unusable={unusable(resource)}
                    onToggle={() => toggle(resource)}
                  />
                ))}
              </ChoiceGrid>
            )}
          </div>
        </div>
      )}

      <Folders
        picks={draft.picks}
        onPicks={onPicks}
        alone={things.length === 0}
        connections={connections}
      />

      <Disclosure quiet summary="Options" facts={optionsFacts(inputs)}>
        <div className="flex min-w-0 flex-col gap-4 pt-1">
          <Field
            label="Leave out"
            htmlFor="job-excludes"
            hint="One pattern a line, matched against a file's name and its full path."
          >
            <Textarea
              id="job-excludes"
              value={inputs.excludes.join("\n")}
              onChange={(event) =>
                onPicks(editPickedInput(draft.picks, "excludes", lines(event.target.value)))
              }
              rows={3}
              spellCheck={false}
              className="font-mono text-xs"
              placeholder={"node_modules\n*.log"}
            />
          </Field>
          <Field
            label="SQLite files"
            htmlFor="job-sqlite"
            hint="One a line, inside a folder this backup takes. Each is copied as one consistent moment, not as a file being written."
          >
            <Textarea
              id="job-sqlite"
              value={inputs.sqlitePaths.join("\n")}
              onChange={(event) =>
                onPicks(editPickedInput(draft.picks, "sqlitePaths", lines(event.target.value)))
              }
              rows={2}
              spellCheck={false}
              className="font-id text-xs"
              placeholder="/srv/app/data/app.db"
            />
          </Field>
          <PauseContainers
            chosen={inputs.pauseContainers}
            containers={containers}
            dockerDown={dockerDown}
            onChange={(next) => onPicks(editPickedInput(draft.picks, "pauseContainers", next))}
          />
        </div>
      </Disclosure>
    </div>
  )
}

/** The dashboard's own data and what cannot be rebuilt first, then what can be fetched again. */
function ordered(resources: BackupResource[], first: Set<string>): BackupResource[] {
  return [...resources].sort(
    (a, b) =>
      Number(first.has(resourceKey(b))) - Number(first.has(resourceKey(a))) ||
      RESOURCE_KIND_ORDER.indexOf(a.kind) - RESOURCE_KIND_ORDER.indexOf(b.kind) ||
      Number(a.protected) - Number(b.protected) ||
      a.name.localeCompare(b.name),
  )
}

/**
 * One thing on the server, picked or not. The card is the control and its
 * name says the verb; a thing another job already takes says which, quietly,
 * because backing it up twice is allowed and sometimes the point.
 */
function PickCard({
  resource,
  ids,
  picked,
  unusable,
  onToggle,
}: {
  resource: BackupResource
  ids: string[]
  picked: boolean
  unusable?: string
  onToggle: () => void
}) {
  const grouped = useGrouped()
  const path = resource.paths?.[0]
  const covering = resource.coveredBy.find((job) => job.enabled)
  const line = [RESOURCE_KIND_LABEL[resource.kind], path ?? resource.detail]
    .filter(Boolean)
    .join(" · ")
  const aside = unusable ? "cannot be opened" : covering && !picked && `in ${covering.jobName}`
  return (
    <ChoiceCard
      selected={picked}
      // A connection that no longer opens cannot be put on a job, and can
      // still be taken off one that names it.
      disabled={Boolean(unusable) && !picked}
      onClick={onToggle}
      // The verb first, then every word the card shows, in its order: a person
      // who says what they see is understood (WCAG 2.5.3, label in name).
      aria-label={[`Back up ${resource.name}`, line, aside].filter(Boolean).join(", ")}
      title={unusable ? `Cannot be opened: ${unusable}` : undefined}
      className="min-h-0 flex-row items-center gap-3 px-2.5 py-2"
    >
      <ResourceMark
        kind={resource.kind}
        ids={ids}
        project={resource.projectId}
        ring={picked ? "ring-accent" : grouped ? "ring-muted" : "ring-card"}
      />
      <span className="flex min-w-0 flex-1 flex-col">
        <ChoiceCardTitle className="truncate">{resource.name}</ChoiceCardTitle>
        {/* Draws nothing between flex items, and keeps the title and the line
            two words apart to whatever reads the card's text. */}{" "}
        <span className="truncate text-hint text-muted-foreground">
          {RESOURCE_KIND_LABEL[resource.kind]}
          {(path ?? resource.detail) && (
            <>
              {" · "}
              <span className={cn(path && "font-id leading-none")}>{path ?? resource.detail}</span>
            </>
          )}
        </span>
      </span>{" "}
      {aside && (
        <span
          className={cn(
            "shrink-0 text-hint text-muted-foreground",
            !unusable && "max-w-40 truncate",
          )}
        >
          {aside}
        </span>
      )}
      {picked && <ChoiceMark className="@max-3xs/backup:hidden" />}
    </ChoiceCard>
  )
}

/**
 * A folder nothing on the list names, typed and added, and the ones typed so
 * far. One field rather than a box of lines: a path is checked as it is
 * added, and taking one back is a press on it rather than an edit of text.
 */
function Folders({
  picks,
  onPicks,
  alone,
  connections,
}: {
  picks: ResourcePicks
  onPicks: (picks: ResourcePicks) => void
  /** The server listed nothing to pick, so a folder is the only answer. */
  alone: boolean
  /** The saved connections, to name a dump the report does not offer. */
  connections: DbConnection[]
}) {
  const [typed, setTyped] = useState("")
  const problem = folderProblem(typed)
  const add = () => {
    if (!typed.trim() || problem) return
    onPicks(addFolder(picks, typed))
    setTyped("")
  }
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <Field
        label={alone ? "A folder" : "Or a folder"}
        htmlFor="job-folder"
        error={problem ?? undefined}
      >
        <div className="flex min-w-0 flex-wrap gap-2">
          <Input
            id="job-folder"
            value={typed}
            onChange={(event) => setTyped(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== "Enter") return
              event.preventDefault()
              add()
            }}
            placeholder="/srv/app"
            spellCheck={false}
            autoComplete="off"
            className="min-w-0 flex-1 basis-32 font-id"
          />
          <Button
            type="button"
            variant="outline"
            className="@max-3xs/backup:w-full"
            disabled={!typed.trim() || Boolean(problem)}
            onClick={add}
          >
            <Plus className="size-3.5" />
            Add
          </Button>
        </div>
      </Field>
      {picks.manual.sources.length > 0 && (
        <ul aria-label="Folders" className={PICKED}>
          {picks.manual.sources.map((path) => (
            <li
              key={path}
              className="flex min-h-9 min-w-0 items-center gap-2 pr-1 pl-3 pointer-coarse:min-h-11"
            >
              <span className="min-w-0 flex-1 truncate font-id text-body">{path}</span>
              <IconAction
                label={`Remove ${path}`}
                onClick={() => onPicks(removeManual(picks, "sources", path))}
              >
                <Cross />
              </IconAction>
            </li>
          ))}
        </ul>
      )}
      {/* A dump of a connection the report no longer lists: one deleted since
          the job was saved, or one to a whole server, which names no database
          to dump. It is not a card, so without a row here it could be neither
          seen nor taken off, and every run failed on it. */}
      {picks.manual.databaseDumps.length > 0 && (
        <ul aria-label="Database dumps that cannot run" className={PICKED}>
          {picks.manual.databaseDumps.map((id) => (
            <li
              key={id}
              className="flex min-h-9 min-w-0 items-center gap-2 pr-1 pl-3 pointer-coarse:min-h-11"
            >
              <span className="min-w-0 flex-1 truncate text-xs">
                {dumpLeftLabel(id, connections)}
              </span>
              <IconAction
                label={`Remove the dump of connection ${id}`}
                onClick={() => onPicks(removeManual(picks, "databaseDumps", id))}
              >
                <Cross />
              </IconAction>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

/**
 * The containers held still while the archive is written. A pick brings the
 * ones that write to what it takes; this is for the rest.
 */
function PauseContainers({
  chosen,
  containers,
  dockerDown,
  onChange,
}: {
  chosen: string[]
  containers: Container[]
  dockerDown?: boolean
  onChange: (next: string[]) => void
}) {
  // A container the job names that Docker no longer lists stays on it, so
  // saving another setting does not quietly drop it.
  // The dashboard's own containers are left out: the backup is run by one of
  // them, and a job that freezes it stops itself halfway through an archive.
  const listed = [
    ...containers
      .filter((container) => !container.own || chosen.includes(container.name))
      .map((container) => ({ name: container.name, state: container.state })),
    ...chosen
      .filter((name) => !containers.some((container) => container.name === name))
      .map((name) => ({ name, state: "unknown" })),
  ]
  if (listed.length === 0 && !dockerDown) return null
  return (
    <Field
      group
      label="Containers to pause"
      hint="Frozen, not stopped, only while the archive is written. Pause whatever writes to a volume this backup takes."
    >
      {dockerDown && (
        <FormNote>
          Docker is not reachable, so containers cannot be listed here.
          {chosen.length > 0 && " The job keeps the ones it already names."}
        </FormNote>
      )}
      <div
        className={cn(
          "grid max-h-48 grid-cols-1 gap-x-4 gap-y-0.5 overflow-y-auto sm:grid-cols-2",
          openList,
        )}
      >
        {listed.map((container) => (
          <Label
            key={container.name}
            className="flex min-h-8 items-center gap-2 text-xs font-normal pointer-coarse:min-h-11"
          >
            <Checkbox
              checked={chosen.includes(container.name)}
              onCheckedChange={(checked) =>
                onChange(
                  checked
                    ? [...new Set([...chosen, container.name])]
                    : chosen.filter((name) => name !== container.name),
                )
              }
              aria-label={`Pause ${container.name}`}
            />
            <span className="min-w-0 truncate @max-3xs/backup:whitespace-normal">
              {container.name}
              <span className="text-muted-foreground"> · {container.state}</span>
            </span>
          </Label>
        ))}
      </div>
    </Field>
  )
}
