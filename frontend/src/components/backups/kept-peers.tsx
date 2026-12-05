"use client"

import { del, get } from "@/lib/api"
import { bytes, plural, relativeTime } from "@/lib/format"
import type { BackupKeptPeer } from "@/lib/types"
import { usePoll } from "@/hooks/use-poll"
import type { useConfirm } from "@/components/confirm-dialog"
import { Trash } from "@/components/icons"
import { Panel, PanelBody, PanelHeader } from "@/components/panel"
import { Row, RowList } from "@/components/row-list"
import { VerbMenu, type Verb } from "@/components/verbs"
import { keptReading } from "@/components/backups/shared"
import { Notice } from "@/components/state"

type Confirm = ReturnType<typeof useConfirm>["confirm"]

/**
 * The other servers whose backups this one keeps, as a backup partner paired
 * in Just Hub: each writes, over SFTP on the tailnet, as an account of its own
 * that can do nothing else, into a folder of its own. Their archives are
 * encrypted to the sender's key, so here they are only sizes and times.
 *
 * Nothing is drawn while this server keeps nothing for anyone. Removing one
 * here is for when no hub will send the removal: it takes away the account,
 * its key and its SSH rule, and on the second verb the folder too.
 */
export function KeptPeersPanel({ admin, confirm }: { admin: boolean; confirm: Confirm }) {
  const peers = usePoll(
    (signal) => get<{ kept: BackupKeptPeer[] }>("/backups/peers", undefined, signal),
    60_000,
  )
  const kept = peers.data?.kept ?? []
  if (kept.length === 0) return null

  const remove = (peer: BackupKeptPeer, purge: boolean) =>
    confirm({
      title: purge ? "Remove partner and its backups" : "Remove backup partner",
      confirmLabel: "Remove",
      description: purge ? (
        <p>
          <b>{peer.name || peer.sender}</b> can no longer write here: the account{" "}
          <span className="font-mono">{peer.user}</span>, its key and its SSH rule are removed, and
          the archives it kept here are deleted. Its own jobs fail until it is paired with another
          server.
        </p>
      ) : (
        <p>
          <b>{peer.name || peer.sender}</b> can no longer write here: the account{" "}
          <span className="font-mono">{peer.user}</span>, its key and its SSH rule are removed. The
          archives stay in <span className="font-mono">{peer.folder}</span>, owned by root.
        </p>
      ),
      action: async (c) => {
        await del(`/backups/peers/${encodeURIComponent(peer.sender)}?purge=${purge}`, {
          confirm: c,
        })
        peers.refresh()
      },
    })

  const verbs = (peer: BackupKeptPeer): Verb[] =>
    admin
      ? [
          {
            key: "remove",
            label: "Remove partner",
            icon: Trash,
            danger: true,
            run: () => void remove(peer, false),
          },
          {
            key: "purge",
            label: "Remove partner and its backups",
            icon: Trash,
            danger: true,
            run: () => void remove(peer, true),
          },
        ]
      : []

  return (
    <Panel plain>
      <PanelHeader
        title="Kept for other servers"
        actions={
          <span className="numeric text-hint text-muted-foreground">
            {plural(kept.length, "server")}
          </span>
        }
      />
      <PanelBody flush className="pt-3">
        {kept[0].paused && (
          <Notice title="Partners cannot write here now" tone="warning" className="mb-3">
            {kept[0].paused} Their own jobs fail until then, and this server&apos;s own data is kept
            safe first.
          </Notice>
        )}
        <RowList>
          {kept.map((peer) => (
            <Row
              key={peer.sender}
              title={peer.name || peer.sender}
              subtitle={`${peer.user} · ${peer.folder}`}
              mono
              trailing={
                <>
                  <span className="numeric text-hint text-muted-foreground">
                    {keptReading(peer, bytes, relativeTime)}
                  </span>
                  {admin && <VerbMenu verbs={verbs(peer)} label={`Actions for ${peer.user}`} />}
                </>
              }
            />
          ))}
        </RowList>
      </PanelBody>
    </Panel>
  )
}
