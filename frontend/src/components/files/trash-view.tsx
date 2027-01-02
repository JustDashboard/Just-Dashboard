"use client"

import { useEffect, useState } from "react"
import Link from "@/components/link"
import { useRouter, useSearchParams } from "next/navigation"
import {
  FolderOpen,
  Information,
  Location,
  MoreHorizontal,
  RefreshClockwise,
  RotateCounterClockwise,
  Trash,
} from "@/components/icons"
import { answers } from "@/lib/answers"
import { writes } from "@/lib/in-turn"
import { ApiError, del, get, post } from "@/lib/api"
import { useBelow } from "@/lib/breakpoints"
import { plural } from "@/lib/format"
import { notify } from "@/lib/toast"
import { cn } from "@/lib/utils"
import type { FileEntry } from "@/lib/types"
import { useViewState } from "@/lib/view-state"
import { useFilePlaces } from "@/components/files/file-places"
import { useColumnWidth } from "@/hooks/use-column-width"
import { useFocusTrail } from "@/hooks/use-focus-return"
import { usePoll } from "@/hooks/use-poll"
import { useAuth, useReadSession } from "@/hooks/use-auth"
import { useConfirm } from "@/components/confirm-dialog"
import { ChoiceList, ChoiceListSkeleton, ChoiceRow } from "@/components/choice-row"
import { DialogSubject, Modal } from "@/components/modal"
import { Page } from "@/components/page"
import { PaneSection } from "@/components/panel"
import { PaneBar, type PaneStop } from "@/components/phone-panes"
import { SidePanel } from "@/components/side-panel"
import { VerbMenu, type VerbSpec } from "@/components/verbs"
import { WorkbenchHeader } from "@/components/workbench-header"
import { EmptyState, ErrorState } from "@/components/state"
import { LoadingRows } from "@/components/loading"
import { IconAction, RowActions } from "@/components/icon-action"
import { Button } from "@/components/ui/button"
import { Detail, DetailList } from "@/components/detail-list"
import {
  ROW_NAME,
  stickyTableHeader,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { FileIcon } from "@/components/file-icon"
import { FilesSidebar } from "@/components/files/files-sidebar"
import { useConflicts } from "@/components/files/conflict-dialog"
import { parentOf } from "@/components/files/media"
import {
  cameFrom,
  deletedWhen,
  itemSize,
  keepSentence,
  keptFor,
  keptShort,
  TRASH_ROUTE,
  trashIdentity,
  trashSentence,
  type Restored,
  type TrashItem,
  type TrashListing,
} from "@/components/files/trash"
import { MonoValue } from "@/components/wire/mono-value"

type TrashPane = "places" | "trash" | "details"

const PANES: PaneStop<TrashPane>[] = [
  { key: "places", label: "Places", icon: <Location /> },
  { key: "trash", label: "Trash", icon: <Trash /> },
  { key: "details", label: "Details", icon: <Information /> },
]

/**
 * The columns a narrow list gives up, by the list's own width: where a thing
 * came from is what the Trash is read for, so it is the last to go.
 */
const COLUMN = {
  from: "hidden @lg:table-cell",
  kept: "hidden w-28 @3xl:table-cell",
  size: "hidden w-24 @2xl:table-cell",
} as const

/** A trashed item drawn as the entry it was, so its icon is the one the listing gave it. */
function asEntry(item: TrashItem): FileEntry {
  return {
    name: item.name,
    path: item.originalPath || item.name,
    size: item.size,
    mode: item.mode,
    modeOctal: item.modeOctal,
    isDir: item.isDir,
    isSymlink: item.isSymlink,
    linkTarget: item.linkTarget,
    owner: item.owner,
    group: item.group,
    uid: 0,
    gid: 0,
    modified: item.deletedAt,
  } as FileEntry
}

/** Ticks once a minute, for "2 hours ago" and "kept 29 more days". */
function useMinuteClock() {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 60_000)
    return () => window.clearInterval(id)
  }, [])
  return now
}

// The pane is the rows' own colour, so a line parts them, as in the folder beside
// it. It is drawn inside the row, so the last row is as tall as the others.
const ROW_LINES =
  "*:relative *:not-last:after:pointer-events-none *:not-last:after:absolute *:not-last:after:inset-x-3 *:not-last:after:bottom-0 *:not-last:after:h-px *:not-last:after:bg-hairline"

/**
 * The Trash: what was deleted from the Files page, where it came from, when
 * and by whom, and how long it is still kept, with Restore, Delete
 * permanently and Empty Trash. It is a place in the Files sidebar and in the
 * phone's Places pane, and a page of its own (`/files/trash`, `?item=` for
 * the one shown in the details), drawn in the Files workbench's frame so the
 * places stay beside it.
 */
export function TrashView() {
  const router = useRouter()
  const params = useSearchParams()
  const { can } = useAuth()
  const session = useReadSession()
  const canWrite = can("file.write")
  const canDestruct = can("destructive")
  const conflicts = useConflicts()
  const now = useMinuteClock()
  const [recent] = useViewState<string[]>("files.recent", [])
  const [pane, setPane] = useState<TrashPane>("trash")
  // The two rails need 36.5rem between them. Give up Details, then Places,
  // before a larger text size can leave the listing with no width.
  const [workspace, width] = useColumnWidth("rem")
  const phone = useBelow("lg") || (width > 0 && width < 48)
  const overlay = useBelow("xl") || (width > 0 && width < 60)
  useFocusTrail()
  const [lastId, setLastId] = useState<string | null>(null)
  const [restoreId, setRestoreId] = useState<string | null>(null)
  const [restoring, setRestoring] = useState<string | null>(null)
  const places = useFilePlaces()
  const trash = usePoll<TrashListing>(
    (signal) => get("/files/trash", undefined, signal),
    20_000,
    [],
  )
  const { confirm, dialog } = useConfirm(trash, trash)
  const items = trash.data?.items ?? []
  const chosenId = params.get("item")
  const chosen = items.find((item) => item.id === chosenId) ?? null
  const target = canWrite && items.find((item) => item.id === restoreId && item.originalPath)

  const choose = (item: TrashItem | null) => {
    const next = new URLSearchParams(params.toString())
    if (item) next.set("item", item.id)
    else next.delete("item")
    const query = next.toString()
    router.replace(query ? `/files/trash?${query}` : "/files/trash", { scroll: false })
    setPane("trash")
  }

  const closeDetails = () => {
    // The address names the open item. Details can revisit it without losing the list's place.
    if (chosen) setLastId(chosen.id)
    choose(null)
  }

  const showFolder = (path: string) => router.push(`/files?path=${encodeURIComponent(path)}`)

  const restore = async (item: TrashItem) => {
    if (!canWrite || !item.originalPath || restoring) return
    setRestoring(item.id)
    const run = (conflict?: "replace" | "keep") =>
      post<Restored>("/files/trash/restore", { id: item.id, ...(conflict ? { conflict } : {}) })
    try {
      let restored: Restored
      try {
        restored = await run()
      } catch (err) {
        if (!(err instanceof ApiError && err.status === 409 && err.code === "already_exists"))
          throw err
        setRestoreId(null)
        const answer = await conflicts.ask([item.name], cameFrom(item), "restored")
        if (!answer || answer === "skip") return
        restored = await run(answer)
      }
      if (chosenId === item.id) choose(null)
      notify.success(`Restored ${restored.name}`, {
        description: restored.replaced
          ? `What had its name is in the Trash now.`
          : `Back in ${parentOf(restored.path)}.`,
        action: { label: "Show", onClick: () => showFolder(parentOf(restored.path)) },
      })
    } catch (err) {
      notify.error(`Could not restore ${item.name}`, err)
    } finally {
      setRestoring(null)
      setRestoreId(null)
      trash.refresh()
    }
  }

  const deleteForGood = (item: TrashItem) =>
    confirm({
      title: "Delete permanently",
      confirmLabel: "Delete permanently",
      subject: {
        mark: <FileIcon entry={asEntry(item)} className="size-6" />,
        name: <span className="wrap-anywhere whitespace-normal">{item.name}</span>,
        facts: <span className="font-id wrap-anywhere">{item.originalPath || item.folder}</span>,
      },
      description: (
        <p>
          It is deleted permanently{item.isDir ? ", along with everything inside it" : ""}, and
          cannot be restored.
        </p>
      ),
      action: async () => {
        await del("/files/trash/item", { query: { id: item.id } })
        if (chosenId === item.id) choose(null)
        trash.refresh()
        notify.success(`Deleted ${item.name} permanently`)
        return "reported" as const
      },
    })

  const empty = () => {
    // Even a just-remembered answer can predate a delete in another tab.
    const opened = trash.asked
    trash.refresh()
    const original = new Set(items.map((item) => item.id))
    confirm((current) => {
      const listed = current.data
      const waiting = current.loading || current.asked === opened
      const added = listed?.items.filter((item) => !original.has(item.id)) ?? []
      return {
        title: "Empty Trash",
        confirmLabel: "Empty Trash",
        held: waiting || !!current.error || !listed?.items.length,
        comesTo: listed && trashIdentity(listed.items),
        description:
          current.error || !listed ? (
            "The Trash could not be read. Cancel and refresh the list."
          ) : listed.items.length ? (
            <>
              <p>
                Everything in the Trash, {trashSentence(listed)}, is deleted permanently. This
                cannot be undone.
              </p>
              {waiting && <p role="status">Checking the items in the Trash…</p>}
              {added.length > 0 && (
                <>
                  <p>Added since you opened this confirmation</p>
                  <ul className="space-y-1 font-id text-hint wrap-anywhere">
                    {added.map((item) => (
                      <li key={item.id}>{item.originalPath || item.name}</li>
                    ))}
                  </ul>
                </>
              )}
            </>
          ) : (
            "The Trash is empty."
          ),
        action: async () => {
          if (!listed?.items.length) return
          const count = listed.items.length
          try {
            const latest = await writes.inTurn(
              [TRASH_ROUTE],
              (signal) => get<TrashListing>(TRASH_ROUTE, undefined, signal),
              { session, mark: answers.mark },
            )
            if (trashIdentity(listed.items) !== trashIdentity(latest.items)) {
              throw new Error("The items changed. Review the list before emptying the Trash.")
            }
            const { removed } = await del<{ removed: number }>(TRASH_ROUTE, {
              body: { expectedIds: listed.items.map((item) => item.id) },
              signal: session,
            })
            if (removed < count) {
              notify.warning(`Deleted ${plural(removed, "item")} permanently`, {
                description: "Fewer items were removed than were listed. Check what remains.",
              })
            } else {
              choose(null)
              notify.success("Emptied the Trash")
            }
          } catch (err) {
            // A partial failure or a changed listing needs a new confirmation.
            notify.error("Could not empty the Trash", err)
          } finally {
            trash.refresh()
          }
          return "reported" as const
        },
      }
    })
  }

  const verbs: VerbSpec[] = [
    {
      key: "refresh",
      label: "Refresh",
      icon: RefreshClockwise,
      run: trash.refresh,
    },
  ]
  if (canDestruct && items.length > 0)
    verbs.push({
      key: "empty",
      label: "Empty Trash",
      icon: Trash,
      danger: true,
      disabled: !!restoring,
      run: empty,
    })

  const details = (
    <TrashDetails
      item={chosen}
      now={now}
      keepDays={trash.data?.keepDays}
      onShowFolder={showFolder}
    />
  )
  const actions = (
    <>
      {chosen && canDestruct && (
        <Button
          size="sm"
          variant="danger"
          className="mr-auto"
          disabled={!!restoring}
          onClick={() => deleteForGood(chosen)}
        >
          Delete permanently
        </Button>
      )}
      {overlay && (
        <Button size="sm" variant="outline" disabled={!!restoring} onClick={closeDetails}>
          Done
        </Button>
      )}
      {chosen && canWrite && chosen.originalPath && (
        <Button
          size="sm"
          disabled={!!restoring}
          pending={restoring === chosen.id}
          onClick={() => void restore(chosen)}
        >
          Restore
        </Button>
      )}
    </>
  )

  return (
    <Page fill="workspace" data-files-workspace>
      <div ref={workspace} className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-card">
        <WorkbenchHeader
          back={{ label: "Back to Files", href: "/files" }}
          mark={<Trash aria-hidden className="size-5 text-muted-foreground" />}
          heading="Trash"
          name="Trash"
          subline={
            <span data-testid="trash-summary" className="min-h-4 wrap-anywhere">
              {trash.data && trashSentence(trash.data)}
              {trash.data && items.length > 0 && `, each ${keepSentence(trash.data.keepDays)}`}
            </span>
          }
          menu={
            phone ? (
              <VerbMenu label="Trash actions" verbs={verbs} />
            ) : (
              verbs.map((verb) => (
                <Button
                  key={verb.key}
                  size="sm"
                  variant={verb.danger ? "danger" : "outline"}
                  disabled={verb.disabled}
                  onClick={verb.run}
                >
                  <verb.icon className="size-3.5" />
                  {verb.label}
                </Button>
              ))
            )
          }
        />

        <div className="flex min-h-0 min-w-0 flex-1">
          <div
            className={cn(
              "flex min-h-0 shrink-0 border-hairline",
              phone ? "flex-1" : "w-66 border-r",
              phone && pane !== "places" && "hidden",
            )}
          >
            <FilesSidebar
              places={places.data}
              path=""
              recent={recent}
              canWrite={false}
              trashActive
              onNavigate={showFolder}
              onBookmarksChange={() => {}}
              onDropPaths={() => {}}
              onDropFiles={() => {}}
            />
          </div>

          <div
            className={cn(
              "@container relative flex min-h-0 min-w-0 flex-1 flex-col",
              phone && pane === "places" && "hidden",
            )}
          >
            {trash.error && !trash.data ? (
              <ErrorState
                error={trash.error}
                onRetry={trash.refresh}
                what="the Trash"
                className="m-3"
              />
            ) : !trash.data && phone ? (
              <ChoiceListSkeleton
                rows={6}
                lines={2}
                className={cn("space-y-0 overflow-hidden p-3", ROW_LINES)}
              />
            ) : !trash.data ? (
              <LoadingRows rows={6} className="p-3" />
            ) : items.length === 0 ? (
              <EmptyState
                icon={Trash}
                title="The Trash is empty"
                description={`What you delete in Files comes here, ${keepSentence(trash.data.keepDays)}.`}
                action={
                  <Button size="sm" variant="outline" asChild>
                    <Link href="/files">
                      <FolderOpen className="size-3.5" />
                      Files
                    </Link>
                  </Button>
                }
                className="m-3 flex-1"
              />
            ) : phone ? (
              <ChoiceList
                aria-label="Trash"
                className={cn("min-h-0 flex-1 space-y-0 overflow-auto p-3", ROW_LINES)}
              >
                {items.map((item) => (
                  <ChoiceRow
                    key={item.id}
                    className="py-1.5 @max-3xs/choice:compact-toolbar phone-screen:py-1.5"
                    leading={<FileIcon entry={asEntry(item)} className="size-5" />}
                    title={item.name}
                    verb={item.name}
                    description={deletedWhen(item, now)}
                    onSelect={() => choose(item)}
                    actions={
                      <span className="flex items-center gap-1">
                        {canWrite && item.originalPath && (
                          <Button
                            variant="outline"
                            size="sm"
                            className="h-11"
                            aria-label={`Restore ${item.name}`}
                            disabled={!!restoring}
                            pending={restoring === item.id}
                            onClick={(event) => {
                              event.currentTarget.focus({ preventScroll: true })
                              setRestoreId(item.id)
                            }}
                          >
                            Restore
                          </Button>
                        )}
                        <IconAction
                          label={`Details for ${item.name}`}
                          className="size-11"
                          onClick={() => choose(item)}
                        >
                          <MoreHorizontal />
                        </IconAction>
                      </span>
                    }
                  />
                ))}
              </ChoiceList>
            ) : (
              <Table aria-label="Trash" className="table-fixed" containerClassName="min-h-0 flex-1">
                <TableHeader className={stickyTableHeader}>
                  <TableRow>
                    <TableHead>Name</TableHead>
                    <TableHead className={COLUMN.from}>From</TableHead>
                    <TableHead className="w-32 @lg:w-48">Deleted</TableHead>
                    <TableHead className={COLUMN.kept}>Kept</TableHead>
                    <TableHead className={cn(COLUMN.size, "text-right")}>Size</TableHead>
                    <TableHead className="w-24 pointer-coarse:w-28" label="Actions" />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {items.map((item) => (
                    <TrashRow
                      key={item.id}
                      item={item}
                      now={now}
                      active={item.id === chosenId}
                      canWrite={canWrite}
                      canDestruct={canDestruct}
                      restoring={restoring}
                      onChoose={() => choose(item)}
                      onRestore={() => void restore(item)}
                      onDelete={() => deleteForGood(item)}
                    />
                  ))}
                </TableBody>
              </Table>
            )}
          </div>

          {overlay ? (
            <SidePanel
              open={!!chosen || pane === "details"}
              onOpenChange={(open) => !open && !restoring && closeDetails()}
              size="sm"
              title="Trash details"
              initialFocus="body"
              bodyClassName="p-0"
              footer={actions}
            >
              {details}
            </SidePanel>
          ) : (
            <div className="flex w-80 shrink-0 flex-col border-l border-hairline">
              {details}
              {chosen && (canDestruct || (canWrite && chosen.originalPath)) && (
                <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 p-3">
                  {actions}
                </div>
              )}
            </div>
          )}
        </div>
        {phone && (
          <PaneBar
            until="measured"
            label="Trash"
            stops={PANES}
            active={pane}
            onPick={(next) => {
              const last = next === "details" && items.find((item) => item.id === lastId)
              if (last) choose(last)
              else setPane(next)
            }}
          />
        )}
      </div>
      {target && (
        <Modal
          open
          size="sm"
          title="Restore to original location?"
          onOpenChange={(open) => !open && !restoring && setRestoreId(null)}
          footer={
            <>
              <Button variant="outline" disabled={!!restoring} onClick={() => setRestoreId(null)}>
                Cancel
              </Button>
              <Button pending={!!restoring} onClick={() => void restore(target)}>
                Restore
              </Button>
            </>
          }
        >
          <DialogSubject
            mark={<FileIcon entry={asEntry(target)} className="size-6 shrink-0" />}
            name={target.name}
            facts={<MonoValue value={target.originalPath} />}
          />
        </Modal>
      )}
      {dialog}
      {conflicts.dialog}
    </Page>
  )
}

function TrashRow({
  item,
  now,
  active,
  canWrite,
  canDestruct,
  restoring,
  onChoose,
  onRestore,
  onDelete,
}: {
  item: TrashItem
  now: number
  active: boolean
  canWrite: boolean
  canDestruct: boolean
  restoring: string | null
  onChoose: () => void
  onRestore: () => void
  onDelete: () => void
}) {
  return (
    <TableRow
      data-trash-item={item.id}
      data-state={active ? "selected" : undefined}
      className="group/row h-11 [&>td]:py-0"
      onActivate={onChoose}
    >
      <TableCell>
        <button
          {...ROW_NAME}
          type="button"
          title={item.originalPath || item.name}
          aria-current={active || undefined}
          onClick={onChoose}
          className="flex w-full min-w-0 items-center gap-2.5 rounded-sm text-left focus-ring"
        >
          <FileIcon entry={asEntry(item)} className="size-5 shrink-0" />
          <span className="min-w-0 truncate text-body">{item.name}</span>
        </button>
      </TableCell>
      <TableCell className={COLUMN.from}>
        <span
          dir="rtl"
          className="block truncate text-left font-id text-xs text-muted-foreground"
          title={cameFrom(item)}
        >
          <bdi dir="ltr">{cameFrom(item)}</bdi>
        </span>
      </TableCell>
      <TableCell className="truncate text-xs text-muted-foreground" title={deletedWhen(item, now)}>
        {deletedWhen(item, now)}
      </TableCell>
      <TableCell className={cn(COLUMN.kept, "text-xs whitespace-nowrap text-muted-foreground")}>
        {keptShort(item, now)}
      </TableCell>
      <TableCell
        className={cn(COLUMN.size, "numeric truncate text-right text-xs text-muted-foreground")}
      >
        {itemSize(item)}
      </TableCell>
      <TableCell className="px-2">
        <RowActions revealGroup="row" className="justify-end pointer-coarse:gap-1">
          {canWrite && item.originalPath && (
            <IconAction
              label={`Restore ${item.name}`}
              tooltip="Restore"
              disabled={!!restoring}
              pending={restoring === item.id}
              onClick={(event) => {
                event.currentTarget.focus({ preventScroll: true })
                onRestore()
              }}
            >
              <RotateCounterClockwise />
            </IconAction>
          )}
          {canDestruct && (
            <IconAction
              label={`Delete ${item.name} permanently`}
              tooltip="Delete permanently"
              className="text-destructive"
              disabled={!!restoring}
              onClick={onDelete}
            >
              <Trash />
            </IconAction>
          )}
        </RowActions>
      </TableCell>
    </TableRow>
  )
}

function TrashDetails({
  item,
  now,
  keepDays,
  onShowFolder,
}: {
  item: TrashItem | null
  now: number
  keepDays: number | undefined
  onShowFolder: (path: string) => void
}) {
  if (!item) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center">
        <Trash aria-hidden className="size-8 text-faint" />
        <p className="text-body text-muted-foreground">
          Pick something to see where it came from. Everything here is {keepSentence(keepDays)}.
        </p>
      </div>
    )
  }
  return (
    <div
      role="region"
      className="flex min-h-0 min-w-0 flex-1 flex-col wrap-anywhere xl:overflow-auto"
      aria-label={`${item.name} in the Trash`}
    >
      <div className="flex flex-col items-center gap-3 px-4 py-6">
        <FileIcon entry={asEntry(item)} className="size-14" />
        <p className="max-w-full text-center text-body font-medium">{item.name}</p>
        <p className="text-center text-xs text-muted-foreground">
          Deleted {deletedWhen(item, now)}, {keptFor(item, now)}
        </p>
      </div>
      <PaneSection title="Details">
        <DetailList size="body" className="gap-y-2.5">
          <Detail label="From" mono>
            {item.originalPath ? (
              <button
                type="button"
                className="text-left wrap-anywhere focus-ring hover:underline"
                onClick={() => onShowFolder(cameFrom(item))}
              >
                {item.originalPath}
              </button>
            ) : (
              "not recorded"
            )}
          </Detail>
          <Detail label="Kind">
            {item.isSymlink ? `Link to ${item.linkTarget ?? "?"}` : item.isDir ? "Folder" : "File"}
          </Detail>
          <Detail label="Size">{itemSize(item)}</Detail>
          <Detail label="Owner">
            {item.owner}:{item.group}
          </Detail>
          <Detail label="Mode" mono>
            {item.modeOctal}
          </Detail>
          {item.replaced && <Detail label="Why">Replaced by a move, a copy or a restore</Detail>}
          <Detail label="Held in" mono>
            {item.folder}
          </Detail>
        </DetailList>
      </PaneSection>
    </div>
  )
}
