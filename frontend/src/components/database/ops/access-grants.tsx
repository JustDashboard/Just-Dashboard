"use client"

import { useEffect, useId, useMemo, useState } from "react"
import { Plus, UserPlus } from "@/components/icons"
import { errorMessage, post } from "@/lib/api"
import { plural } from "@/lib/format"
import { notify } from "@/lib/toast"
import { cn } from "@/lib/utils"
import { useColumnWidth } from "@/hooks/use-column-width"
import { usePoll } from "@/hooks/use-poll"
import { FloatingBar } from "@/components/floating-bar"
import { FormNote, OptionList, OptionRow } from "@/components/form"
import { Panel, PanelBody, PanelHeader } from "@/components/panel"
import { ViewTabs } from "@/components/tabs"
import { CHIP_HELD, ChipCount, ChipStrip, FilterChip } from "@/components/chips"
import { Tag } from "@/components/tag"
import { Button } from "@/components/ui/button"
import { Select, SelectItem } from "@/components/ui/select"
import { Skeleton } from "@/components/ui/skeleton"
import { VerbMenu } from "@/components/verbs"
import { nameHue } from "@/components/database/home/kinds"
import { COMPACT_ROW, CompactList } from "@/components/database/ops/compact-list"
import { read } from "@/components/database/home/read"
import {
  accountKey,
  cellKey,
  explicitGrantCount,
  heldLater,
  heldOn,
  levelPrivileges,
  pendingWords,
  plannedRequests,
  scopeKey,
  toggled,
  toggledAll,
  type Cell,
  type Held,
  type Membership,
  type Planned,
  type Wanted,
} from "@/components/database/ops/access-model"
import type {
  DbCatalog,
  DbPrivilegeLevel,
  DbPrivilegeResult,
  DbRoleDetail,
} from "@/components/database/ops/access-types"
import { useDatabase } from "@/components/database/shell/database-context"
import { SqlReview } from "@/components/database/kit/sql-review"
import { MonoValue } from "@/components/wire/mono-value"

type ObjectLevel = Exclude<DbPrivilegeLevel["level"], "role">

const LEVEL_WORD: Record<ObjectLevel, { tab: string; one: string; every: string }> = {
  database: { tab: "Databases", one: "database", every: "Every database" },
  schema: { tab: "Schemas", one: "schema", every: "Every schema" },
  table: { tab: "Tables", one: "table", every: "Every table" },
  sequence: { tab: "Sequences", one: "sequence", every: "Every sequence" },
  function: { tab: "Functions", one: "function", every: "Every function" },
  column: { tab: "Columns", one: "column", every: "Every column" },
}

/** The objects a level lists in one scope, by the catalogue's own groups. */
const CATALOG_GROUPS: Record<"table" | "sequence" | "function" | "column", string[]> = {
  table: ["tables", "views", "materializedViews"],
  sequence: ["sequences"],
  function: ["functions", "procedures"],
  // A column belongs to a table: the catalogue lists the tables to choose from.
  column: ["tables", "views", "materializedViews"],
}

/** What a scope lists at a level: a name, and for a function the types it takes. */
type Listed = { name: string; signature?: string; extension?: string }

/** One row of the matrix: an object of the level on screen, and the cell its chips press. */
type Entry = {
  key: string
  /** What the row is called. */
  label: string
  /** What a chip's name says it is on: the label, and the table for a column. */
  aria: string
  cell: Cell
}

// A 36px chip needs 8px between wrapped lines for its 44px touch target.
// The invisible ALL spacer takes the same width as the buttons below it.
const CHIP_HEIGHT = "h-6 pointer-coarse:h-9"
const PRIVILEGE_CHIP = cn(CHIP_HEIGHT, "px-2 font-id text-micro max-sm:h-9 pointer-coarse:min-w-11")
// On a phone the words of a level share the row's width: ALL and four of them
// stand on one line of a 390px phone, and a level of eight is two full lines.
const PRIVILEGE_SHARE = "max-sm:grow max-sm:justify-center max-sm:px-1.5"
const PRIVILEGE_ROW = cn(
  COMPACT_ROW,
  "flex flex-col gap-1.5 py-2 sm:flex-row sm:items-start sm:gap-3",
)
const PRIVILEGE_SET =
  "flex min-w-0 flex-1 flex-wrap items-center gap-x-1 gap-y-1.5 pointer-coarse:gap-y-2 sm:pointer-fine:gap-y-1"

/**
 * What one account holds, object by object, and the way to change it.
 *
 * A level at a time — databases, schemas, tables, sequences, as the engine
 * has them — every object is a row and every privilege of the level a chip on
 * it: pressed where it is held. Pressing one stages a change, drawn in the
 * hues a pending change has everywhere (added, removed), and nothing is sent
 * until the reader has read the statements the server will run for the whole
 * set. A privilege held by owning the object is shown held and cannot be
 * pressed: no revoke takes it away.
 *
 * Roles the account is a member of are staged the same way, on engines that
 * have memberships: the ones it is in are listed, and a role is added from a
 * menu of the others — a list of every role on the server would read as a
 * list of memberships.
 *
 * It is the whole of the account page's Grants view: the roles it is in and
 * what it holds are two titled sections, and the
 * changes staged across both wait in one bar at the view's foot.
 *
 * `onPending` is told how many changes are staged, so that the page around
 * it can ask before it is left over them.
 */
export function GrantsMatrix({
  detail,
  levels,
  roles,
  editable,
  onPending,
  onApplied,
}: {
  detail: DbRoleDetail
  /** The engine's closed set of levels and privileges. */
  levels: DbPrivilegeLevel[]
  /** The other accounts of the server, for memberships. */
  roles: string[]
  /** The reader may grant and revoke, on a connection that is not protected. */
  editable: boolean
  /** How many changes are staged and not applied. */
  onPending?: (count: number) => void
  onApplied: () => void
}) {
  const { id, conn, engine } = useDatabase()
  const tablePickerId = useId()
  const objectLevels = useMemo(
    () =>
      levels.filter(
        (level): level is DbPrivilegeLevel & { level: ObjectLevel } => level.level !== "role",
      ),
    [levels],
  )
  const memberships = levels.some((level) => level.level === "role")
  // It opens on the level the account holds the most at: that is what the
  // reader came to see, and an empty first level reads as "holds nothing".
  const counts = useMemo(
    () =>
      new Map(objectLevels.map(({ level }) => [level, explicitGrantCount(detail.grants, level)])),
    [objectLevels, detail.grants],
  )
  const [view, setView] = useState<ObjectLevel>(() => {
    const count = (name: ObjectLevel) => counts.get(name) ?? 0
    return [...objectLevels].sort((a, b) => count(b.level) - count(a.level))[0]?.level ?? "database"
  })
  const level = objectLevels.find((one) => one.level === view) ?? objectLevels[0]
  const [scope, setScope] = useState("")
  // The table whose columns are listed, at the column level.
  const [table, setTable] = useState("")
  const [wanted, setWanted] = useState<Wanted>({})
  const [members, setMembers] = useState<Membership[]>([])
  const [reviewing, setReviewing] = useState(false)
  const pending = Object.keys(wanted).length + members.length
  const clearPending = () => {
    setWanted({})
    setMembers([])
  }
  useEffect(() => {
    onPending?.(pending)
  }, [pending, onPending])

  // Which container an object of this level is named inside: a schema of the
  // connection's database, or a database of the server.
  const scoped =
    level &&
    (level.level === "table" ||
      level.level === "sequence" ||
      level.level === "function" ||
      level.level === "column")
  const byDatabase = Boolean(scoped && level.needs.includes("database"))

  const databases = usePoll(
    (signal) =>
      read<{ name: string }[]>(
        `/databases/${id}/schemas`,
        (answer) => Array.isArray(answer),
        undefined,
        signal,
      ),
    0,
    [id],
  )
  // The catalogue of the scope on screen: its schemas, and that scope's objects.
  const catalog = usePoll(
    (signal) =>
      read<DbCatalog>(
        `/databases/${id}/catalog`,
        (answer) => Array.isArray(answer.schemas),
        scope ? { schema: scope } : undefined,
        signal,
      ),
    0,
    [id, scope],
    { enabled: engine.can("catalog") },
  )

  const schemas = useMemo(
    () => (catalog.data?.schemas ?? []).filter((one) => !one.system).map((one) => one.name),
    [catalog.data],
  )
  const scopes = byDatabase ? (databases.data ?? []).map((one) => one.name) : schemas
  const currentScope =
    scope || (byDatabase ? conn.database : (catalog.data?.schema ?? schemas[0] ?? ""))

  // What the scope holds at this level, by the catalogue's own groups. At the
  // column level these are the tables to choose from, and the rows are the
  // chosen one's columns.
  const listed = useMemo<Listed[]>(() => {
    if (!level) return []
    if (level.level === "database") return (databases.data ?? []).map((one) => ({ name: one.name }))
    if (level.level === "schema") return schemas.map((name) => ({ name }))
    const groups = CATALOG_GROUPS[level.level]
    const held = catalog.data && catalog.data.schema === currentScope ? catalog.data.objects : {}
    // The functions an extension installed are its own, and dozens of them
    // would bury the application's.
    return groups
      .flatMap((group) => held[group] ?? [])
      .filter((one) => level.level !== "function" || !one.extension)
  }, [level, databases.data, schemas, catalog.data, currentScope])
  // Objects the matrix leaves out — an extension's functions, or whatever the
  // catalogue cut off at its limit: a request for the whole schema would reach
  // them too, and they are not the reader's to be granted by a press.
  const unlisted =
    !!level &&
    level.level !== "database" &&
    level.level !== "schema" &&
    catalog.data?.schema === currentScope &&
    CATALOG_GROUPS[level.level].some(
      (group) =>
        catalog.data?.truncated?.includes(group) ||
        (level.level === "function" &&
          (catalog.data?.objects[group] ?? []).some((one) => Boolean(one.extension))),
    )
  const tables = level?.level === "column" ? listed.map((one) => one.name) : []
  const chosenTable = tables.includes(table) ? table : (tables[0] ?? "")

  const columns = usePoll(
    (signal) =>
      read<{ columns: { name: string }[] }>(
        `/databases/${id}/table`,
        (answer) => Array.isArray(answer.columns),
        { schema: currentScope, table: chosenTable },
        signal,
      ),
    0,
    [id, currentScope, chosenTable],
    { enabled: level?.level === "column" && chosenTable !== "" },
  )

  if (!level) return null

  const cellOf = (name: string, signature?: string, column?: string): Cell =>
    level.level === "database"
      ? { level: "database", database: name }
      : level.level === "schema"
        ? { level: "schema", schema: name }
        : level.level === "column"
          ? { level: "column", schema: currentScope, table: chosenTable, column }
          : level.level === "function"
            ? { level: "function", schema: currentScope, table: name, signature: signature ?? "" }
            : byDatabase
              ? { level: level.level, database: currentScope, table: name }
              : { level: level.level, schema: currentScope, table: name }
  const entries: Entry[] =
    level.level === "column"
      ? (columns.data?.columns ?? []).map((one) => ({
          key: one.name,
          label: one.name,
          aria: `${chosenTable}.${one.name}`,
          cell: cellOf("", undefined, one.name),
        }))
      : listed.map((one) => {
          const signature = one.signature
          const label = level.level === "function" ? `${one.name}(${signature ?? ""})` : one.name
          return { key: label, label, aria: label, cell: cellOf(one.name, signature) }
        })
  const holds = (cell: Cell): Held => {
    const of = levels.find((one) => one.level === cell.level) ?? level
    // A grant on a schema, a table or a sequence is listed for the connection's
    // own database, and names it; the cell says only the schema.
    return heldOn(detail.grants, cell, of)
  }
  // What it holds something on comes first, then the connection's own
  // database, then the rest by name: a server has dozens of databases, and
  // the reader came for the ones this account can touch.
  const rank = (entry: Entry) => {
    const held = holds(entry.cell)
    if (held.privileges.length > 0 || held.other.length > 0) return 0
    return entry.label === conn.database ? 1 : 2
  }
  // A table's columns stay in the order the table declares them.
  const objects =
    level.level === "column"
      ? entries
      : [...entries].sort((a, b) => rank(a) - rank(b) || a.label.localeCompare(b.label))
  const loading =
    level.level === "database"
      ? !databases.data && !databases.error
      : level.level === "column"
        ? (!catalog.data && !catalog.error) ||
          (chosenTable !== "" && !columns.data && !columns.error)
        : !catalog.data && !catalog.error
  const failed =
    level.level === "database"
      ? databases.error
      : level.level === "column"
        ? (catalog.error ?? columns.error)
        : catalog.error

  const press = (cell: Cell, privilege: string) =>
    setWanted((held) => toggled(held, cell, holds(cell), privilege))
  const pressAll = (cell: Cell) =>
    setWanted((held) =>
      toggledAll(held, cell, holds(cell), levels.find((one) => one.level === cell.level) ?? level),
    )
  // The whole scope at once: the privilege is wanted on every object, or on none.
  const pressEvery = (privilege: string) =>
    setWanted((held) => {
      const cells = objects.map((entry) => entry.cell)
      const everywhere = cells.every((cell) =>
        (held[cellKey(cell)]?.privileges ?? holds(cell).privileges).includes(privilege),
      )
      return cells.reduce((next, cell) => {
        const now = next[cellKey(cell)]?.privileges ?? holds(cell).privileges
        return now.includes(privilege) === !everywhere
          ? next
          : toggled(next, cell, holds(cell), privilege)
      }, held)
    })

  const later =
    scoped && level.future
      ? heldLater(detail.grants, { level: level.level, schema: currentScope }, level)
      : []

  // USAGE at the server's level is the engine's word for "may sign in": it grants nothing.
  const server = detail.grants
    .filter((grant) => grant.level === "server")
    .flatMap((grant) => grant.privileges)
    .filter((privilege) => privilege.toUpperCase() !== "USAGE")
  const heldObjects = [...counts.values()].reduce((sum, count) => sum + count, 0)
  const inherited =
    level.level === "column" && chosenTable
      ? holds({ level: "table", schema: currentScope, table: chosenTable }).privileges.filter(
          (one) => level.privileges.includes(one),
        )
      : []
  // The sticky bar already takes its own height. Only docks need extra
  // space above it for the last privilege to scroll clear.
  const foot = pending
    ? "pb-[calc(var(--stack-clearance)-var(--bottom-occupied,0px))]"
    : "pb-(--form-foot)"

  return (
    <div className="space-y-8" data-slot="grants-matrix">
      {memberships && (
        <GrantMemberships
          detail={detail}
          roles={roles}
          members={members}
          setMembers={setMembers}
          editable={editable}
        />
      )}

      <Panel aria-label="Grants" className={foot}>
        <PanelHeader
          title="Grants"
          actions={
            <span className="numeric text-hint wrap-anywhere text-muted-foreground">
              {detail.grantsTruncated && "At least "}
              {plural(heldObjects, "object")} with explicit grants
            </span>
          }
        />
        <PanelBody className="space-y-3">
          <ServerGrants privileges={server} superuser={detail.superuser} />
          <GrantLevelPicker
            counts={counts}
            current={level.level}
            onChange={(next) => {
              setView(next)
              setScope("")
              setTable("")
            }}
          />

          {scoped && scopes.length > 1 && (
            <ChipStrip role="group" aria-label={byDatabase ? "Which database" : "Which schema"}>
              {scopes.map((name) => (
                <FilterChip
                  key={name}
                  selected={name === currentScope}
                  className="font-id"
                  onClick={() => {
                    setScope(name)
                    setTable("")
                  }}
                >
                  {name}
                </FilterChip>
              ))}
            </ChipStrip>
          )}
          {scoped && currentScope && (
            <FormNote className="wrap-anywhere">
              {byDatabase ? "Database" : "Schema"}{" "}
              <span className="font-id text-foreground">{currentScope}</span>
            </FormNote>
          )}
          {!byDatabase && level.level !== "database" && (
            <FormNote>
              {LEVEL_WORD[level.level].tab} of <span className="font-id">{conn.database}</span>, the
              database this connection is on. Another database&rsquo;s are granted from a connection
              to it.
            </FormNote>
          )}
          {level.level === "column" && tables.length > 0 && (
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <span id={`${tablePickerId}-label`} className="shrink-0 text-body font-medium">
                Columns of
              </span>
              <Select
                value={chosenTable}
                onValueChange={setTable}
                aria-labelledby={`${tablePickerId}-label`}
                className="w-56 max-w-full font-id"
              >
                {tables.map((name) => (
                  <SelectItem key={name} value={name} className="font-id">
                    {name}
                  </SelectItem>
                ))}
              </Select>
            </div>
          )}
          {level.level === "column" && (
            <FormNote className="wrap-anywhere">
              {chosenTable && (
                <>
                  Table <span className="font-id text-foreground">{chosenTable}</span>.{" "}
                </>
              )}
              {inherited.length > 0 && (
                <>
                  Inherited from the table: <span className="font-id">{inherited.join(", ")}</span>
                  .{" "}
                </>
              )}
              A privilege on the whole table covers every column of it. What is pressed here is held
              on the column alone, and a revoke here takes only that.
            </FormNote>
          )}
          {level.level === "function" && (
            <FormNote>
              A function can be run by every role until EXECUTE is taken from PUBLIC, so granting it
              here changes nothing for a role while PUBLIC holds it. The functions an extension
              installed are not listed.
            </FormNote>
          )}

          {loading ? (
            <div
              className="space-y-2.5 py-1 pointer-coarse:space-y-4 pointer-coarse:py-2"
              aria-hidden
            >
              {[52, 40, 64].map((width) => (
                <Skeleton key={width} className={CHIP_HEIGHT} style={{ width: `${width}%` }} />
              ))}
            </div>
          ) : failed ? (
            <FormNote tone="danger" role="alert">
              The {LEVEL_WORD[level.level].tab.toLowerCase()} could not be listed:{" "}
              {errorMessage(failed)}
            </FormNote>
          ) : objects.length === 0 ? (
            <FormNote>
              There is no {LEVEL_WORD[level.level].one}
              {level.level === "column"
                ? ` to list: ${chosenTable ? `${chosenTable} has none` : `${currentScope} has no table`}`
                : scoped
                  ? ` in ${currentScope}`
                  : ""}
              .
            </FormNote>
          ) : (
            <GrantRows
              level={level}
              objects={objects}
              editable={editable}
              currentScope={currentScope}
              unlisted={unlisted}
              wanted={wanted}
              holds={holds}
              press={press}
              pressAll={pressAll}
              pressEvery={pressEvery}
            />
          )}
          {!editable &&
            !loading &&
            !failed &&
            objects.length > 0 &&
            objects.every(({ cell }) => {
              const held = holds(cell)
              return held.privileges.length === 0 && held.other.length === 0
            }) && (
              <FormNote>
                It holds nothing on a {LEVEL_WORD[level.level].one}
                {scoped ? ` in ${currentScope}` : ""}.
              </FormNote>
            )}
          {later.length > 0 && (
            <FormNote>
              On {LEVEL_WORD[level.level].tab.toLowerCase()} created later in{" "}
              <span className="font-id">{currentScope}</span> it gets{" "}
              <span className="font-id">{later.join(", ")}</span>.
            </FormNote>
          )}
          {detail.grantsTruncated && (
            <FormNote tone="warning">
              The server listed the first thousand of its grants; an object further down may hold
              more than is shown.
            </FormNote>
          )}
        </PanelBody>
      </Panel>

      {pending > 0 && (
        // Grants stays mounted while another view is open. Keep its bar
        // inside the view so it disappears with the matrix.
        <FloatingBar
          position="sticky"
          label="Pending grants"
          headline={pendingWords(wanted, members)}
          actions={
            <>
              <Button variant="ghost" size="sm" onClick={clearPending}>
                Discard
              </Button>
              <Button size="sm" disabled={!editable} onClick={() => setReviewing(true)}>
                Review…
              </Button>
            </>
          }
        />
      )}

      {reviewing && editable && (
        <GrantsReview
          role={detail}
          plan={(options) =>
            plannedRequests(
              wanted,
              holds,
              levels,
              scoped && level.level !== "column"
                ? { [scopeKey(cellOf(""))]: objects.map((entry) => entry.key) }
                : {},
              members,
              {
                host: detail.host,
                unlisted: unlisted ? [scopeKey(cellOf(""))] : [],
                ...options,
              },
            )
          }
          offersGrantOption={Object.values(wanted).some(
            ({ cell }) => levels.find((one) => one.level === cell.level)?.grantOption,
          )}
          offersFuture={Boolean(scoped && level.future)}
          scopeName={currentScope}
          onClose={() => setReviewing(false)}
          onApplied={() => {
            setReviewing(false)
            clearPending()
            onApplied()
          }}
        />
      )}
    </div>
  )
}

function GrantMemberships({
  detail,
  roles,
  editable,
  members,
  setMembers,
}: {
  detail: DbRoleDetail
  roles: string[]
  editable: boolean
  members: Membership[]
  setMembers: React.Dispatch<React.SetStateAction<Membership[]>>
}) {
  const memberNow = (role: string) => {
    const staged = members.find((one) => one.role === role)
    return staged ? staged.member : Boolean(detail.memberOf?.includes(role))
  }
  const pressMember = (role: string) =>
    setMembers((held) => {
      const was = Boolean(detail.memberOf?.includes(role))
      const rest = held.filter((one) => one.role !== role)
      const next = !memberNow(role)
      return next === was ? rest : [...rest, { role, member: next }]
    })

  // The roles it is in — with one staged to be added — and the ones it could be put in.
  const inRoles = [...new Set([...(detail.memberOf ?? []), ...members.map((one) => one.role)])]
  const addable = roles.filter((role) => !inRoles.includes(role))

  if (roles.length === 0 && inRoles.length === 0) return null
  return (
    <Panel aria-label="Member of" data-slot="memberships">
      <PanelHeader
        title="Member of"
        actions={
          <>
            {inRoles.length > 0 && (
              <span className="numeric text-hint text-muted-foreground">{inRoles.length}</span>
            )}
            {editable && addable.length > 0 && (
              <VerbMenu
                align="end"
                verbs={addable.map((role) => ({
                  key: role,
                  label: role,
                  icon: UserPlus,
                  run: () => pressMember(role),
                }))}
                trigger={
                  <Button size="sm" variant="outline">
                    <Plus />
                    Add to a role
                  </Button>
                }
              />
            )}
          </>
        }
      />
      <PanelBody className="space-y-2">
        <div className="flex min-h-7 min-w-0 flex-wrap items-center gap-x-2 gap-y-1.5">
          {inRoles.length === 0 ? (
            <span className="text-body text-muted-foreground">No other role.</span>
          ) : editable ? (
            <ChipStrip role="group" aria-label="Roles it is a member of: press one to take it out">
              {inRoles.map((role) => {
                const was = Boolean(detail.memberOf?.includes(role))
                const now = memberNow(role)
                return (
                  <FilterChip
                    key={role}
                    selected={now}
                    className={cn("font-id", was && !now && "line-through")}
                    style={
                      now !== was ? { color: `var(--git-${now ? "added" : "deleted"})` } : undefined
                    }
                    onClick={() => pressMember(role)}
                  >
                    <span style={now === was ? { color: nameHue(role) } : undefined}>{role}</span>
                  </FilterChip>
                )
              })}
            </ChipStrip>
          ) : (
            <span className="flex flex-wrap gap-1.5">
              {inRoles.map((role) => (
                <Tag key={role} mono>
                  {role}
                </Tag>
              ))}
            </span>
          )}
        </div>
        {detail.members.length > 0 && (
          <FormNote>
            Its own members: <span className="font-id">{detail.members.join(", ")}</span>
          </FormNote>
        )}
      </PanelBody>
    </Panel>
  )
}

/** Every supported level stays one choice away. The object count describes
 * explicit grants across the account, never the size of the catalogue. */
function GrantLevelPicker({
  counts,
  current,
  onChange,
}: {
  counts: Map<ObjectLevel, number>
  current: ObjectLevel
  onChange: (level: ObjectLevel) => void
}) {
  const [frame, width] = useColumnWidth("rem")
  const levels = [...counts.keys()]
  return (
    <div ref={frame} className="min-w-0">
      {width < levels.length * 8 ? (
        <Select
          phoneTitle="Grants by level"
          aria-label="Grants by level"
          value={current}
          className="w-full"
          onValueChange={(next) => {
            const level = levels.find((item) => item === next)
            if (level) onChange(level)
          }}
        >
          {levels.map((level) => (
            <SelectItem key={level} value={level}>
              {LEVEL_WORD[level].tab} · {counts.get(level)} with grants
            </SelectItem>
          ))}
        </Select>
      ) : (
        <ViewTabs
          mode="buttons"
          size="sm"
          label="Grants by level"
          value={current}
          onValueChange={onChange}
          views={levels.map((level) => ({
            key: level,
            label: (
              <>
                {LEVEL_WORD[level].tab}
                <ChipCount>
                  {counts.get(level)}
                  <span className="sr-only"> with explicit grants</span>
                </ChipCount>
              </>
            ),
          }))}
        />
      )}
    </div>
  )
}

function GrantRows({
  level,
  objects,
  editable,
  currentScope,
  unlisted,
  wanted,
  holds,
  press,
  pressAll,
  pressEvery,
}: {
  level: DbPrivilegeLevel & { level: ObjectLevel }
  objects: Entry[]
  editable: boolean
  currentScope: string
  unlisted: boolean
  wanted: Wanted
  holds: (cell: Cell) => Held
  press: (cell: Cell, privilege: string) => void
  pressAll: (cell: Cell) => void
  pressEvery: (privilege: string) => void
}) {
  const rowName = cn(
    "min-w-0 shrink-0 pt-1 text-xs sm:w-40 sm:max-w-[40%]",
    editable && "sm:pointer-coarse:pt-2.5",
  )
  const domain = levelPrivileges(level)
  // A level with one privilege has no "all" to press beside it.
  const hasAll = domain.length > 1 && level.privileges.some((one) => one.toUpperCase() === "ALL")
  const chip = cn(PRIVILEGE_CHIP, domain.length > 1 && PRIVILEGE_SHARE)
  const listed = editable
    ? objects
    : objects.filter(({ cell }) => {
        const held = holds(cell)
        return held.privileges.length > 0 || held.other.length > 0
      })
  if (listed.length === 0) return null

  return (
    <CompactList aria-label={LEVEL_WORD[level.level].tab}>
      {editable && level.allObjects && objects.length > 1 && (
        <li data-slot="whole-scope" className={PRIVILEGE_ROW}>
          <span className={cn(rowName, "font-medium")}>
            {unlisted
              ? `Every listed ${LEVEL_WORD[level.level].one}`
              : LEVEL_WORD[level.level].every}
            {currentScope && (
              <>
                {" "}
                in <MonoValue value={currentScope} />
              </>
            )}{" "}
            ({objects.length})
          </span>
          <span className={PRIVILEGE_SET}>
            {/* The rows under it open with ALL: this one keeps that
                column empty, so a privilege stands over itself. A phone's
                rows are filled lines, where the column would be a hole. */}
            {hasAll && (
              <span
                aria-hidden
                className={cn(
                  "invisible inline-flex shrink-0 border max-sm:hidden",
                  PRIVILEGE_CHIP,
                )}
              >
                ALL
              </span>
            )}
            {domain.map((privilege) => {
              const everywhere = objects.every(({ cell }) => {
                return (wanted[cellKey(cell)]?.privileges ?? holds(cell).privileges).includes(
                  privilege,
                )
              })
              return (
                <FilterChip
                  key={privilege}
                  selected={everywhere}
                  className={chip}
                  aria-label={`${privilege} on every ${unlisted ? "listed " : ""}${LEVEL_WORD[level.level].one} in ${currentScope}`}
                  onClick={() => pressEvery(privilege)}
                >
                  {privilege}
                </FilterChip>
              )
            })}
          </span>
        </li>
      )}
      {listed.map(({ key: name, label, aria, cell }) => {
        const held = holds(cell)
        const want = wanted[cellKey(cell)]?.privileges
        const now = want ?? held.privileges
        const full = domain.every((one) => now.includes(one))
        return (
          <li key={name} data-object={name} className={PRIVILEGE_ROW}>
            <span className={cn(rowName, "font-id wrap-anywhere")} title={label}>
              {label}
            </span>
            <span className={PRIVILEGE_SET}>
              {editable ? (
                <>
                  {hasAll && (
                    <FilterChip
                      selected={full}
                      className={chip}
                      aria-label={`ALL on ${aria}`}
                      onClick={() => pressAll(cell)}
                    >
                      ALL
                    </FilterChip>
                  )}
                  {domain.map((privilege) => {
                    const was = held.privileges.includes(privilege)
                    const is = now.includes(privilege)
                    const owned = held.owned.includes(privilege)
                    return (
                      <FilterChip
                        key={privilege}
                        selected={is}
                        disabled={owned}
                        aria-label={`${privilege} on ${aria}`}
                        className={cn(chip, was && !is && "line-through", owned && CHIP_HELD)}
                        style={
                          was !== is
                            ? { color: `var(--git-${is ? "added" : "deleted"})` }
                            : undefined
                        }
                        onClick={() => press(cell, privilege)}
                      >
                        {privilege}
                      </FilterChip>
                    )
                  })}
                </>
              ) : (
                held.privileges.map((privilege) => (
                  <Tag key={privilege} mono>
                    {privilege}
                  </Tag>
                ))
              )}
              {held.other.map((privilege) => (
                <Tag key={privilege} mono title="Listed by the server; changed in the console">
                  {privilege}
                </Tag>
              ))}
              {held.owned.length > 0 && <Tag>owner</Tag>}
              {held.grantable && <Tag>may grant it on</Tag>}
            </span>
          </li>
        )
      })}
    </CompactList>
  )
}

/**
 * What an account holds on the server as a whole, over what it holds object
 * by object: the privileges that name no database, and the one fact that
 * makes the rest moot.
 */
export function ServerGrants({
  privileges,
  superuser,
}: {
  privileges: string[]
  superuser: boolean
}) {
  if (privileges.length === 0 && !superuser) return null
  return (
    <div className="space-y-1.5" data-slot="server-grants">
      {privileges.length > 0 && (
        <p className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5">
          <span className="text-body font-medium">On the whole server</span>
          <span className="flex flex-wrap gap-1.5">
            {privileges.map((privilege) => (
              <Tag key={privilege} mono>
                {privilege}
              </Tag>
            ))}
          </span>
        </p>
      )}
      {superuser && (
        <FormNote>
          An administrator may do everything on every database, whatever is granted below.
        </FormNote>
      )}
    </div>
  )
}

type Previewed = { planned: Planned; statements: string[]; notes: string[]; error?: string }

/** What a request is about, over its statements: the act, then the name as written. */
function PlannedLabel({ planned }: { planned: Planned }) {
  return (
    <>
      {planned.act} <MonoValue value={planned.on} className="text-foreground" />
    </>
  )
}

/**
 * The statements a set of grant changes will run, as the server writes them,
 * before any of them runs. Each request is previewed by its own route — none
 * of the SQL is written here — and the command is live once every one has
 * been planned. A set that takes something away says so in the command's
 * colour: a revoke can stop an application.
 */
function GrantsReview({
  role,
  plan,
  offersGrantOption,
  offersFuture,
  scopeName,
  onClose,
  onApplied,
}: {
  role: Pick<DbRoleDetail, "name" | "host">
  plan: (options: { grantOption: boolean; future: boolean }) => Planned[]
  offersGrantOption: boolean
  offersFuture: boolean
  scopeName: string
  onClose: () => void
  onApplied: () => void
}) {
  const { id } = useDatabase()
  const [grantOption, setGrantOption] = useState(false)
  const [future, setFuture] = useState(false)
  const [answered, setAnswered] = useState<{ key: string; previewed: Previewed[] }>()
  const [running, setRunning] = useState(false)
  const [failure, setFailure] = useState<string>()
  const planned = useMemo(
    () => plan({ grantOption, future }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the plan is a function of the two options and does not move while this is open
    [grantOption, future],
  )
  const whole = planned.some(
    (one) => one.body.table === "" || (one.body.level === "function" && !one.body.routine),
  )
  const path = (one: Planned) =>
    `/databases/${id}/server/roles/${encodeURIComponent(role.name)}/privileges${one.action === "revoke" ? "/revoke" : ""}`

  // The answers belong to the plan they were asked for: a plan changed by an
  // option shows "reading" again until its own answers land.
  const planKey = JSON.stringify(planned.map((one) => [one.action, one.body]))
  const previewed = answered?.key === planKey ? answered.previewed : undefined

  useEffect(() => {
    let cancelled = false
    void Promise.all(
      planned.map(async (one): Promise<Previewed> => {
        try {
          const answer = await post<DbPrivilegeResult>(path(one), one.body, {
            query: { preview: 1 },
          })
          // A missing preview must leave the draft available and Apply disabled.
          // An explicit empty list is valid when there is no statement to run.
          if (
            !Array.isArray(answer?.statements) ||
            answer.statements.some((statement) => typeof statement !== "string")
          ) {
            throw new Error(
              "The server did not return a list of statements. Cancel and review again.",
            )
          }
          return {
            planned: one,
            statements: answer.statements,
            notes: [
              ...(answer.futureOwners && answer.futureOwners.length > 0
                ? [`Covers what ${answer.futureOwners.join(", ")} create later.`]
                : []),
              ...(answer.notes ?? []),
            ],
          }
        } catch (err) {
          return { planned: one, statements: [], notes: [], error: errorMessage(err) }
        }
      }),
    ).then((answers) => {
      if (!cancelled) setAnswered({ key: planKey, previewed: answers })
    })
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- path is fixed by the role and connection; planKey is derived from planned
  }, [planned])

  const revokes = planned.filter((one) => one.action === "revoke").length
  const ready = previewed !== undefined && previewed.every((one) => !one.error)

  const apply = async () => {
    setRunning(true)
    setFailure(undefined)
    let done = 0
    try {
      for (const one of planned) {
        await post<DbPrivilegeResult>(path(one), one.body)
        done += 1
      }
      notify.success(`Applied ${plural(done, "change")} to ${role.name}`)
      onApplied()
    } catch (err) {
      setFailure(
        `${done} of ${planned.length} ran. ${planned[done]?.about ?? "The next one"} was refused: ${errorMessage(err)}`,
      )
      setRunning(false)
    }
  }

  return (
    <SqlReview
      open
      onOpenChange={(open) => !open && !running && onClose()}
      title={`Change what ${accountKey(role)} holds`}
      description="The statements the server will run for these grant changes"
      command="Apply"
      onRun={() => void apply()}
      pending={running}
      danger={revokes > 0}
      disabled={!ready || planned.length === 0}
      loading={!previewed}
      failure={failure}
      note={
        <>
          <span className="font-id">{accountKey(role)}</span> ·{" "}
          {planned.length === 1 && (
            <>
              <span className="font-id">{planned[0].on}</span> ·{" "}
            </>
          )}
          {plural(planned.length, "request")}
          {revokes > 0 ? `, ${revokes} of them taking something away` : ""}.
        </>
      }
      statements={(previewed ?? []).map((one) => ({
        label: <PlannedLabel planned={one.planned} />,
        sql: one.statements.join(";\n"),
        placeholder: one.error
          ? "No statement: the server could not plan this change."
          : "The server runs no statement for it.",
        error: one.error,
        notes: one.notes,
      }))}
    >
      {(offersGrantOption || (offersFuture && whole)) && (
        <OptionList>
          {offersFuture && whole && (
            <OptionRow
              title={`Also for what is created later in ${scopeName}`}
              checked={future}
              onCheckedChange={setFuture}
            />
          )}
          {offersGrantOption && (
            <OptionRow
              title="Let it grant these on to other accounts"
              checked={grantOption}
              onCheckedChange={setGrantOption}
            />
          )}
        </OptionList>
      )}
    </SqlReview>
  )
}
