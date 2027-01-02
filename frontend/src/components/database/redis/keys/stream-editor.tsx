"use client"

import { useState } from "react"
import { Copy, Eye, Minus, Plus, Trash } from "@/components/icons"
import { useConfirm } from "@/components/confirm-dialog"
import { asListed } from "@/lib/current-row"
import { errorMessage } from "@/lib/api"
import { copyText } from "@/lib/clipboard"
import { duration, grouped, plural, timestamp } from "@/lib/format"
import { notify } from "@/lib/toast"
import { usePoll } from "@/hooks/use-poll"
import { cn } from "@/lib/utils"
import { Segments } from "@/components/segments"
import { Disclosure, Field, FormFact, FormNote } from "@/components/form"
import { IconAction, RowActions } from "@/components/icon-action"
import { Modal } from "@/components/modal"
import { Detail, DetailList } from "@/components/detail-list"
import { Fact, FactLine } from "@/components/fact-line"
import { ErrorState, EmptyNote, EmptyState } from "@/components/state"
import { LoadingRows } from "@/components/loading"
import { ViewTabs } from "@/components/tabs"
import { ChipCount, FilterChip } from "@/components/chips"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { VerbActions, type Verb } from "@/components/verbs"
import { EngineMark } from "@/components/database/kit"
import {
  redisAck,
  redisClaim,
  redisDelete,
  redisGroupRemove,
  redisGroupSet,
  redisStream,
  redisStreamPending,
  redisTrim,
  redisWrite,
} from "@/components/database/redis/api"
import { bytesId, bytesLabel } from "@/components/database/redis/bytes"
import { EditorStrip } from "@/components/database/redis/keys/editor-parts"
import type { KeyEditorProps } from "@/components/database/redis/keys/key-pane"
import { MemberDialog } from "@/components/database/redis/keys/member-dialog"
import { MemberTable, type MemberColumn } from "@/components/database/redis/keys/member-table"
import { useMembers } from "@/components/database/redis/keys/members"

import { entryMoment, localMoment } from "@/components/database/redis/ttl"
import type { RedisBytes, RedisRow, RedisStreamGroup } from "@/components/database/redis/types"

type View = "entries" | "groups"

type EntryDraft = { id: string; pairs: { field: string; value: string }[] }

const NEW_ENTRY: EntryDraft = { id: "*", pairs: [{ field: "", value: "" }] }

/**
 * A stream: the entries in it, and the consumer groups reading them.
 *
 * An entry is its id and its pairs, in the order they were written; it is
 * added and removed, never edited, because a stream is a log. Groups are the
 * other half of one: where each has read to, what it was handed and has not
 * acknowledged, and which consumers hold it.
 */
export function StreamEditor(props: KeyEditorProps) {
  const { redis, name, epoch } = props
  const [view, setView] = useState<View>("entries")
  const info = usePoll(
    (signal) => redisStream(redis.target, name, signal),
    view === "groups" ? 10_000 : 0,
    [redis.target.id, redis.target.db, bytesId(name), epoch],
  )
  const tabs = (
    <ViewTabs
      mode="buttons"
      label="What of the stream is shown"
      className="self-stretch"
      value={view}
      onValueChange={setView}
      views={[
        { key: "entries", label: "Entries" },
        {
          key: "groups",
          label: (
            <>
              Consumer groups
              {info.data && <ChipCount>{info.data.groups.length.toLocaleString()}</ChipCount>}
            </>
          ),
        },
      ]}
    />
  )
  return view === "entries" ? (
    <Entries {...props} tabs={tabs} onStream={info.refresh} />
  ) : (
    <Groups {...props} tabs={tabs} info={info} />
  )
}

function Entries({
  redis,
  name,
  meta,
  epoch,
  onChanged,
  confirm,
  tabs,
  onStream,
}: KeyEditorProps & { tabs: React.ReactNode; onStream: () => void }) {
  const { target, db, engine, canWrite, canDestroy } = redis
  const [order, setOrder] = useState<"asc" | "desc">("desc")
  const members = useMembers(target, name, { order }, epoch)
  const rows = members.state?.rows ?? []

  const [draft, setDraft] = useState<EntryDraft | null>(null)
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [refused, setRefused] = useState("")
  const [shown, setShown] = useState<RedisRow | null>(null)
  const [trimming, setTrimming] = useState(false)

  const pairs = draft?.pairs.filter((pair) => pair.field !== "" || pair.value !== "") ?? []

  const add = async () => {
    if (!draft || pairs.length === 0) return
    setBusy(true)
    setRefused("")
    try {
      const answer = await redisWrite(target, {
        key: name,
        type: "stream",
        id: draft.id.trim() || "*",
        entries: pairs.map((pair) => [pair.field, pair.value]),
      })
      notify.success(`Entry ${answer.id ?? ""} added`)
      setOpen(false)
      setDraft(null)
      members.reload()
      onStream()
      onChanged()
    } catch (err) {
      setRefused(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  const remove = (row: RedisRow) =>
    confirm({
      title: "Delete entry",
      subject: {
        mark: <EngineMark engine={engine} size="sm" />,
        name: <span className="font-id">{row.id}</span>,
        facts: (
          <>
            <FormFact label="Of" mono>
              {bytesLabel(name)}
            </FormFact>
            <FormFact label="In">db{db}</FormFact>
          </>
        ),
      },
      description:
        "The entry is removed from the stream. A group that was handed it and has not acknowledged it keeps a pending id with nothing behind it.",
      confirmLabel: "Delete entry",
      action: async () => {
        await redisDelete(target, { key: name, type: "stream", members: [row.id ?? ""] })
        members.patch((held) => ({
          rows: held.rows.filter((other) => other.id !== row.id),
          length: Math.max(held.length - 1, 0),
        }))
      },
      onDone: () => {
        onStream()
        onChanged()
      },
    })

  const columns: MemberColumn<RedisRow>[] = [
    {
      id: "id",
      label: "Entry",
      width: "11.5rem",
      cell: (row) => <span className="truncate">{row.id}</span>,
    },
    {
      id: "at",
      label: "Added",
      // The whole moment, seconds and AM or PM included.
      width: "12rem",
      lead: true,
      cell: (row) => {
        const at = entryMoment(row.id ?? "")
        return (
          <span className="truncate font-sans text-muted-foreground">
            {at ? timestamp(at.toISOString()) : "—"}
          </span>
        )
      },
    },
    {
      id: "fields",
      label: "Fields",
      width: "minmax(10rem,1fr)",
      cell: (row) => (
        <span className="flex min-w-0 items-center gap-3 overflow-hidden">
          {(row.fields ?? []).map(([field, value], index) => (
            <span key={index} className="flex min-w-0 shrink-0 items-center">
              <span className="text-muted-foreground">{bytesLabel(field)}</span>
              <span className="text-faint">=</span>
              <span className="max-w-64 truncate">{bytesLabel(value)}</span>
            </span>
          ))}
        </span>
      ),
    },
  ]

  return (
    <>
      <EditorStrip className="py-0">
        {tabs}
        <Segments
          label="Order of the entries"
          size="inline"
          value={order}
          onChange={setOrder}
          options={[
            { value: "desc", label: "Newest first" },
            { value: "asc", label: "Oldest first" },
          ]}
        />
        {/* One group, so the commands wrap together and stay on the right edge. */}
        <div className="ml-auto flex items-center gap-2 py-1.5">
          {canDestroy && (
            <Button size="xs" variant="ghost" onClick={() => setTrimming(true)}>
              Trim…
            </Button>
          )}
          {canWrite && (
            <Button
              size="xs"
              variant="outline"
              onClick={() => {
                setDraft(draft ?? NEW_ENTRY)
                setRefused("")
                setOpen(true)
              }}
            >
              <Plus />
              Add entry
            </Button>
          )}
        </div>
      </EditorStrip>
      <MemberTable
        label={`Entries of ${bytesLabel(name)}`}
        columns={columns}
        rows={rows}
        rowId={(row) => row.id ?? ""}
        paged={members}
        total={members.state?.length ?? meta.length}
        noun="entry"
        nouns="entries"
        empty={<EmptyNote>The stream holds no entries.</EmptyNote>}
        actionsWidth="5rem"
        // An id, a time and the pairs: three columns need more room than two.
        fits={688}
        actions={(row) => {
          const label = `entry ${row.id}`
          const verbs: Verb[] = [
            {
              key: "read",
              label: `Read ${label}`,
              short: "Read",
              icon: Eye,
              run: () => setShown(row),
            },
            {
              key: "copy",
              label: `Copy ${label} as JSON`,
              short: "Copy as JSON",
              icon: Copy,
              run: () => void copyText(entryJson(row), "Entry copied"),
            },
          ]
          if (canDestroy) {
            verbs.push({
              key: "delete",
              label: `Delete ${label}`,
              short: "Delete",
              danger: true,
              icon: Trash,
              run: () => remove(row),
            })
          }
          return { label, verbs }
        }}
      />

      <Modal
        open={shown !== null}
        onOpenChange={(next) => !next && setShown(null)}
        title={<span className="font-id text-body">{shown?.id}</span>}
        description="One entry of the stream, with every field in full."
        size="lg"
        initialFocus="body"
      >
        <DetailList className="font-id">
          {(shown?.fields ?? []).map(([field, value], index) => (
            <Detail
              key={index}
              label={bytesLabel(field)}
              className="wrap-anywhere whitespace-pre-wrap"
            >
              {bytesLabel(value)}
            </Detail>
          ))}
        </DetailList>
      </Modal>

      {draft && (
        <MemberDialog
          open={open}
          onOpenChange={setOpen}
          onCancel={() => {
            setOpen(false)
            setDraft(null)
          }}
          title="Add entry"
          name={name}
          type="stream"
          db={db}
          command="Add entry"
          onSubmit={add}
          busy={busy}
          error={refused}
          disabled={pairs.length === 0}
          size="lg"
        >
          <Field
            label="Entry id"
            htmlFor="redis-stream-id"
            hint="* lets the server give it the time it arrives. An id of your own must be later than the last one."
          >
            <Input
              id="redis-stream-id"
              value={draft.id}
              spellCheck={false}
              autoComplete="off"
              className="font-id"
              onChange={(event) => setDraft({ ...draft, id: event.target.value })}
            />
          </Field>
          <div role="group" aria-labelledby="redis-stream-pairs" className="space-y-1.5">
            <p id="redis-stream-pairs" className="text-body font-medium">
              Fields
            </p>
            {draft.pairs.map((pair, index) => (
              <div key={index} className="flex items-center gap-1.5">
                <Input
                  aria-label={`Field ${index + 1} name`}
                  placeholder="field"
                  value={pair.field}
                  spellCheck={false}
                  autoComplete="off"
                  className="font-id sm:w-2/5"
                  onChange={(event) =>
                    setDraft({
                      ...draft,
                      pairs: draft.pairs.map((other, at) =>
                        at === index ? { ...other, field: event.target.value } : other,
                      ),
                    })
                  }
                />
                <Input
                  aria-label={`Field ${index + 1} value`}
                  placeholder="value"
                  value={pair.value}
                  spellCheck={false}
                  autoComplete="off"
                  className="font-id"
                  onChange={(event) =>
                    setDraft({
                      ...draft,
                      pairs: draft.pairs.map((other, at) =>
                        at === index ? { ...other, value: event.target.value } : other,
                      ),
                    })
                  }
                />
                <IconAction
                  label={`Remove field ${index + 1}`}
                  disabled={draft.pairs.length === 1}
                  onClick={() =>
                    setDraft({ ...draft, pairs: draft.pairs.filter((_, at) => at !== index) })
                  }
                >
                  <Minus />
                </IconAction>
              </div>
            ))}
            <Button
              type="button"
              size="xs"
              variant="ghost"
              onClick={() =>
                setDraft({ ...draft, pairs: [...draft.pairs, { field: "", value: "" }] })
              }
            >
              <Plus />
              Another field
            </Button>
          </div>
        </MemberDialog>
      )}

      {trimming && (
        <TrimDialog
          redis={redis}
          name={name}
          length={members.state?.length ?? meta.length}
          onOpenChange={setTrimming}
          onTrimmed={() => {
            members.reload()
            onStream()
            onChanged()
          }}
        />
      )}
    </>
  )
}

function entryJson(row: RedisRow): string {
  return JSON.stringify(
    {
      id: row.id,
      fields: Object.fromEntries(
        (row.fields ?? []).map(([field, value]) => [bytesLabel(field), bytesLabel(value)]),
      ),
    },
    null,
    2,
  )
}

type TrimBy = "count" | "id" | "time"

/**
 * Drop the old end of a stream: keep the newest so many entries, or remove
 * everything before an entry — named by its id, or by the moment an id of
 * that time would have been given.
 */
function TrimDialog({
  redis,
  name,
  length,
  onOpenChange,
  onTrimmed,
}: {
  redis: KeyEditorProps["redis"]
  name: RedisBytes
  length: number
  onOpenChange: (open: boolean) => void
  onTrimmed: () => void
}) {
  const [by, setBy] = useState<TrimBy>("count")
  const [keep, setKeep] = useState("")
  const [before, setBefore] = useState("")
  const [moment, setMoment] = useState("")
  const [busy, setBusy] = useState(false)
  const [refused, setRefused] = useState("")
  const counted = /^\d+$/.test(keep.trim())
  const going = counted ? Math.max(length - Number(keep), 0) : 0
  // An entry id is a time in milliseconds, then a sequence number within it.
  const id = before.trim()
  const named = /^\d+(-\d+)?$/.test(id)
  const at = moment ? new Date(moment).getTime() : Number.NaN
  const valid =
    by === "count" ? counted && going > 0 : by === "id" ? named : Number.isFinite(at) && at > 0
  const run = async () => {
    setBusy(true)
    setRefused("")
    try {
      const answer = await redisTrim(
        redis.target,
        by === "count"
          ? { key: name, maxLen: Number(keep) }
          : { key: name, minId: by === "id" ? id : String(at) },
      )
      notify.success(`${plural(answer.removed, "entry", "entries")} removed`)
      onOpenChange(false)
      onTrimmed()
    } catch (err) {
      setRefused(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }
  return (
    <MemberDialog
      open
      onOpenChange={onOpenChange}
      onCancel={() => onOpenChange(false)}
      title="Trim stream"
      name={name}
      type="stream"
      db={redis.db}
      command={
        by === "count" && going > 0
          ? `Remove ${plural(going, "entry", "entries")}`
          : "Remove the older entries"
      }
      onSubmit={run}
      busy={busy}
      error={refused}
      disabled={!valid}
    >
      <Field label="What is removed">
        <Segments
          label="How the stream is trimmed"
          fill
          value={by}
          onChange={(next) => {
            setBy(next)
            setRefused("")
          }}
          options={[
            { value: "count", label: "All but the newest" },
            { value: "id", label: "Before an entry" },
            { value: "time", label: "Before a time" },
          ]}
        />
      </Field>
      {by === "count" ? (
        <Field
          label="Entries to keep"
          htmlFor="redis-stream-keep"
          hint={`The stream holds ${length.toLocaleString()}. The newest are kept and the oldest removed, for good.`}
        >
          <Input
            id="redis-stream-keep"
            inputMode="numeric"
            value={keep}
            className="font-id"
            onChange={(event) => setKeep(event.target.value)}
          />
        </Field>
      ) : by === "id" ? (
        <Field
          label="Entry id"
          htmlFor="redis-stream-before"
          hint="Every entry with a lower id is removed, for good. This one and the ones after it stay."
          error={
            id && !named ? "An entry id is a number, or two with a dash: 1727800000000-0." : ""
          }
        >
          <Input
            id="redis-stream-before"
            value={before}
            spellCheck={false}
            autoComplete="off"
            placeholder="1727800000000-0"
            className="font-id"
            onChange={(event) => setBefore(event.target.value)}
          />
        </Field>
      ) : (
        <Field
          label="Date and time"
          htmlFor="redis-stream-before-time"
          hint="Every entry added before this moment is removed, for good. An entry whose id was chosen by hand is judged by that id."
        >
          <Input
            id="redis-stream-before-time"
            type="datetime-local"
            value={moment}
            max={localMoment(new Date())}
            onChange={(event) => setMoment(event.target.value)}
          />
        </Field>
      )}
    </MemberDialog>
  )
}

function Groups({
  redis,
  name,
  tabs,
  info,
}: Omit<KeyEditorProps, "confirm"> & {
  tabs: React.ReactNode
  info: ReturnType<typeof usePoll<Awaited<ReturnType<typeof redisStream>>>>
}) {
  const { target, db, engine, canWrite, canDestroy } = redis
  const [creating, setCreating] = useState(false)
  const [moving, setMoving] = useState<RedisStreamGroup | null>(null)
  const stream = info.data
  const { confirm, dialog } = useConfirm(info, stream?.groups)

  const subject = (label: React.ReactNode) => ({
    mark: <EngineMark engine={engine} size="sm" />,
    name: <span className="font-id">{label}</span>,
    facts: (
      <>
        <FormFact label="Of" mono>
          {bytesLabel(name)}
        </FormFact>
        <FormFact label="In">db{db}</FormFact>
      </>
    ),
  })

  const destroy = (row: RedisStreamGroup) =>
    confirm((groups) => {
      const group = asListed(groups, row, (one) => bytesLabel(one.name))
      return {
        title: "Destroy group",
        subject: subject(bytesLabel(group.name)),
        description: `The group, its ${plural(group.consumers.length, "consumer")} and its record of ${plural(group.pending, "pending entry", "pending entries")} are removed. The stream's entries stay.`,
        confirmLabel: "Destroy group",
        action: async () => {
          // No `consumer`: that is what makes this the whole group.
          await redisGroupRemove(target, { key: name, group: group.name })
        },
        onDone: info.refresh,
      }
    })

  const dropConsumer = (group: RedisStreamGroup, consumer: RedisBytes) =>
    confirm((groups) => {
      const { consumers } = asListed(groups, group, (one) => bytesLabel(one.name))
      const pending =
        consumers.find((one) => bytesLabel(one.name) === bytesLabel(consumer))?.pending ?? 0
      return {
        title: "Remove consumer",
        subject: subject(bytesLabel(consumer) || "(empty name)"),
        description: `The consumer is removed from ${bytesLabel(group.name)}, with the ${plural(pending, "entry", "entries")} it was handed and has not acknowledged. The group stays.`,
        confirmLabel: "Remove consumer",
        action: async () => {
          // `consumer` is always sent here, even when its name is empty: that
          // is what keeps this from destroying the group.
          await redisGroupRemove(target, { key: name, group: group.name, consumer })
        },
        onDone: info.refresh,
      }
    })

  return (
    <>
      {dialog}
      <EditorStrip className="py-0">
        {tabs}
        <span className="min-w-0 flex-1" />
        {canWrite && stream && stream.groups.length > 0 && (
          <Button size="xs" variant="outline" onClick={() => setCreating(true)}>
            <Plus />
            New group
          </Button>
        )}
      </EditorStrip>
      <div className="min-h-0 flex-1 overflow-auto">
        {info.error && !stream ? (
          <ErrorState retryable error={info.error} onRetry={info.refresh} className="m-3" />
        ) : !stream ? (
          <LoadingRows rows={4} className="p-3" />
        ) : (
          <div className="space-y-5 p-3">
            <p className="min-w-0 text-body text-muted-foreground">
              <FactLine>
                <Fact>
                  <span className="numeric text-foreground">
                    {plural(stream.length, "entry", "entries")}
                  </span>
                </Fact>
                {stream.entriesAdded !== undefined && (
                  <Fact>
                    <span className="numeric text-foreground">{grouped(stream.entriesAdded)}</span>{" "}
                    ever added
                  </Fact>
                )}
                <Fact title="First and last entry">
                  <span className="font-id text-foreground">{stream.firstId ?? "—"}</span> to{" "}
                  <span className="font-id text-foreground">{stream.lastId ?? "—"}</span>
                </Fact>
              </FactLine>
            </p>
            {stream.groups.length === 0 ? (
              <EmptyState
                title="No consumer group reads this stream"
                description="A group hands each entry to one of its consumers and remembers which were acknowledged."
                action={
                  canWrite && (
                    <Button size="sm" onClick={() => setCreating(true)}>
                      <Plus />
                      New group
                    </Button>
                  )
                }
              />
            ) : (
              stream.groups.map((group) => {
                const label = bytesLabel(group.name)
                const verbs: Verb[] = [
                  ...(canWrite
                    ? [
                        {
                          key: "move",
                          label: "Move its position…",
                          icon: Plus,
                          run: () => setMoving(group),
                        },
                      ]
                    : []),
                  ...(canDestroy
                    ? [
                        {
                          key: "destroy",
                          label: "Destroy group",
                          icon: Trash,
                          danger: true,
                          run: () => destroy(group),
                        },
                      ]
                    : []),
                ]
                return (
                  <section key={bytesId(group.name)} className="space-y-2">
                    <div className="flex min-w-0 items-center gap-2 pb-1.5">
                      <h3 className="min-w-0 truncate font-id text-body font-medium">{label}</h3>
                      <span className="min-w-0 flex-1" />
                      {verbs.length > 0 && (
                        <VerbActions verbs={verbs} menuLabel={`Actions for group ${label}`} />
                      )}
                    </div>
                    <p className="min-w-0 text-body text-muted-foreground">
                      <FactLine>
                        <Fact>
                          read up to{" "}
                          <span className="font-id text-foreground">{group.lastDeliveredId}</span>
                        </Fact>
                        <Fact>
                          <span className="numeric text-foreground">{grouped(group.pending)}</span>{" "}
                          pending
                        </Fact>
                        {group.lag !== undefined && (
                          <Fact>
                            <span className="numeric text-foreground">{grouped(group.lag)}</span>{" "}
                            not yet read
                          </Fact>
                        )}
                        <Fact>
                          <span className="numeric text-foreground">
                            {plural(group.consumers.length, "consumer")}
                          </span>
                        </Fact>
                      </FactLine>
                    </p>
                    {group.consumers.length > 0 && (
                      <Table>
                        <TableHeader>
                          <TableRow className="hover:bg-transparent">
                            <TableHead className="h-8 px-2">Consumer</TableHead>
                            <TableHead className="h-8 px-2 text-right">Pending</TableHead>
                            <TableHead className="h-8 px-2 text-right">Idle</TableHead>
                            <TableHead className="h-8 w-10 px-2 pointer-coarse:w-15">
                              <span className="sr-only">Actions</span>
                            </TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {group.consumers.map((consumer) => (
                            <TableRow key={bytesId(consumer.name)} className="group">
                              <TableCell className="px-2 py-1.5 font-id">
                                {bytesLabel(consumer.name) || (
                                  <span className="text-muted-foreground italic">empty name</span>
                                )}
                              </TableCell>
                              <TableCell className="numeric px-2 py-1.5 text-right">
                                {consumer.pending.toLocaleString()}
                              </TableCell>
                              <TableCell className="numeric px-2 py-1.5 text-right text-muted-foreground">
                                {duration(consumer.idleMs / 1000)}
                              </TableCell>
                              <TableCell className="px-2 py-1">
                                {canDestroy && (
                                  <RowActions>
                                    <IconAction
                                      label={`Remove consumer ${bytesLabel(consumer.name)} from ${label}`}
                                      className="size-6 pointer-coarse:size-11"
                                      onClick={() => dropConsumer(group, consumer.name)}
                                    >
                                      <Trash />
                                    </IconAction>
                                  </RowActions>
                                )}
                              </TableCell>
                            </TableRow>
                          ))}
                        </TableBody>
                      </Table>
                    )}
                    {group.pending > 0 && typeof group.name === "string" && (
                      <Disclosure quiet summary="Pending entries" className="px-3">
                        <Pending
                          redis={redis}
                          name={name}
                          group={group.name}
                          consumers={group.consumers.map((consumer) => consumer.name)}
                          onAcked={info.refresh}
                        />
                      </Disclosure>
                    )}
                  </section>
                )
              })
            )}
            {stream.groupsOmitted ? (
              <FormNote>
                {stream.groupsOmitted.toLocaleString()} more groups are not listed here.
              </FormNote>
            ) : null}
          </div>
        )}
      </div>
      {(creating || moving) && (
        <GroupDialog
          redis={redis}
          name={name}
          group={moving ?? undefined}
          onOpenChange={() => {
            setCreating(false)
            setMoving(null)
          }}
          onSaved={info.refresh}
        />
      )}
    </>
  )
}

/**
 * What a group was handed and has not acknowledged. An entry leaves the list
 * two ways: acknowledged, which says its work is done, or claimed, which
 * hands it to another consumer because the one holding it will not finish —
 * one entry at a time, or, where the server can, everything that has been
 * pending longer than a while.
 */
function Pending({
  redis,
  name,
  group,
  consumers,
  onAcked,
}: {
  redis: KeyEditorProps["redis"]
  name: RedisBytes
  group: string
  /** The group's consumers, as the ones an entry can be handed to. */
  consumers: RedisBytes[]
  onAcked: () => void
}) {
  const [claiming, setClaiming] = useState<{ id: string; holder: RedisBytes } | null>(null)
  const [sweeping, setSweeping] = useState(false)
  const pending = usePoll(
    (signal) => redisStreamPending(redis.target, name, { group, count: 200 }, signal),
    0,
    [redis.target.id, redis.target.db, bytesId(name), group],
  )
  const [busy, setBusy] = useState("")
  const ack = async (ids: string[]) => {
    setBusy(ids.length === 1 ? ids[0] : "all")
    try {
      const answer = await redisAck(redis.target, { key: name, group, ids })
      notify.success(`${answer.acknowledged.toLocaleString()} acknowledged`)
      pending.refresh()
      onAcked()
    } catch (err) {
      notify.error("Could not acknowledge", err)
    } finally {
      setBusy("")
    }
  }
  if (pending.error && !pending.data) {
    return <ErrorState retryable error={pending.error} onRetry={pending.refresh} />
  }
  if (!pending.data) return <LoadingRows rows={2} />
  const entries = pending.data.entries
  if (entries.length === 0) return <EmptyNote className="py-3">Nothing is pending.</EmptyNote>
  const sweeps = redis.canWrite && Boolean(redis.server.data?.features.streamAutoClaim)
  return (
    <div className="space-y-2">
      {sweeps && (
        <div className="flex justify-end">
          <Button size="xs" variant="outline" onClick={() => setSweeping(true)}>
            Claim idle entries…
          </Button>
        </div>
      )}
      <Table>
        <TableHeader>
          <TableRow className="hover:bg-transparent">
            <TableHead className="h-8 px-2">Entry</TableHead>
            <TableHead className="h-8 px-2">Held by</TableHead>
            <TableHead className="h-8 px-2 text-right">For</TableHead>
            <TableHead className="h-8 px-2 text-right">Deliveries</TableHead>
            <TableHead className="h-8 px-2">
              <span className="sr-only">Actions</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {entries.map((entry) => (
            <TableRow key={entry.id}>
              <TableCell className="px-2 py-1.5 font-id">{entry.id}</TableCell>
              <TableCell className="px-2 py-1.5 font-id">{bytesLabel(entry.consumer)}</TableCell>
              <TableCell className="numeric px-2 py-1.5 text-right text-muted-foreground">
                {duration(entry.idleMs / 1000)}
              </TableCell>
              <TableCell
                className={cn(
                  "numeric px-2 py-1.5 text-right",
                  entry.deliveries > 1 && "text-warning",
                )}
              >
                {entry.deliveries.toLocaleString()}
              </TableCell>
              <TableCell className="px-2 py-1">
                {redis.canWrite && (
                  <div className="flex items-center justify-end gap-1">
                    <Button
                      size="xs"
                      variant="ghost"
                      disabled={busy !== ""}
                      onClick={() => setClaiming({ id: entry.id, holder: entry.consumer })}
                    >
                      Claim…
                    </Button>
                    <Button
                      size="xs"
                      variant="ghost"
                      pending={busy === entry.id}
                      disabled={busy !== ""}
                      onClick={() => void ack([entry.id])}
                    >
                      Acknowledge
                    </Button>
                  </div>
                )}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {!pending.data.done && (
        <FormNote>The first {entries.length.toLocaleString()} are listed.</FormNote>
      )}
      {sweeping && (
        <SweepDialog
          redis={redis}
          name={name}
          group={group}
          consumers={consumers}
          onOpenChange={setSweeping}
          onClaimed={() => {
            pending.refresh()
            onAcked()
          }}
        />
      )}
      {claiming && (
        <ClaimDialog
          redis={redis}
          name={name}
          group={group}
          entry={claiming.id}
          holder={claiming.holder}
          consumers={consumers}
          onOpenChange={() => setClaiming(null)}
          onClaimed={() => {
            pending.refresh()
            onAcked()
          }}
        />
      )}
    </div>
  )
}

/**
 * Hand a pending entry to another consumer of its group.
 *
 * Only the entry's owner changes: the claim moves ids and reads nothing, so
 * the entry's fields never pass through here, and its count of deliveries is
 * left as it was — it was reassigned, not delivered again.
 */
function ClaimDialog({
  redis,
  name,
  group,
  entry,
  holder,
  consumers,
  onOpenChange,
  onClaimed,
}: {
  redis: KeyEditorProps["redis"]
  name: RedisBytes
  group: string
  entry: string
  holder: RedisBytes
  consumers: RedisBytes[]
  onOpenChange: (open: boolean) => void
  onClaimed: () => void
}) {
  const [to, setTo] = useState("")
  const [busy, setBusy] = useState(false)
  const [refused, setRefused] = useState("")
  const claim = async () => {
    setBusy(true)
    setRefused("")
    try {
      const answer = await redisClaim(redis.target, {
        key: name,
        group,
        consumer: to,
        ids: [entry],
      })
      if (answer.claimed.length === 0) {
        setRefused("The entry is not pending any more: it was acknowledged, or removed.")
        return
      }
      notify.success(`Entry ${entry} handed to ${to}`)
      onOpenChange(false)
      onClaimed()
    } catch (err) {
      setRefused(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }
  return (
    <MemberDialog
      open
      onOpenChange={onOpenChange}
      onCancel={() => onOpenChange(false)}
      title="Claim a pending entry"
      name={name}
      type="stream"
      db={redis.db}
      command="Claim entry"
      onSubmit={claim}
      busy={busy}
      error={refused}
      disabled={to === ""}
    >
      <DetailList className="font-id">
        <Detail label="Entry">{entry}</Detail>
        <Detail label="Group">{group}</Detail>
        <Detail label="Held by">{bytesLabel(holder) || "(empty name)"}</Detail>
      </DetailList>
      <Field
        label="Hand it to"
        htmlFor="redis-claim-consumer"
        hint="A consumer of this group. A name the group has not seen becomes a consumer of it."
      >
        <Input
          id="redis-claim-consumer"
          value={to}
          spellCheck={false}
          autoComplete="off"
          className="font-id"
          onChange={(event) => setTo(event.target.value)}
        />
      </Field>
      <ConsumerChips consumers={consumers} except={holder} value={to} onPick={setTo} />
    </MemberDialog>
  )
}

/** The group's other consumers as chips, for a claim's "hand them to". */
function ConsumerChips({
  consumers,
  except,
  value,
  onPick,
}: {
  consumers: RedisBytes[]
  except?: RedisBytes
  value: string
  onPick: (consumer: string) => void
}) {
  const others = consumers.filter(
    (consumer): consumer is string =>
      typeof consumer === "string" &&
      consumer !== "" &&
      (except === undefined || bytesId(consumer) !== bytesId(except)),
  )
  if (others.length === 0) return null
  return (
    <div role="group" aria-label="The group's other consumers" className="flex flex-wrap gap-1">
      {others.slice(0, 12).map((consumer) => (
        <FilterChip
          key={consumer}
          selected={value === consumer}
          className="font-id"
          onClick={() => onPick(consumer)}
        >
          {consumer}
        </FilterChip>
      ))}
    </div>
  )
}

/**
 * Hand everything a group has left pending for at least a while to one
 * consumer: `XAUTOCLAIM`, a hundred entries a press. The server walks the
 * pending list from where the last press stopped, so a long list is claimed
 * by pressing again, and an entry the stream no longer has is dropped from
 * the list as it is found, which the answer says.
 */
function SweepDialog({
  redis,
  name,
  group,
  consumers,
  onOpenChange,
  onClaimed,
}: {
  redis: KeyEditorProps["redis"]
  name: RedisBytes
  group: string
  consumers: RedisBytes[]
  onOpenChange: (open: boolean) => void
  onClaimed: () => void
}) {
  const [to, setTo] = useState("")
  const [minutes, setMinutes] = useState("5")
  const [busy, setBusy] = useState(false)
  const [refused, setRefused] = useState("")
  // Where the last press stopped, and what the presses so far have moved.
  const [cursor, setCursor] = useState<string | null>(null)
  const [moved, setMoved] = useState({ claimed: 0, deleted: 0, done: false })
  const idle = Number(minutes)
  const valid = to !== "" && Number.isFinite(idle) && idle >= 0
  const started = cursor !== null || moved.done

  const sweep = async () => {
    setBusy(true)
    setRefused("")
    try {
      const answer = await redisClaim(redis.target, {
        key: name,
        group,
        consumer: to,
        auto: true,
        minIdleMs: Math.round(idle * 60_000),
        cursor: cursor ?? undefined,
        count: 100,
      })
      setMoved((held) => ({
        claimed: held.claimed + answer.claimed.length,
        deleted: held.deleted + answer.deleted.length,
        done: answer.done,
      }))
      setCursor(answer.done ? null : answer.cursor)
      onClaimed()
    } catch (err) {
      setRefused(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <MemberDialog
      open
      onOpenChange={onOpenChange}
      onCancel={() => onOpenChange(false)}
      title="Claim idle entries"
      name={name}
      type="stream"
      db={redis.db}
      command={moved.done ? "Claim again" : started ? "Claim the next 100" : "Claim entries"}
      onSubmit={sweep}
      busy={busy}
      error={refused}
      disabled={!valid}
    >
      <DetailList className="font-id">
        <Detail label="Group">{group}</Detail>
      </DetailList>
      <Field label="Hand them to" htmlFor="redis-sweep-consumer">
        <Input
          id="redis-sweep-consumer"
          value={to}
          disabled={started}
          spellCheck={false}
          autoComplete="off"
          className="font-id"
          onChange={(event) => setTo(event.target.value)}
        />
      </Field>
      {!started && <ConsumerChips consumers={consumers} value={to} onPick={setTo} />}
      <Field
        label="Pending for at least"
        htmlFor="redis-sweep-idle"
        hint="Minutes. An entry a consumer was handed more recently is left with it."
      >
        <Input
          id="redis-sweep-idle"
          inputMode="decimal"
          value={minutes}
          disabled={started}
          className="w-28 font-id"
          onChange={(event) => setMinutes(event.target.value)}
        />
      </Field>
      {started && (
        <FormNote role="status">
          {plural(moved.claimed, "entry", "entries")} handed to {to}
          {moved.deleted > 0 &&
            `; ${plural(moved.deleted, "entry", "entries")} no longer in the stream dropped from the list`}
          .{" "}
          {moved.done
            ? "Nothing else has been pending that long."
            : "More may be pending: claim the next hundred."}
        </FormNote>
      )}
    </MemberDialog>
  )
}

/** A new group, or an existing one moved to another place in the stream. */
function GroupDialog({
  redis,
  name,
  group,
  onOpenChange,
  onSaved,
}: {
  redis: KeyEditorProps["redis"]
  name: RedisBytes
  /** The group being moved; absent for a new one. */
  group?: RedisStreamGroup
  onOpenChange: (open: boolean) => void
  onSaved: () => void
}) {
  const [label, setLabel] = useState("")
  const [from, setFrom] = useState<"new" | "start" | "id">("new")
  const [id, setId] = useState("")
  const [busy, setBusy] = useState(false)
  const [refused, setRefused] = useState("")
  const start = from === "new" ? "$" : from === "start" ? "0" : id.trim()
  const save = async () => {
    setBusy(true)
    setRefused("")
    try {
      await redisGroupSet(redis.target, {
        key: name,
        group: group ? group.name : label,
        id: start,
        ...(group ? { setId: true } : {}),
      })
      onOpenChange(false)
      onSaved()
    } catch (err) {
      setRefused(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }
  return (
    <MemberDialog
      open
      onOpenChange={onOpenChange}
      onCancel={() => onOpenChange(false)}
      title={group ? `Move ${bytesLabel(group.name)}` : "New consumer group"}
      name={name}
      type="stream"
      db={redis.db}
      command={group ? "Move group" : "Create group"}
      onSubmit={save}
      busy={busy}
      error={refused}
      disabled={(!group && label === "") || (from === "id" && start === "")}
    >
      {!group && (
        <Field label="Group name" htmlFor="redis-group-name">
          <Input
            id="redis-group-name"
            value={label}
            spellCheck={false}
            autoComplete="off"
            className="font-id"
            onChange={(event) => setLabel(event.target.value)}
          />
        </Field>
      )}
      <Field label={group ? "Read next from" : "Starts reading from"}>
        <Segments
          label="Where the group reads from"
          fill
          value={from}
          onChange={setFrom}
          options={[
            { value: "new", label: "New entries only" },
            { value: "start", label: "The whole stream" },
            { value: "id", label: "After an entry" },
          ]}
        />
      </Field>
      {from === "id" && (
        <Field
          label="Entry id"
          htmlFor="redis-group-id"
          hint="The group is handed the entries after this one."
        >
          <Input
            id="redis-group-id"
            value={id}
            spellCheck={false}
            autoComplete="off"
            className="font-id"
            onChange={(event) => setId(event.target.value)}
          />
        </Field>
      )}
    </MemberDialog>
  )
}
