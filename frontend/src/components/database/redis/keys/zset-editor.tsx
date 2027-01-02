"use client"

import { useId, useState } from "react"
import { Pencil } from "@/components/icons"
import { ApiError } from "@/lib/api"
import { Field, FieldRow, FormFact, FormNote } from "@/components/form"
import { FilterChip } from "@/components/chips"
import { Input } from "@/components/ui/input"
import { redisDelete, redisWrite } from "@/components/database/redis/api"
import { bytesLabel, lineSafe, sameBytes } from "@/components/database/redis/bytes"
import type { KeyEditorProps } from "@/components/database/redis/keys/key-pane"
import { MemberDialog } from "@/components/database/redis/keys/member-dialog"
import {
  InlineEdit,
  MemberText,
  type MemberColumn,
} from "@/components/database/redis/keys/member-table"
import { useMemberEditor } from "./use-member-editor"
import { SetMembers } from "./set-members"
import { parseScore, scoreText, validScoreBound } from "@/components/database/redis/keys/score"
import type { RedisBytes, RedisRow } from "@/components/database/redis/types"

type Draft = {
  /** The member being edited; absent for a new one. */
  was?: RedisBytes
  member: string
  score: string
}

/**
 * A sorted set: its members with their scores, from either end.
 *
 * A row is its member — two members may share a score, so the score names
 * nothing. A score is edited on its row and the row stays where it is until
 * the set is read again, so the thing just edited does not jump away from
 * under the pointer. With a filter over the names the server scans rather
 * than ranks, and the rows are in no order.
 */
export function ZsetEditor(context: KeyEditorProps) {
  const { redis, name, meta, onChanged } = context
  const { target, canWrite } = redis
  const [order, setOrder] = useState<"asc" | "desc">("asc")
  const [range, setRange] = useState({ min: "", max: "" })
  const [bounds, setBounds] = useState({ min: "", max: "" })
  const ranged = Boolean(bounds.min || bounds.max)
  const list = useMemberEditor<Draft>(
    context,
    ranged ? { min: bounds.min || "-inf", max: bounds.max || "+inf" } : { order },
  )
  const { members, draft, setDraft, edit, submit, dialog } = list
  const score = draft ? parseScore(draft.score) : null

  const save = () =>
    submit(async (draft) => {
      if (score === null) return false
      try {
        const renamed = draft.was !== undefined && !sameBytes(draft.was, draft.member)
        await redisWrite(target, {
          key: name,
          type: "zset",
          value: draft.member,
          score,
          ...(renamed ? { replace: draft.was } : {}),
        })
        list.cell(draft.was ?? draft.member).change(null)
        if (draft.was === undefined) {
          // A new member has a rank of its own: read the order again.
          members.reload()
        } else {
          members.patch((held) => ({
            ...held,
            rows: held.rows.map((row) =>
              sameBytes(row.value, draft.was) ? { value: draft.member, score } : row,
            ),
          }))
        }
      } catch (err) {
        if (err instanceof ApiError && err.code === "conflict")
          throw new Error(`${draft.member} is already a member. Change its score on its own row.`)
        throw err
      }
    })

  const saveScore = async (row: RedisRow, text: string) => {
    const next = parseScore(text)
    if (next === null) throw new Error("A score is a number, inf or -inf.")
    await redisWrite(target, { key: name, type: "zset", value: row.value ?? "", score: next })
    members.patch((held) => ({
      ...held,
      rows: held.rows.map((other) =>
        sameBytes(other.value, row.value) ? { ...other, score: next } : other,
      ),
    }))
    onChanged()
  }

  const columns: MemberColumn<RedisRow>[] = [
    {
      id: "member",
      label: "Member",
      width: "minmax(8rem,1fr)",
      cell: (row) => <MemberText value={row.value ?? ""} truncated={row.truncated} />,
    },
    {
      id: "score",
      label: "Score",
      width: "9rem",
      align: "right",
      word: "Score",
      cell: (row) =>
        canWrite && row.value !== undefined && !row.truncated ? (
          <InlineEdit
            cell={list.cell(row.value)}
            value={scoreText(row.score)}
            align="right"
            label={`the score of ${bytesLabel(row.value ?? "") || "the empty member"}`}
            onSave={(next) => saveScore(row, next)}
          />
        ) : (
          <span className="numeric">{scoreText(row.score)}</span>
        ),
    },
  ]

  const help = useId()
  const invalidMin = !validScoreBound(range.min)
  const invalidMax = !validScoreBound(range.max)
  const applyRange = () => {
    if (!invalidMin && !invalidMax) setBounds({ min: range.min.trim(), max: range.max.trim() })
  }

  return (
    <>
      <SetMembers
        context={context}
        list={list}
        columns={columns}
        ranged={ranged}
        onAdd={() => edit(draft && draft.was === undefined ? draft : { member: "", score: "" })}
        remove={(member) => redisDelete(target, { key: name, type: "zset", member })}
        description={
          meta.length === 1
            ? "This is the sorted set's last member: removing it removes the key."
            : "The member and its score are removed from the sorted set."
        }
        extraFact={(row) => <FormFact label="Score">{scoreText(row.score)}</FormFact>}
        extraVerb={({ value, score }, label) =>
          lineSafe(value)
            ? {
                key: "rename",
                label: `Rename ${label}`,
                short: "Rename",
                icon: Pencil,
                run: () => edit({ was: value, member: value, score: scoreText(score) }),
              }
            : undefined
        }
      >
        <div role="group" aria-label="Order by score" className="flex gap-0.5">
          <FilterChip
            className="pointer-coarse:min-h-11"
            selected={order === "asc" && !ranged}
            disabled={ranged}
            onClick={() => setOrder("asc")}
          >
            Lowest first
          </FilterChip>
          <FilterChip
            className="pointer-coarse:min-h-11"
            selected={order === "desc" && !ranged}
            disabled={ranged}
            onClick={() => setOrder("desc")}
          >
            Highest first
          </FilterChip>
        </div>
        <form
          className="flex max-w-full min-w-0 flex-wrap items-center gap-1 text-hint text-muted-foreground"
          onSubmit={(event) => {
            event.preventDefault()
            applyRange()
          }}
        >
          <Input
            aria-label="Lowest score"
            aria-invalid={invalidMin}
            aria-describedby={invalidMin ? help : undefined}
            placeholder="Min"
            value={range.min}
            onChange={(event) => setRange({ ...range, min: event.target.value })}
            onBlur={applyRange}
            className="h-7 w-20 min-w-0 px-2 font-mono text-xs sm:h-7 sm:text-xs pointer-coarse:min-h-11"
          />
          <span>to</span>
          <Input
            aria-label="Highest score"
            aria-invalid={invalidMax}
            aria-describedby={invalidMax ? help : undefined}
            placeholder="Max"
            value={range.max}
            onChange={(event) => setRange({ ...range, max: event.target.value })}
            onBlur={applyRange}
            className="h-7 w-20 min-w-0 px-2 font-mono text-xs sm:h-7 sm:text-xs pointer-coarse:min-h-11"
          />
          {(invalidMin || invalidMax) && (
            <FormNote id={help} role="alert" tone="danger" className="basis-full">
              Use a number, -inf or +inf. Start with ( to exclude the bound.
            </FormNote>
          )}
          <button type="submit" className="sr-only">
            Apply the score range
          </button>
        </form>
      </SetMembers>
      {draft && (
        <MemberDialog
          {...dialog}
          title={draft.was === undefined ? "Add member" : "Edit member"}
          type="zset"
          command={draft.was === undefined ? "Add member" : "Save member"}
          onSubmit={save}
          disabled={score === null}
        >
          <FieldRow>
            <Field label="Member" htmlFor="redis-zset-member">
              <Input
                id="redis-zset-member"
                readOnly={dialog.busy}
                value={draft.member}
                spellCheck={false}
                autoComplete="off"
                className="font-mono"
                onChange={(event) => setDraft({ ...draft, member: event.target.value })}
              />
            </Field>
            <Field
              label="Score"
              htmlFor="redis-zset-score"
              hint="A number, inf or -inf."
              error={
                draft.score && score === null ? "A score is a number, inf or -inf." : undefined
              }
            >
              <Input
                id="redis-zset-score"
                readOnly={dialog.busy}
                value={draft.score}
                inputMode="decimal"
                autoComplete="off"
                className="font-mono"
                onChange={(event) => setDraft({ ...draft, score: event.target.value })}
              />
            </Field>
          </FieldRow>
        </MemberDialog>
      )}
    </>
  )
}
