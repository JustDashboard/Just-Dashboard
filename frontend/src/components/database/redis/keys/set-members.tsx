"use client"

import { Copy, Plus, Trash } from "@/components/icons"
import { copyText } from "@/lib/clipboard"
import { FormFact } from "@/components/form"
import type { Verb } from "@/components/verbs"
import { EmptyNote } from "@/components/state"
import { Button } from "@/components/ui/button"
import { EngineMark } from "@/components/database/kit"
import { bytesId, bytesLabel, sameBytes } from "../bytes"
import type { RedisBytes, RedisRow } from "../types"
import { EditorStrip, FilterBox } from "./editor-parts"
import type { KeyEditorProps } from "./key-pane"
import { MemberTable, type MemberColumn } from "./member-table"
import type { useMemberEditor } from "./use-member-editor"
import { MonoValue } from "@/components/wire/mono-value"

/** The two kinds of sets share member identity. A hash is keyed by its field. */
export function SetMembers({
  context: { redis, name, meta, confirm, onChanged },
  list: { filter, setFilter, match, members, cell },
  columns,
  onAdd,
  remove,
  description,
  extraFact,
  extraVerb,
  ranged,
  children,
}: {
  context: KeyEditorProps
  list: Pick<
    ReturnType<typeof useMemberEditor>,
    "filter" | "setFilter" | "match" | "members" | "cell"
  >
  columns: MemberColumn<RedisRow>[]
  onAdd: () => void
  remove: (member: RedisBytes) => Promise<unknown>
  description: string
  extraFact?: (row: RedisRow) => React.ReactNode
  extraVerb?: (row: RedisRow, label: string) => Verb | undefined
  ranged?: boolean
  children?: React.ReactNode
}) {
  const { canWrite, canDestroy, engine, db } = redis

  function ask(row: RedisRow, label: string) {
    const value = row.value
    if (!canDestroy || value === undefined || row.truncated) return
    confirm({
      title: "Remove member",
      subject: {
        mark: <EngineMark engine={engine} size="sm" />,
        name: <MonoValue value={label} />,
        facts: (
          <>
            {extraFact?.(row)}
            <FormFact label="Of" mono>
              {bytesLabel(name)}
            </FormFact>
            <FormFact label="In">db{db}</FormFact>
          </>
        ),
      },
      description,
      confirmLabel: "Remove member",
      action: async () => {
        await remove(value)
        cell(value).change(null)
        members.patch((held) => ({
          rows: held.rows.filter((other) => !sameBytes(other.value, value)),
          length: Math.max(held.length - 1, 0),
        }))
      },
      onDone: onChanged,
    })
  }

  return (
    <>
      <EditorStrip>
        <FilterBox label="Filter members" placeholder="Members" onApply={setFilter} />
        {!match && children}
        <span className="min-w-0 flex-1" />
        {canWrite && (
          <Button size="xs" variant="outline" onClick={onAdd}>
            <Plus />
            Add member
          </Button>
        )}
      </EditorStrip>
      <MemberTable
        label={`Members of ${bytesLabel(name)}`}
        columns={columns}
        rows={members.state?.rows ?? []}
        rowId={(row) => bytesId(row.value ?? "")}
        paged={members}
        total={members.state?.length ?? meta.length}
        noun="member"
        nouns="members"
        filtered={Boolean(match || ranged)}
        empty={
          <EmptyNote>
            {match
              ? `No member matches ${filter}.`
              : ranged
                ? "No member has a score in that range."
                : "No members."}
          </EmptyNote>
        }
        actionsWidth={extraVerb ? "5rem" : "3.5rem"}
        actions={(row) => {
          const label = bytesLabel(row.value ?? "") || "the empty member"
          const verbs: Verb[] = [
            {
              key: "copy",
              label: `Copy ${label}`,
              short: "Copy",
              icon: Copy,
              run: () => void copyText(bytesLabel(row.value ?? ""), "Member copied"),
            },
          ]
          const edit = canWrite && !row.truncated && extraVerb?.(row, label)
          if (edit) verbs.push(edit)
          if (canDestroy && row.value !== undefined && !row.truncated) {
            verbs.push({
              key: "remove",
              label: `Remove ${label}`,
              short: "Remove",
              danger: true,
              icon: Trash,
              run: () => ask(row, label),
            })
          }
          return { label, verbs }
        }}
      />
    </>
  )
}
