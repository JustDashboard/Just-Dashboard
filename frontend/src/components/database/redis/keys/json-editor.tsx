"use client"

import { useState } from "react"
import { Copy, FloppyDisk, Pencil, Plus, Trash } from "@/components/icons"
import { errorMessage } from "@/lib/api"
import { copyText } from "@/lib/clipboard"
import { bytes } from "@/lib/format"
import { notify } from "@/lib/toast"
import { useMemoryDraft, useMemoryState } from "@/lib/view-state"
import { usePoll } from "@/hooks/use-poll"
import { cn } from "@/lib/utils"
import { CodeEditor } from "@/components/code-editor"
import { Field, FormFact } from "@/components/form"
import { PaneFooter } from "@/components/panel"
import { ErrorState, EmptyState } from "@/components/state"
import { LoadingRows } from "@/components/loading"
import { ViewTabs } from "@/components/tabs"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { EngineMark, VALUE_KIND_CLASS, jsonPath } from "@/components/database/kit"
import {
  TreeActions,
  TreeDisclosure,
  treeCopyVerbs,
  useTreeMenu,
} from "@/components/database/tree-controls"
import { redisDelete, redisJson, redisWrite } from "@/components/database/redis/api"
import { bytesId, bytesLabel } from "@/components/database/redis/bytes"
import { EditorStrip } from "@/components/database/redis/keys/editor-parts"
import {
  definitePath,
  nodeSize,
  parseJsonDoc,
  printJsonDoc,
  type BareJsonNode as JsonNode,
} from "@/components/database/kit/json-doc"
import type { KeyEditorProps } from "@/components/database/redis/keys/key-pane"
import { MemberDialog } from "@/components/database/redis/keys/member-dialog"

/** How many entries of one object or array are drawn before the rest are asked for. */
const PAGE = 100
const CLAMP = 240

type Segment = string | number

type TextDraft = { key: string; path: string; value: string }

/** A change being typed: a value replaced at a path, or one added under it. */
type Draft = {
  path: string
  /** Adding to an object asks for the new key; to an array, nothing more. */
  adding?: "object" | "array"
  key: string
  text: string
  /** The array being added to, so the new item is written after its last. */
  into?: JsonNode
}

/**
 * A JSON document: a tree to read and change a place at a time, or the whole
 * text.
 *
 * Every change is written to the path it is made at, so editing one field of
 * a large document sends that field and not the document. The document is
 * read and written as text — a number keeps every digit it was stored with,
 * and the keys keep their order. A path can narrow what is read; where it
 * matches more than one place there is no single address to write to, and
 * the matches are shown to read.
 */
export function JsonEditor({ redis, name, meta, epoch, onChanged, confirm }: KeyEditorProps) {
  const { target, db, engine, canWrite, canDestroy } = redis
  const menu = useTreeMenu()
  // A document can contain secrets. Like a string, keep only recent edits in tab memory.
  // The key's own reading already knows the database when the connection omitted it.
  const key = `${meta.db}:${bytesId(name)}`
  const [texts, setTexts] = useMemoryDraft<TextDraft[]>(
    `databases.${target.id}.redis.jsonDrafts`,
    [],
  )
  const recent = canWrite && texts.find((entry) => entry.key === key)
  const [view, setView] = useState<"tree" | "text">(recent ? "text" : "tree")
  const [path, setPath] = useState(recent ? recent.path : "$")
  const [typedPath, setTypedPath] = useState(path)
  // Back can reopen the key before its previous editor finishes saving. A mounted
  // editor keeps its text while the write runs. A new one waits for the next read.
  const [writes, setWrites] = useMemoryState<TextDraft[]>(
    `databases.${target.id}.redis.jsonWrites`,
    [],
  )
  const writing = writes.some((entry) => entry.key === key)
  const [revision, setRevision] = useState(0)
  const read = usePoll(
    (signal) => redisJson(target, name, path, signal),
    0,
    [target.id, target.db, bytesId(name), path, epoch, revision],
    // Added to an array, an item is written back with the whole of what was read.
    { enabled: !writing, remember: false },
  )
  const [draft, setDraft] = useState<Draft | null>(null)
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [refused, setRefused] = useState("")

  const matches = read.data?.matches
  const json = read.data?.info.json
  const single = definitePath(path) && matches?.length === 1
  const root = single ? matches[0] : undefined
  const editable = canWrite && single && read.data?.info.db === meta.db
  const whole = root ? printJsonDoc(root, 2) : ""
  const here = (entry: TextDraft) => entry.key === key && entry.path === path
  const text = editable ? texts.find(here) : undefined
  const shownText = text?.value ?? whole
  const dirty = shownText !== whole
  const setText = (value: string) => {
    if (!editable) return
    setTexts((held) => {
      const rest = held.filter((entry) => !here(entry))
      // During a save even the old server value can be a new edit.
      return value === whole && !writing ? rest : [{ key, path, value }, ...rest.slice(0, 11)]
    })
  }
  // A late save can only release the exact draft that it sent.
  const discardText = () => setTexts((held) => held.filter((entry) => entry !== text))

  const written = () => {
    read.refresh()
    onChanged()
  }

  const begin = (next: Draft) => {
    setDraft(next)
    setRefused("")
    setOpen(true)
  }

  const typed = draft ? parseJsonDoc(draft.text) : null

  const save = async () => {
    if (!editable || !draft || !typed || busy) return
    setBusy(true)
    setRefused("")
    try {
      if (draft.adding === "array" && draft.into?.kind === "array") {
        // RedisJSON has no "set past the end": the array is written back with
        // the new item after its last.
        await redisWrite(target, {
          key: name,
          type: "json",
          path: draft.path,
          value: printJsonDoc({ kind: "array", items: [...draft.into.items, typed] }),
        })
      } else {
        await redisWrite(target, {
          key: name,
          type: "json",
          path:
            draft.adding === "object"
              ? `${draft.path}${jsonPath([draft.key]).slice(1)}`
              : draft.path,
          value: draft.text,
        })
      }
      setOpen(false)
      setDraft(null)
      written()
    } catch (err) {
      setRefused(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  const saveText = async () => {
    if (!editable || !text || !dirty || busy || writing) return
    if (!parseJsonDoc(shownText)) {
      notify.error("Not saved", undefined, { description: "The text is not valid JSON." })
      return
    }
    setBusy(true)
    setWrites((held) => [...held, text])
    try {
      await redisWrite(target, { key: name, type: "json", path, value: shownText })
      // Invalidate the pre-save reading even if the new read fails.
      setRevision((value) => value + 1)
      discardText()
      onChanged()
      notify.success("Document saved")
    } catch (err) {
      notify.error("Could not save the document", err)
    } finally {
      setWrites((held) => held.filter((entry) => entry !== text))
      setBusy(false)
    }
  }

  const remove = (at: string) =>
    confirm({
      title: "Remove from document",
      subject: {
        mark: <EngineMark engine={engine} size="sm" />,
        name: <span className="font-id">{at}</span>,
        facts: (
          <>
            <FormFact label="Of" mono>
              {bytesLabel(name)}
            </FormFact>
            <FormFact label="In">db{db}</FormFact>
          </>
        ),
      },
      description: "What is at this path is removed from the document, with everything under it.",
      confirmLabel: "Remove",
      action: async () => {
        await redisDelete(target, { key: name, path: at })
      },
      onDone: written,
    })

  const actions: NodeActions | undefined = editable
    ? {
        edit: (at, node) => begin({ path: at, key: "", text: printJsonDoc(node, 2) }),
        add: (at, node) =>
          begin({
            path: at,
            adding: node.kind === "array" ? "array" : "object",
            key: "",
            text: "",
            into: node,
          }),
        remove: canDestroy ? remove : undefined,
      }
    : undefined

  return (
    <>
      <EditorStrip className="py-0">
        <ViewTabs
          mode="buttons"
          label="How the document is read"
          className="self-stretch"
          value={view}
          onValueChange={setView}
          views={[
            { key: "tree", label: "Tree" },
            { key: "text", label: "Text" },
          ]}
        />
        <form
          className="flex items-center gap-1.5"
          onSubmit={(event) => {
            event.preventDefault()
            setPath(typedPath.trim() || "$")
          }}
        >
          <label htmlFor="redis-json-path" className="text-hint text-muted-foreground">
            Path
          </label>
          <Input
            id="redis-json-path"
            value={typedPath}
            spellCheck={false}
            autoComplete="off"
            onChange={(event) => setTypedPath(event.target.value)}
            className="h-7 w-44 px-2 font-mono text-xs sm:h-7 sm:text-xs"
          />
          {typedPath.trim() !== path && (
            <Button type="submit" size="xs" variant="outline">
              Read
            </Button>
          )}
        </form>
        {/* One group, as over a string: what does not fit beside the path wraps
            together and stays against the right edge. */}
        <div className="ml-auto flex flex-wrap items-center justify-end gap-x-2 gap-y-1 py-1.5">
          {dirty && (
            <>
              <span className="text-hint font-medium text-git-modified">Unsaved changes</span>
              <Button size="xs" variant="ghost" disabled={busy} onClick={discardText}>
                Revert
              </Button>
            </>
          )}
          {root && (
            <Button
              size="xs"
              variant="ghost"
              onClick={() => void copyText(shownText, "Document copied")}
            >
              <Copy />
              Copy
            </Button>
          )}
          {view === "text" && editable && (
            <Button size="xs" pending={busy} disabled={!dirty} onClick={saveText}>
              <FloppyDisk />
              Save
            </Button>
          )}
        </div>
      </EditorStrip>

      {read.error && !read.data ? (
        <ErrorState retryable error={read.error} onRetry={read.refresh} className="m-3" />
      ) : !read.data ? (
        <LoadingRows rows={6} className="p-3" />
      ) : json?.tooLarge ? (
        <EmptyState
          className="min-h-0 flex-1"
          title={`This document is ${bytes(json.bytes)}`}
          description="It is too large to read whole. Give a path above to read a part of it, such as $.items[0]."
        />
      ) : !matches || matches.length === 0 ? (
        <EmptyState
          className="min-h-0 flex-1"
          title="Nothing is at that path"
          description={`${path} matches no place in the document.`}
          action={
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                setTypedPath("$")
                setPath("$")
              }}
            >
              Read the whole document
            </Button>
          }
        />
      ) : view === "text" && single ? (
        <CodeEditor
          key={path}
          className="min-h-0 flex-1"
          language="json"
          value={shownText}
          readOnly={!editable}
          wordWrap
          onChange={setText}
          onSave={saveText}
        />
      ) : (
        <div
          data-slot="redis-json-tree"
          className="min-h-0 flex-1 overflow-auto p-2 font-mono text-xs leading-relaxed"
        >
          {single ? (
            <Node node={matches[0]} base={path} path={[]} depth={0} menu={menu} actions={actions} />
          ) : (
            matches.map((match, index) => (
              <div key={index}>
                <p className="px-1 pt-2 pb-1 font-sans text-hint text-muted-foreground">
                  Match {index + 1} of {matches.length}
                </p>
                <Node node={match} base={path} path={[]} depth={0} menu={menu} />
              </div>
            ))
          )}
        </div>
      )}

      <PaneFooter className="gap-x-4 px-3 text-hint text-muted-foreground">
        <span className="numeric">{json ? bytes(json.bytes) : ""}</span>
        <span className="min-w-0 flex-1 truncate">
          {matches && !single && matches.length > 0
            ? "A path that matches several places is read, not edited."
            : ""}
        </span>
      </PaneFooter>

      {editable && draft && (
        <MemberDialog
          open={open}
          onOpenChange={setOpen}
          onCancel={() => {
            setOpen(false)
            setDraft(null)
          }}
          title={draft.adding ? "Add to document" : "Edit value"}
          name={name}
          type="ReJSON-RL"
          db={db}
          command={draft.adding ? "Add" : "Save value"}
          onSubmit={save}
          busy={busy}
          error={refused}
          disabled={!typed || (draft.adding === "object" && draft.key === "")}
          size="lg"
        >
          <p className="font-id text-hint text-muted-foreground">
            {draft.adding === "array" ? `${draft.path} — a new last item` : draft.path}
          </p>
          {draft.adding === "object" && (
            <Field label="Key" htmlFor="redis-json-key">
              <Input
                id="redis-json-key"
                value={draft.key}
                spellCheck={false}
                autoComplete="off"
                className="font-id"
                onChange={(event) => setDraft({ ...draft, key: event.target.value })}
              />
            </Field>
          )}
          <Field
            label="Value, as JSON"
            htmlFor="redis-json-value"
            hint='Text goes in quotes: "paid". A number, true, false, null, an object or an array goes as it is.'
            error={draft.text.trim() !== "" && !typed ? "That is not valid JSON." : undefined}
          >
            <Textarea
              id="redis-json-value"
              value={draft.text}
              spellCheck={false}
              className="max-h-96 min-h-28 font-mono text-xs sm:text-xs"
              onChange={(event) => setDraft({ ...draft, text: event.target.value })}
            />
          </Field>
        </MemberDialog>
      )}
    </>
  )
}

type NodeActions = {
  edit: (path: string, node: JsonNode) => void
  add: (path: string, node: JsonNode) => void
  remove?: (path: string) => void
}

const KIND_CLASS: Record<JsonNode["kind"], string> = {
  object: "text-faint",
  array: "text-faint",
  string: VALUE_KIND_CLASS.string,
  number: VALUE_KIND_CLASS.number,
  boolean: VALUE_KIND_CLASS.boolean,
  null: VALUE_KIND_CLASS.null,
}

function leafText(node: JsonNode): string {
  if (node.kind === "string") {
    return JSON.stringify(node.value.length > CLAMP ? `${node.value.slice(0, CLAMP)}…` : node.value)
  }
  return printJsonDoc(node)
}

function Node({
  name,
  node,
  base,
  path,
  depth,
  menu,
  actions,
}: {
  /** The key or position this value sits under; absent for the document itself. */
  name?: Segment
  node: JsonNode
  /** The path the document was read at, which every place under it is addressed from. */
  base: string
  path: Segment[]
  depth: number
  menu: boolean
  actions?: NodeActions
}) {
  const container = node.kind === "object" || node.kind === "array"
  const [open, setOpen] = useState(depth < 2)
  const [shown, setShown] = useState(PAGE)
  const at = `${base}${jsonPath(path).slice(1)}`
  const label = name ?? "the document"
  const children: [Segment, JsonNode][] =
    node.kind === "object"
      ? node.entries.map((entry) => [entry.key, entry.value])
      : node.kind === "array"
        ? node.items.map((item, index) => [index, item])
        : []

  const verbs = treeCopyVerbs(
    label,
    () => at,
    () => (node.kind === "string" ? node.value : printJsonDoc(node, 2)),
  )
  if (actions) {
    if (container) {
      verbs.push({
        key: "add",
        label: `Add to ${label}`,
        short: node.kind === "object" ? "Add key" : "Add item",
        icon: Plus,
        run: () => actions.add(at, node),
      })
    }
    verbs.push({
      key: "edit",
      label: `Edit ${label}`,
      short: "Edit",
      icon: Pencil,
      run: () => actions.edit(at, node),
    })
    if (actions.remove && path.length > 0) {
      verbs.push({
        key: "remove",
        label: `Remove ${label}`,
        short: "Remove",
        icon: Trash,
        danger: true,
        run: () => actions.remove?.(at),
      })
    }
  }

  return (
    <div>
      <div
        className="group/row flex min-h-6 min-w-0 items-center gap-1 rounded-sm pr-1 hover:bg-row-hover pointer-coarse:min-h-11"
        style={{ paddingLeft: `clamp(2px, 100% - 14rem, ${depth * 14 + 2}px)` }}
      >
        {container ? (
          <TreeDisclosure
            expanded={open}
            label={`${open ? "Collapse" : "Expand"} ${label}`}
            onClick={() => setOpen(!open)}
          />
        ) : (
          <span className="size-6 shrink-0 pointer-coarse:size-11" />
        )}
        {name !== undefined && (
          <span
            className="flex max-w-[45%] min-w-0 items-center text-muted-foreground"
            title={String(name)}
          >
            <span className="min-w-0 truncate">{name}</span>
            <span className="text-faint">:</span>
          </span>
        )}
        <span className={cn("min-w-0 truncate", KIND_CLASS[node.kind])}>
          {container
            ? `${node.kind === "array" ? "[ ]" : "{ }"} ${nodeSize(node)}`
            : leafText(node)}
        </span>
        <TreeActions menu={menu} label={`Actions for ${label}`} verbs={verbs} />
      </div>
      {container && open && (
        <div>
          {children.slice(0, shown).map(([key, child], index) => (
            <Node
              // By position: a document may hold the same key twice.
              key={index}
              name={key}
              node={child}
              base={base}
              path={[...path, key]}
              depth={depth + 1}
              menu={menu}
              actions={actions}
            />
          ))}
          {children.length > shown && (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              onClick={() => setShown(shown + PAGE)}
              className="font-sans text-hint text-muted-foreground hover:text-foreground pointer-coarse:h-11"
              style={{ marginLeft: `min(${(depth + 1) * 14 + 22}px, 20%)` }}
            >
              Show {Math.min(PAGE, children.length - shown).toLocaleString()} more of{" "}
              {children.length.toLocaleString()}
            </Button>
          )}
        </div>
      )}
    </div>
  )
}
