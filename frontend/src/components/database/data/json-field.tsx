"use client"

import { useMemo, useRef, useState } from "react"
import { ArrowDown, ArrowUp, Check, Cross, Plus, Pencil, Trash } from "@/components/icons"
import { cn } from "@/lib/utils"
import { IconAction } from "@/components/icon-action"
import { Button } from "@/components/ui/button"
import {
  TreeActions,
  TreeDisclosure,
  treeCopyVerbs,
  useTreeMenu,
} from "@/components/database/tree-controls"
import { Input } from "@/components/ui/input"
import { VALUE_KIND_CLASS, jsonPath } from "@/components/database/kit"
import {
  addChild,
  moveChild,
  parseJsonDoc,
  removeChild,
  renameKey,
  replaceNode,
  scalarLiteral,
  nodeSize,
  scalarText,
  type JsonNode,
} from "@/components/database/kit/json-doc"

/** How many entries of one object or array are drawn before the rest are asked for. */
const PAGE = 100

/** The most characters of one string drawn in a row. */
const CLAMP = 240

type Segment = string | number

const HUE: Record<JsonNode["kind"], string> = {
  string: VALUE_KIND_CLASS.string,
  number: VALUE_KIND_CLASS.number,
  boolean: VALUE_KIND_CLASS.boolean,
  null: VALUE_KIND_CLASS.null,
  object: "",
  array: "",
}

/**
 * A JSON field's document as a tree — read one level at a time and, when
 * `onChange` is given, edited where it stands: press a value to type another
 * or a key to rename it, add a key to an object or an item to an array, move
 * an item up or down its array, take one out.
 *
 * It is a tree of the document's own text, not of the values JavaScript
 * makes of it. A number is printed with the digits it was stored with, and an edit
 * hands back the same text with one node rewritten, so nothing the reader did
 * not touch is changed on its way back to the database.
 */
export function JsonDocTree({
  text,
  label,
  onChange,
  expand = 2,
  className,
}: {
  /** The document, as text. */
  text: string
  /** What the document is: the column's name, for the names of its controls. */
  label: string
  /** The document with one change made. Absent = the tree is read, not edited. */
  onChange?: (text: string) => void
  /** How many levels are open to begin with. */
  expand?: number
  className?: string
}) {
  const menu = useTreeMenu()
  const doc = useMemo(() => parseJsonDoc(text), [text])
  if (!doc) {
    // Not JSON: a text column typed as one, or a value the engine let in.
    return (
      <pre
        className={cn(
          "max-h-64 overflow-auto font-mono text-xs leading-relaxed whitespace-pre-wrap",
          className,
        )}
      >
        {text}
      </pre>
    )
  }
  return (
    <div
      data-slot="json-doc-tree"
      className={cn("min-w-0 font-mono text-xs leading-relaxed", className)}
    >
      <Node
        node={doc}
        menu={menu}
        text={text}
        label={label}
        path={[]}
        depth={0}
        expand={expand}
        onChange={onChange}
      />
    </div>
  )
}

function Node({
  node,
  menu,
  name,
  text,
  label,
  path,
  depth,
  expand,
  parent,
  index,
  onChange,
}: {
  node: JsonNode
  menu: boolean
  /** The key or index this value sits under; absent for the document itself. */
  name?: Segment
  text: string
  label: string
  path: Segment[]
  depth: number
  expand: number
  /** The container this node is a child of, and where in it. */
  parent?: JsonNode
  index?: number
  onChange?: (text: string) => void
}) {
  const container = node.kind === "object" || node.kind === "array"
  const [open, setOpen] = useState(depth < expand)
  const [shown, setShown] = useState(PAGE)
  const [editing, setEditing] = useState(false)
  const [renaming, setRenaming] = useState(false)
  const [adding, setAdding] = useState(false)
  const [error, setError] = useState<string>()
  const what = name === undefined ? label : String(name)
  const indent = depth * 14 + 2

  const children: { key: string; name: Segment; node: JsonNode }[] =
    node.kind === "object"
      ? node.entries.map((entry, at) => ({
          // Two keys of one name are two rows.
          key:
            node.entries.findIndex((other) => other.key === entry.key) === at
              ? entry.key
              : `${entry.key}\u0000${at}`,
          name: entry.key,
          node: entry.value,
        }))
      : node.kind === "array"
        ? node.items.map((item, at) => ({ key: String(at), name: at, node: item }))
        : []

  const settle = (typed: string) => {
    if (!onChange) return
    if (typed === scalarText(node, text)) {
      setEditing(false)
      setError(undefined)
      return
    }
    const read = scalarLiteral(typed)
    if (!read.ok) {
      setError(read.error)
      return
    }
    setEditing(false)
    setError(undefined)
    onChange(replaceNode(text, node, read.literal))
  }

  const keyed = onChange !== undefined && parent?.kind === "object" && index !== undefined
  const rename = (typed: string) => {
    if (!keyed) return
    const renamed = renameKey(text, parent, index, typed)
    if (!renamed.ok) {
      setError(renamed.error)
      return
    }
    setRenaming(false)
    setError(undefined)
    if (renamed.text !== text) onChange(renamed.text)
  }
  const siblings = parent?.kind === "array" ? parent.items.length : 0

  const verbs = treeCopyVerbs(
    what,
    () => jsonPath(path),
    () => (node.kind === "string" ? node.value : text.slice(node.start, node.end)),
  )
  if (menu && onChange && !container) {
    verbs.push({ key: "edit", label: "Edit", icon: Pencil, run: () => setEditing(true) })
  }
  if (menu && keyed) {
    verbs.push({ key: "rename", label: "Rename", icon: Pencil, run: () => setRenaming(true) })
  }
  if (onChange && container) {
    verbs.push({
      key: "add",
      label: node.kind === "object" ? `Add a key to ${what}` : `Add an item to ${what}`,
      short: node.kind === "object" ? "Add key" : "Add item",
      icon: Plus,
      run: () => {
        setOpen(true)
        setAdding(true)
      },
    })
  }
  if (onChange && parent && index !== undefined) {
    if (siblings > 1) {
      verbs.push(
        {
          key: "up",
          label: `Move item ${what} up`,
          short: "Move up",
          icon: ArrowUp,
          disabled: index === 0,
          run: () => onChange(moveChild(text, parent, index, index - 1)),
        },
        {
          key: "down",
          label: `Move item ${what} down`,
          short: "Move down",
          icon: ArrowDown,
          disabled: index === siblings - 1,
          run: () => onChange(moveChild(text, parent, index, index + 1)),
        },
      )
    }
    verbs.push({
      key: "remove",
      label: `Remove ${what}`,
      short: "Remove",
      icon: Trash,
      danger: true,
      run: () => onChange(removeChild(text, parent, index)),
    })
  }

  return (
    <div>
      <div
        className="group/row flex min-h-6 min-w-0 items-center gap-1 rounded-sm pr-1 hover:bg-row-hover pointer-coarse:min-h-11"
        style={{ paddingLeft: `clamp(2px, 100% - 14rem, ${indent}px)` }}
      >
        {container ? (
          <TreeDisclosure
            expanded={open}
            label={`${open ? "Collapse" : "Expand"} ${what}`}
            onClick={() => setOpen(!open)}
          />
        ) : (
          <span className="size-6 shrink-0 pointer-coarse:size-11" />
        )}
        {name !== undefined &&
          (renaming ? (
            <ScalarInput
              initial={String(name)}
              label={`Name of the key ${what}`}
              invalid={error !== undefined}
              className="max-w-[45%]"
              onSettle={rename}
              onCancel={() => {
                setRenaming(false)
                setError(undefined)
              }}
            />
          ) : (
            <span
              title={String(name)}
              className={cn(
                "flex max-w-[45%] items-center text-muted-foreground",
                keyed ? "min-w-8 pointer-coarse:min-w-13" : "min-w-[2ch]",
              )}
            >
              {keyed ? (
                <button
                  type="button"
                  aria-label={`Rename the key ${what}`}
                  onClick={() => setRenaming(true)}
                  className="min-h-6 min-w-6 rounded-sm text-left focus-ring transition-colors hover:bg-control-hover hover:text-foreground pointer-coarse:min-h-11 pointer-coarse:min-w-11"
                >
                  {/* With the key, so it stands by its name where the press is wider than both. */}
                  <span className="flex min-w-0">
                    <span className="min-w-0 truncate">{name}</span>
                    <span className="shrink-0 text-faint">:</span>
                  </span>
                </button>
              ) : (
                <>
                  <span className="min-w-0 truncate">{name}</span>
                  <span className="shrink-0 text-faint">:</span>
                </>
              )}
            </span>
          ))}
        {container ? (
          <span className="min-w-0 truncate text-faint">
            {node.kind === "array" ? "[ ]" : "{ }"} {nodeSize(node)}
          </span>
        ) : editing ? (
          <ScalarInput
            initial={scalarText(node, text)}
            label={`Value of ${what}`}
            invalid={error !== undefined}
            onSettle={settle}
            onCancel={() => {
              setEditing(false)
              setError(undefined)
            }}
          />
        ) : onChange ? (
          <button
            type="button"
            aria-label={`Edit ${what}`}
            onClick={() => setEditing(true)}
            className={cn(
              "min-h-6 min-w-6 rounded-sm text-left focus-ring transition-colors hover:bg-control-hover pointer-coarse:min-h-11 pointer-coarse:min-w-11",
              HUE[node.kind],
            )}
          >
            <span className="block truncate">
              <Scalar node={node} text={text} />
            </span>
          </button>
        ) : (
          <span className={cn("min-w-0 truncate", HUE[node.kind])}>
            <Scalar node={node} text={text} />
          </span>
        )}
        {!editing && !renaming && (
          <TreeActions menu={menu} label={`Actions for ${what}`} verbs={verbs} />
        )}
      </div>
      {error && (
        <p
          role="alert"
          className="font-sans text-hint text-destructive"
          style={{ paddingLeft: `min(${indent + 20}px, 20%)` }}
        >
          {error}
        </p>
      )}
      {container && open && (
        <div>
          {children.slice(0, shown).map((child, at) => (
            <Node
              key={child.key}
              node={child.node}
              menu={menu}
              name={child.name}
              text={text}
              label={label}
              path={[...path, child.name]}
              depth={depth + 1}
              expand={expand}
              parent={node}
              index={at}
              onChange={onChange}
            />
          ))}
          {children.length > shown && (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              onClick={() => setShown(shown + PAGE)}
              className="font-sans text-hint text-muted-foreground hover:text-foreground pointer-coarse:h-11"
              style={{ marginLeft: `min(${indent + 34}px, 20%)` }}
            >
              Show {Math.min(PAGE, children.length - shown).toLocaleString()} more of{" "}
              {children.length.toLocaleString()}
            </Button>
          )}
          {adding && onChange && (
            <AddRow
              keyed={node.kind === "object"}
              indent={indent + 14}
              onAdd={(literal, key) => {
                const added = addChild(text, node, literal, key)
                if (!added.ok) return added.error
                setAdding(false)
                // The new entry is the last: it is drawn, however long the level is.
                setShown(Math.max(shown, children.length + 1))
                onChange(added.text)
                return undefined
              }}
              onCancel={() => setAdding(false)}
            />
          )}
        </div>
      )}
    </div>
  )
}

/** A scalar as its row prints it: a string in its quotes and cut, a number digit for digit. */
function Scalar({ node, text }: { node: JsonNode; text: string }) {
  if (node.kind === "string") {
    return JSON.stringify(node.value.length > CLAMP ? `${node.value.slice(0, CLAMP)}…` : node.value)
  }
  return text.slice(node.start, node.end)
}

const FIELD =
  "min-w-0 flex-1 rounded-sm px-1 py-0 font-id sm:pointer-fine:h-6 sm:pointer-fine:text-xs"

/** One value being typed: Enter or leaving the field settles it, Escape puts it back. */
function ScalarInput({
  initial,
  label,
  invalid,
  className,
  onSettle,
  onCancel,
}: {
  initial: string
  label: string
  invalid: boolean
  className?: string
  onSettle: (typed: string) => void
  onCancel: () => void
}) {
  const [draft, setDraft] = useState(initial)
  // Enter settles and takes the field away, and a field taken away loses the
  // focus: the same text is handed over once, not once for each.
  const handed = useRef<string | null>(null)
  const settle = () => {
    if (handed.current === draft) return
    handed.current = draft
    onSettle(draft)
  }
  return (
    <Input
      autoFocus
      value={draft}
      aria-label={label}
      aria-invalid={invalid || undefined}
      spellCheck={false}
      autoComplete="off"
      className={cn(FIELD, className)}
      onFocus={(event) => event.currentTarget.select()}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={settle}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.preventDefault()
          settle()
        } else if (event.key === "Escape") {
          // The field's, not the panel's: Escape here only gives the edit up.
          event.stopPropagation()
          onCancel()
        }
      }}
    />
  )
}

/** The row a new key or item is typed in, at the end of its container. */
function AddRow({
  keyed,
  indent,
  onAdd,
  onCancel,
}: {
  /** The container is an object: the value needs a key. */
  keyed: boolean
  indent: number
  /** Adds the entry, or answers why it cannot be added. */
  onAdd: (literal: string, key?: string) => string | undefined
  onCancel: () => void
}) {
  const [key, setKey] = useState("")
  const [value, setValue] = useState("")
  const [error, setError] = useState<string>()
  const submit = () => {
    if (keyed && key === "") {
      setError("A key needs a name")
      return
    }
    const read = scalarLiteral(value)
    if (!read.ok) {
      setError(read.error)
      return
    }
    setError(onAdd(read.literal, keyed ? key : undefined))
  }
  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key !== "Escape") return
    event.stopPropagation()
    onCancel()
  }
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault()
        submit()
      }}
    >
      <div
        className="flex min-h-6 min-w-0 items-center gap-1 pr-1"
        style={{ paddingLeft: `min(${indent + 20}px, 20%)` }}
      >
        {keyed && (
          <Input
            autoFocus
            value={key}
            aria-label="New key"
            placeholder="key"
            spellCheck={false}
            autoComplete="off"
            className={cn(FIELD, "max-w-28")}
            onChange={(event) => setKey(event.target.value)}
            onKeyDown={onKeyDown}
          />
        )}
        <Input
          autoFocus={!keyed}
          value={value}
          aria-label="New value"
          placeholder="value"
          spellCheck={false}
          autoComplete="off"
          className={FIELD}
          onChange={(event) => setValue(event.target.value)}
          onKeyDown={onKeyDown}
        />
        <IconAction type="submit" label="Add" size="icon-xs" className="pointer-coarse:size-11">
          <Check className="size-3" />
        </IconAction>
        <IconAction
          type="button"
          label="Cancel"
          size="icon-xs"
          className="pointer-coarse:size-11"
          onClick={onCancel}
        >
          <Cross className="size-3" />
        </IconAction>
      </div>
      {error && (
        <p
          role="alert"
          className="font-sans text-hint text-destructive"
          style={{ paddingLeft: `min(${indent + 20}px, 20%)` }}
        >
          {error}
        </p>
      )}
    </form>
  )
}
