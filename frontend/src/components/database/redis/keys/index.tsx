"use client"

import { useState } from "react"
import { Key, Layers } from "@/components/icons"
import { useViewState } from "@/lib/view-state"
import { useConfirm } from "@/components/confirm-dialog"
import { PaneBar } from "@/components/phone-panes"
import { EmptyState, Notice } from "@/components/state"
import { EngineMark, SectionFrame } from "@/components/database/kit"
import { keyFromAddress, keyToAddress } from "@/components/database/redis/bytes"
import { BulkDialog } from "@/components/database/redis/keys/bulk"
import { KeyPane } from "@/components/database/redis/keys/key-pane"
import { KeyRail, useKeyWalk, type RailView } from "@/components/database/redis/keys/key-rail"
import { Keyspace } from "@/components/database/redis/keys/keyspace"
import { NewKeyDialog } from "@/components/database/redis/keys/new-key"
import type { RedisBytes } from "@/components/database/redis/types"
import { useFocusTrail } from "@/hooks/use-focus-return"
import { useRedis } from "@/components/database/redis/use-redis"
import {
  NOTICE_ON_A_WORKBENCH,
  WorkbenchFrame,
  WorkbenchMain,
  WorkbenchSide,
  sideVerbs,
  useSideColumn,
} from "@/components/database/workbench/chrome"

/**
 * The key browser: the keys of one logical database beside the one that is
 * open.
 *
 * One frame, two columns with a hairline between them — the rail finds a key
 * (which database, a pattern, a type, as a tree of namespaces or a list) and
 * the pane reads and edits it with the editor its type calls for. Which
 * database and which key are in the address, so a pasted link opens on the
 * same key and Back returns to the one before.
 *
 * The readings a report page would carry as tiles are where the reader is
 * already looking: key counts per database in the picker, per type on the
 * chips, per namespace in the tree, and how far the scan has come at the
 * rail's foot. A workbench has no row of tiles above it. While no key is
 * open, the pane where one would be says what the database is made of — the
 * same walk the tree drew, read as figures, a composition by type and the
 * largest namespaces — so the page is never a list beside an empty half.
 */
export function RedisKeys() {
  const redis = useRedis()
  const { id, db, server, selection, param, goto, select, engine, canWrite } = redis
  const { confirm, dialog } = useConfirm()
  useFocusTrail()

  const selected = keyFromAddress(selection.key, param("keyB64"))
  const [epoch, setEpoch] = useState(0)
  const refresh = () => setEpoch((n) => n + 1)

  const [creating, setCreating] = useState(false)
  const [bulk, setBulk] = useState(false)

  // The rail beside the key where the frame has room for both, and over it
  // where it has not: a phone shows the keys until one is opened, then the
  // key. The rule and the widths are every database workbench's.
  const { frame, column } = useSideColumn("databases.redis.rail")
  const wide = column.beside
  const [railShown, setRailShown] = useViewState(`databases.${id}.redis.rail`, true)
  // On a phone the frame shows one pane at a time, with a bar at its foot:
  // the keys while none is open, then the key. Closing a key goes back to
  // the keys; the bar's other stop is then what the database is made of.
  const selectedKey = selected === undefined ? "" : JSON.stringify(selected)
  const [railOver, setRailOver] = useState(selected === undefined)
  const [heldKey, setHeldKey] = useState(selectedKey)
  if (heldKey !== selectedKey) {
    setHeldKey(selectedKey)
    setRailOver(selected === undefined)
  }
  const railVisible = wide ? railShown : railOver

  // How the rail is arranged, and the walk its tree is drawn from. Both are
  // held here because the pane reads the walk too: with no key open it says
  // what the database is made of, from the scan the tree already paid for.
  const [arranged, setView] = useViewState<RailView>(`databases.${id}.redis.view`, "tree")
  // An engine with no namespace walk has only the list.
  const tree = engine.can("keyTree")
  const view: RailView = tree ? arranged : "list"
  const walk = useKeyWalk(
    redis,
    epoch,
    // Walked for the tree, and for the pane that reads it wherever that
    // pane is on screen: beside the list, or as a phone's second pane.
    tree && (view === "tree" || ((wide || !railOver) && selected === undefined)),
  )

  const open = (key: RedisBytes | undefined) => {
    setRailOver(false)
    // A key's address names its database too, so the link is the same key
    // wherever it is pasted — and a new history entry, so Back is the key
    // that was open before.
    goto("data", {
      db: db === undefined ? undefined : String(db),
      pattern: param("pattern"),
      type: param("type"),
      ...keyToAddress(key),
    })
  }
  const close = () => select(keyToAddress(undefined))

  const sentinel = server.data?.mode === "sentinel"

  return (
    <SectionFrame section="data">
      {dialog}
      {server.data?.notice && !sentinel && (
        <Notice title="This server is one node of a cluster" className={NOTICE_ON_A_WORKBENCH}>
          {server.data.notice}
        </Notice>
      )}
      {sentinel ? (
        // The head says which server this is; the frame under it has no keys
        // to hold.
        <WorkbenchFrame section="data" slot="redis-keys">
          <EmptyState
            mark={<EngineMark engine={engine} />}
            title="A sentinel holds no keys"
            description={server.data?.notice}
            className="min-h-0 flex-1 border-0"
          />
        </WorkbenchFrame>
      ) : (
        // One frame around the workbench: the head that says which database,
        // then the rail and the key as two columns of one working surface,
        // with a hairline between them.
        <WorkbenchFrame
          ref={frame}
          section="data"
          slot="redis-keys"
          menu={sideVerbs(column, railShown, "keys", () => setRailShown(!railShown))}
          bar={
            !wide && (
              <PaneBar<"keys" | "key">
                until="measured"
                label="Keys"
                active={railVisible ? "keys" : "key"}
                onPick={(pane) => setRailOver(pane === "keys")}
                stops={[
                  { key: "keys", label: "Keys", icon: <Key /> },
                  {
                    key: "key",
                    // Named for what is beside the keys: the open one, or
                    // what the database is made of.
                    label: selected !== undefined ? "Key" : "Keyspace",
                    icon: <Layers />,
                  },
                ]}
              />
            )
          }
        >
          {railVisible && (
            <WorkbenchSide column={column} label="Keys panel width">
              <KeyRail
                redis={redis}
                selected={selected}
                epoch={epoch}
                view={view}
                onView={setView}
                root={walk}
                onOpen={open}
                onRefresh={refresh}
                onNew={() => setCreating(true)}
                onBulk={() => setBulk(true)}
                saidBeside={wide && selected === undefined}
              />
            </WorkbenchSide>
          )}
          <WorkbenchMain covered={!wide && railVisible}>
            {selected !== undefined ? (
              <KeyPane
                // A key is one editor's worth of state: another key starts clean.
                // By the database the address names, not the one on screen: that
                // one is learned from the server a moment after the key opens,
                // and a pane that started again then would read the key twice —
                // the second time after its own first read had reset the key's
                // idle clock.
                key={`${redis.target.db ?? "own"}:${JSON.stringify(selected)}`}
                redis={redis}
                name={selected}
                confirm={confirm}
                onRail={refresh}
                onOpen={open}
                onClose={() => {
                  close()
                  refresh()
                }}
              />
            ) : (
              <Keyspace
                redis={redis}
                walk={walk}
                onNamespace={(pattern) => {
                  select({ pattern })
                  if (!wide) setRailOver(true)
                  else setRailShown(true)
                }}
              />
            )}
          </WorkbenchMain>
        </WorkbenchFrame>
      )}
      {canWrite && (
        <NewKeyDialog
          key={`${id}:${db ?? "configured"}`}
          redis={redis}
          open={creating}
          onOpenChange={setCreating}
          onCreated={(key) => {
            refresh()
            open(key)
          }}
        />
      )}
      {canWrite && (
        <BulkDialog
          redis={redis}
          open={bulk}
          onOpenChange={setBulk}
          confirm={confirm}
          onDone={() => {
            refresh()
          }}
        />
      )}
    </SectionFrame>
  )
}
