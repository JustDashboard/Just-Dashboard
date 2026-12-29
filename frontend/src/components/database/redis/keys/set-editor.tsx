"use client"

import { ApiError } from "@/lib/api"
import { Field } from "@/components/form"
import { Textarea } from "@/components/ui/textarea"
import { redisDelete, redisMembers, redisWrite } from "@/components/database/redis/api"
import { globEscape, sameBytes } from "@/components/database/redis/bytes"
import type { KeyEditorProps } from "@/components/database/redis/keys/key-pane"
import { MemberDialog } from "@/components/database/redis/keys/member-dialog"
import {
  InlineEdit,
  MemberText,
  editableInline,
  type MemberColumn,
} from "@/components/database/redis/keys/member-table"
import { useMemberEditor } from "./use-member-editor"
import { SetMembers } from "./set-members"
import type { RedisRow } from "@/components/database/redis/types"

/**
 * A set: its members, in the order the server scans them.
 *
 * Editing a member swaps it for another in one step. If the new one is
 * already in the set there is nothing to swap for — that edit would only
 * remove the old member — so the server refuses it and the row says the
 * member is already there. Adding one that is already in the set would
 * change nothing and say nothing, so the set is asked first and the dialog
 * says so instead of closing as if it had added it.
 */
export function SetEditor(context: KeyEditorProps) {
  const { redis, name, meta, onChanged } = context
  const { target, canWrite } = redis
  const list = useMemberEditor<string>(context)
  const { members, draft, setDraft, edit, submit, dialog } = list

  const add = () =>
    submit(async (draft) => {
      const there = await redisMembers(target, name, { match: globEscape(draft), count: 10 })
      if (there.rows.some((row) => sameBytes(row.value, draft))) {
        throw new Error(`${draft === "" ? "The empty member" : draft} is already in the set.`)
      }
      await redisWrite(target, { key: name, type: "set", value: draft })
      members.patch((held) =>
        held.rows.some((row) => sameBytes(row.value, draft))
          ? held
          : { rows: [...held.rows, { value: draft }], length: held.length + 1 },
      )
    })

  const swap = async (row: RedisRow, next: string) => {
    try {
      await redisWrite(target, { key: name, type: "set", value: next, replace: row.value ?? "" })
    } catch (err) {
      if (err instanceof ApiError && err.code === "conflict") {
        throw new Error(`${next} is already in the set. Remove this member instead.`)
      }
      throw err
    }
    members.patch((held) => ({
      ...held,
      rows: held.rows.map((other) =>
        sameBytes(other.value, row.value) ? { ...other, value: next } : other,
      ),
    }))
    onChanged()
  }

  const columns: MemberColumn<RedisRow>[] = [
    {
      id: "member",
      label: "Member",
      width: "minmax(8rem,1fr)",
      cell: (row) =>
        canWrite && editableInline(row.value, row.truncated) ? (
          <InlineEdit
            cell={list.cell(row.value)}
            value={row.value}
            label={row.value === "" ? "the empty member" : `member ${row.value}`}
            onSave={(next) => swap(row, next)}
          />
        ) : (
          <MemberText value={row.value ?? ""} truncated={row.truncated} />
        ),
    },
  ]

  return (
    <>
      <SetMembers
        context={context}
        list={list}
        columns={columns}
        onAdd={() => edit(draft ?? "")}
        remove={(member) => redisDelete(target, { key: name, type: "set", member })}
        description={
          meta.length === 1
            ? "This is the set's last member: removing it removes the key."
            : "The member is removed from the set."
        }
      />
      {draft !== null && (
        <MemberDialog {...dialog} title="Add member" type="set" command="Add member" onSubmit={add}>
          <Field label="Member" htmlFor="redis-set-member" hint="A set holds each member once.">
            <Textarea
              id="redis-set-member"
              readOnly={dialog.busy}
              value={draft}
              spellCheck={false}
              className="max-h-80 min-h-20 font-mono text-xs sm:text-xs"
              onChange={(event) => setDraft(event.target.value)}
            />
          </Field>
        </MemberDialog>
      )}
    </>
  )
}
