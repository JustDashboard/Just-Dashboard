"use client"

import { useState } from "react"
import { Copy, Download, Pencil, Plus, Trash } from "@/components/icons"
import { copyText } from "@/lib/clipboard"
import { Field, FormFact, FormNote } from "@/components/form"
import type { Verb } from "@/components/verbs"
import { EmptyNote } from "@/components/state"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { EngineMark } from "@/components/database/kit"
import {
  redisDelete,
  redisFieldExpire,
  redisFieldPersist,
  redisMembers,
  redisRawUrl,
  redisWrite,
} from "@/components/database/redis/api"
import {
  boxSafe,
  bytesId,
  bytesLabel,
  globEscape,
  lineSafe,
  sameBytes,
} from "@/components/database/redis/bytes"
import { EditorStrip, FilterBox, saveFrom } from "@/components/database/redis/keys/editor-parts"
import type { KeyEditorProps } from "@/components/database/redis/keys/key-pane"
import { MemberDialog } from "@/components/database/redis/keys/member-dialog"
import {
  InlineEdit,
  MemberTable,
  MemberText,
  editableInline,
  type MemberColumn,
} from "@/components/database/redis/keys/member-table"
import { useMemberEditor } from "./use-member-editor"
import { TtlControl, type TtlWhen } from "@/components/database/redis/keys/ttl-editor"
import { ttlWord } from "@/components/database/redis/ttl"
import type { RedisBytes, RedisRow } from "@/components/database/redis/types"

type Draft = {
  /** The field being edited; absent for a new one. */
  was?: RedisBytes
  field: string
  value: string
}

/**
 * A hash: its fields and their values, a page at a time.
 *
 * A value is edited on its row; the dialog is for a new field, a long value,
 * or a field's name — which is changed in one step on the server, so a
 * rename never leaves the old field beside the new one. A value that is not
 * text, or that the server sent cut, is shown for what it is and is not
 * offered to a text box: writing a cut value back would replace the whole
 * with its own beginning.
 *
 * Where the server gives a field an expiry of its own, each row states its
 * field's and is where it is changed, through the field's own expiry routes:
 * like the key's, they refuse a moment that has passed, which would remove
 * the field rather than time it.
 */
export function HashEditor(context: KeyEditorProps) {
  const { redis, name, meta, onChanged, confirm } = context
  const { target, db, engine, canWrite, canDestroy } = redis
  const {
    filter,
    setFilter,
    cell,
    members,
    draft,
    setDraft,
    edit: begin,
    submit,
    dialog,
  } = useMemberEditor<Draft>(context)
  const rows = members.state?.rows ?? []
  // The server says a field's expiry on every row where it has such a thing.
  // The column is drawn where there is one to read, or one could be set.
  const fieldTtl =
    rows.some((row) => row.ttl !== undefined && row.ttl >= 0) ||
    (canWrite && rows.some((row) => row.ttl !== undefined))

  // An empty field is a real Redis name and can need replacement approval.
  const [approval, setApproval] = useState<{ field: string; found: boolean } | null>(null)
  const replace =
    draft?.was === undefined && approval && approval.field === draft?.field ? approval : null
  const edit = (next: Draft) => {
    setApproval(null)
    begin(next)
  }
  const save = () =>
    submit(async (draft) => {
      const renamed = draft.was !== undefined && !sameBytes(draft.was, draft.field)
      if (draft.was === undefined && !replace) {
        // HSET over a field that exists replaces its value without a word.
        const there = await redisMembers(target, name, {
          match: globEscape(draft.field),
          count: 10,
        })
        // A bounded HSCAN may return no match and still have a next page.
        // Do not run unbounded scans or treat that page as proof of absence.
        const matches = (row: RedisRow) => sameBytes(row.field, draft.field)
        const found = there.rows.some(matches) || rows.some(matches)
        if (found || !there.done) {
          setApproval({ field: draft.field, found })
          return false
        }
      }
      await redisWrite(target, {
        key: name,
        type: "hash",
        field: draft.field,
        value: draft.value,
        ...(renamed ? { replace: draft.was } : {}),
      })
      cell(draft.was ?? draft.field).change(null)
      if (replace && !replace.found) {
        // We do not know whether the hash grew or replaced an unseen field.
        members.reload()
        return
      }
      const written: RedisRow = { field: draft.field, value: draft.value }
      members.patch((held) => {
        // The row the write was about takes the new reading where it stands;
        // a field that was not listed yet goes last.
        const target = draft.was ?? draft.field
        const listed = held.rows.some((row) => sameBytes(row.field, target))
        const next = listed
          ? held.rows.map((row) => (sameBytes(row.field, target) ? written : row))
          : [...held.rows, written]
        return { rows: next, length: held.length + (listed || replace ? 0 : 1) }
      })
    })

  const saveValue = async (row: RedisRow, value: string) => {
    await redisWrite(target, { key: name, type: "hash", field: row.field ?? "", value })
    members.patch((held) => ({
      ...held,
      rows: held.rows.map((other) =>
        sameBytes(other.field, row.field) ? { ...other, value } : other,
      ),
    }))
    onChanged()
  }

  const setTtl = (row: RedisRow, ttl: number) =>
    members.patch((held) => ({
      ...held,
      rows: held.rows.map((other) =>
        sameBytes(other.field, row.field) ? { ...other, ttl } : other,
      ),
    }))

  /** One field's expiry, set: the route answers what is left of it. */
  const expireField = async (row: RedisRow, when: TtlWhen) => {
    const field = row.field ?? ""
    const answer = await redisFieldExpire(
      target,
      "seconds" in when
        ? { key: name, field, ttl: when.seconds }
        : { key: name, field, at: when.at },
    )
    const pttl = answer.fields[0]?.pttl ?? -2
    if (pttl === -2) throw new Error("The field is not in the hash any more.")
    setTtl(row, Math.ceil(pttl / 1000))
    return pttl
  }

  const persistField = async (row: RedisRow) => {
    await redisFieldPersist(target, { key: name, field: row.field ?? "" })
    setTtl(row, -1)
  }

  const remove = (row: RedisRow) =>
    confirm({
      title: "Remove field",
      subject: {
        mark: <EngineMark engine={engine} size="sm" />,
        name: <span className="font-mono">{bytesLabel(row.field ?? "")}</span>,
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
        meta.length === 1
          ? "This is the hash's last field: removing it removes the key."
          : "The field and its value are removed from the hash.",
      confirmLabel: "Remove field",
      action: async () => {
        // `member` present, even empty, is a request about one field; it
        // never falls through to removing the key.
        await redisDelete(target, { key: name, type: "hash", member: row.field ?? "" })
        cell(row.field ?? "").change(null)
        members.patch((held) => ({
          rows: held.rows.filter((other) => !sameBytes(other.field, row.field)),
          length: Math.max(held.length - 1, 0),
        }))
      },
      onDone: onChanged,
    })

  const columns: MemberColumn<RedisRow>[] = [
    {
      id: "field",
      label: "Field",
      width: "minmax(7rem,2fr)",
      cell: (row) => <MemberText value={row.field ?? ""} />,
    },
    {
      id: "value",
      label: "Value",
      width: "minmax(8rem,5fr)",
      cell: (row) =>
        canWrite && editableInline(row.value, row.truncated) ? (
          <InlineEdit
            cell={cell(row.field ?? "")}
            value={row.value}
            label={`the value of ${bytesLabel(row.field ?? "") || "the empty field"}`}
            onSave={(next) => saveValue(row, next)}
          />
        ) : (
          <MemberText value={row.value ?? ""} truncated={row.truncated} />
        ),
    },
    ...(fieldTtl
      ? [
          {
            id: "ttl",
            label: "Expires in",
            width: "5.5rem",
            align: "right" as const,
            // Said only for a field that does expire: on a hash where none
            // does, a column of the words would be the loudest thing in it.
            word: (row: RedisRow) =>
              row.ttl !== undefined && row.ttl >= 0 ? "Expires in" : undefined,
            cell: (row: RedisRow) => {
              const expires = row.ttl !== undefined && row.ttl >= 0
              const reading = expires ? ttlWord(row.ttl ?? 0) : "—"
              if (!canWrite || row.ttl === undefined) {
                return <span className="numeric text-muted-foreground">{reading}</span>
              }
              return (
                <TtlControl
                  quiet
                  reading={reading}
                  label={`Expiry of ${bytesLabel(row.field ?? "") || "the empty field"}`}
                  subject="field"
                  expires={expires}
                  onChanged={onChanged}
                  write={{
                    set: (when) => expireField(row, when),
                    remove: () => persistField(row),
                  }}
                />
              )
            },
          },
        ]
      : []),
  ]

  return (
    <>
      <EditorStrip>
        <FilterBox label="Filter fields" placeholder="Fields" onApply={setFilter} />
        <span className="min-w-0 flex-1" />
        {canWrite && (
          <Button
            size="xs"
            variant="outline"
            onClick={() =>
              edit(draft?.was === undefined && draft ? draft : { field: "", value: "" })
            }
          >
            <Plus />
            Add field
          </Button>
        )}
      </EditorStrip>
      <MemberTable
        label={`Fields of ${bytesLabel(name)}`}
        columns={columns}
        rows={rows}
        rowId={(row) => bytesId(row.field ?? "")}
        paged={members}
        total={members.state?.length ?? meta.length}
        noun="field"
        nouns="fields"
        filtered={Boolean(filter)}
        empty={<EmptyNote>No field matches {filter}.</EmptyNote>}
        actionsWidth="5rem"
        fits={fieldTtl ? 480 : undefined}
        actions={(row) => {
          const { field, value } = row
          const label = bytesLabel(field ?? "") || "the empty field"
          const verbs: Verb[] = [
            row.truncated && engine.can("valueDownload")
              ? {
                  key: "download",
                  label: `Download the whole value of ${label}`,
                  short: "Download",
                  icon: Download,
                  run: () => saveFrom(redisRawUrl(target, name, { field: field ?? "" })),
                }
              : {
                  key: "copy",
                  label: `Copy the value of ${label}`,
                  short: "Copy",
                  icon: Copy,
                  run: () => void copyText(bytesLabel(value ?? ""), "Value copied"),
                },
          ]
          // The dialog must return both the field name and its value unchanged.
          if (canWrite && lineSafe(field) && boxSafe(value) && !row.truncated) {
            verbs.push({
              key: "edit",
              label: `Edit ${label}`,
              short: "Edit",
              icon: Pencil,
              run: () => edit({ was: field, field, value }),
            })
          }
          if (canDestroy) {
            verbs.push({
              key: "remove",
              label: `Remove ${label}`,
              short: "Remove",
              danger: true,
              icon: Trash,
              run: () => remove(row),
            })
          }
          return { label, verbs }
        }}
      />
      {draft && (
        <MemberDialog
          {...dialog}
          title={draft.was === undefined ? "Add field" : "Edit field"}
          type="hash"
          command={
            replace ? (replace.found ? "Replace its value" : "Save or replace") : "Save field"
          }
          onSubmit={save}
        >
          <Field label="Field" htmlFor="redis-hash-field">
            <Input
              id="redis-hash-field"
              value={draft.field}
              spellCheck={false}
              autoComplete="off"
              className="font-mono"
              readOnly={dialog.busy}
              onChange={(event) => {
                setApproval(null)
                setDraft({ ...draft, field: event.target.value })
              }}
            />
          </Field>
          <Field label="Value" htmlFor="redis-hash-value">
            <Textarea
              id="redis-hash-value"
              readOnly={dialog.busy}
              value={draft.value}
              spellCheck={false}
              className="max-h-80 min-h-28 font-mono text-xs sm:text-xs"
              onChange={(event) => setDraft({ ...draft, value: event.target.value })}
            />
          </Field>
          {replace && (
            <FormNote tone="warning" role="status">
              {replace.found
                ? `The hash already has a field named ${draft.field || "(empty)"}. Saving replaces its value.`
                : `The scan could not check the whole hash. If a field named ${draft.field || "(empty)"} exists, saving replaces its value.`}
            </FormNote>
          )}
        </MemberDialog>
      )}
    </>
  )
}
