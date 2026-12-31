"use client"

import { bytes, duration, plural, relativeTime, timestamp } from "@/lib/format"
import { usePoll } from "@/hooks/use-poll"
import { Detail, DetailList } from "@/components/detail-list"
import { Panel, PanelBody, PanelHeader } from "@/components/panel"
import { EmptyNote } from "@/components/state"
import { LoadingPanel } from "@/components/loading"
import { Status } from "@/components/status-dot"
import { Tag } from "@/components/tag"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { readReplication } from "@/components/database/ops/performance-api"
import {
  FIT_COLUMN,
  Named,
  NoFigure,
  NotAvailable,
  Notes,
} from "@/components/database/ops/performance-parts"
import type {
  DbReplicaSource,
  DbReplication,
  DbReplicationSlot,
} from "@/components/database/ops/performance-types"
import { useDatabase } from "@/components/database/shell/database-context"
import { Read, Stale } from "@/components/database/kit/read"
import { cn } from "@/lib/utils"

/** How far behind something is. `-1` is the server's "unknown", which is not zero. */
function Lag({ seconds, size }: { seconds?: number; size?: number }) {
  const parts = [
    seconds !== undefined && seconds >= 0 ? duration(seconds) : undefined,
    size !== undefined && size >= 0 ? bytes(size) : undefined,
  ].filter(Boolean)
  if (parts.length === 0) return <span className="text-muted-foreground">not known here</span>
  const behind = (seconds ?? 0) > 0 || (size ?? 0) > 0
  return <span className="numeric">{behind ? parts.join(" · ") : "caught up"}</span>
}

/**
 * How this server's data reaches other servers, and how other servers' data
 * reaches it.
 *
 * It opens on what this server is — a primary, a replica or standing alone —
 * and how many replicas and slots follow it, then lists whichever sides it has:
 * the replicas connected to it with how far behind each is, the slots that
 * hold its log back for a consumer, what it publishes and subscribes to, and,
 * for a replica, the server it follows and whether both of its threads run.
 *
 * A slot nothing is reading keeps the log from being recycled until the disk
 * fills, so an inactive one is the reading to act on here. A server that
 * replicates nothing says so in a sentence, with the settings that would let
 * it; it is not an error.
 */
export function ReplicationView() {
  const { id, engine } = useDatabase()
  const replication = usePoll((signal) => readReplication(id, signal), 15_000, [id])
  return (
    <Panel aria-label="Replication">
      <PanelHeader title="Replication" actions={<Stale poll={replication} />} />
      <Read
        patience
        poll={replication}
        what="the replication state"
        locking={engine.can("locks")}
        skeleton={<LoadingPanel plain rows={5} />}
      >
        {(data) => {
          if (!data.supported) {
            return (
              <div className="pt-4">
                <NotAvailable
                  title={`${engine.label}'s replication is not read from here`}
                  reason={data.reason}
                />
              </div>
            )
          }
          const quiet =
            data.replicas.length === 0 &&
            data.slots.length === 0 &&
            data.publications.length === 0 &&
            data.subscriptions.length === 0 &&
            data.sources.length === 0
          return (
            <PanelBody className="animate-rise space-y-6">
              {!quiet && <RoleLine data={data} />}

              {quiet && (
                <EmptyNote>
                  This server is not replicating: nothing follows it, and it follows nothing.
                </EmptyNote>
              )}

              {data.sources.length > 0 && <Sources sources={data.sources} />}

              {data.replicas.length > 0 && (
                <Block title="Replicas">
                  <Table>
                    <TableHeader>
                      <TableRow className="hover:bg-transparent">
                        <TableHead>Replica</TableHead>
                        <TableHead className="px-2">State</TableHead>
                        <TableHead className="px-2">Behind</TableHead>
                        <TableHead className="px-2 @max-3xl:hidden">Replayed to</TableHead>
                        <TableHead className="@max-stack:hidden">Connected</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {data.replicas.map((replica, index) => (
                        <TableRow key={`${replica.name}:${replica.client}:${index}`}>
                          <TableCell className="py-2">
                            <span className="flex items-center gap-2">
                              {replica.name ? <Named name={replica.name} mono /> : <NoFigure />}
                              {replica.client && (
                                <span className="font-id text-hint text-muted-foreground">
                                  {replica.client}
                                </span>
                              )}
                            </span>
                          </TableCell>
                          <TableCell className="px-2 py-2">
                            <span className="flex items-center gap-2">
                              <Status
                                tone={replica.state === "streaming" ? "running" : "warning"}
                                label={replica.state || "unknown"}
                              />
                              {replica.syncState && <Tag>{replica.syncState}</Tag>}
                            </span>
                          </TableCell>
                          <TableCell className="px-2 py-2">
                            <Lag seconds={replica.lagSeconds} size={replica.lagBytes} />
                          </TableCell>
                          <TableCell className="px-2 py-2 font-id text-muted-foreground @max-3xl:hidden">
                            {replica.replayLsn || <NoFigure />}
                          </TableCell>
                          <TableCell
                            className="py-2 text-muted-foreground @max-stack:hidden"
                            title={timestamp(replica.since)}
                          >
                            {replica.since ? relativeTime(replica.since) : <NoFigure />}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </Block>
              )}

              {data.slots.length > 0 && <Slots slots={data.slots} />}

              {data.publications.length > 0 && (
                <Block title="Publications">
                  <Table>
                    <TableHeader>
                      <TableRow className="hover:bg-transparent">
                        <TableHead>Publication</TableHead>
                        <TableHead className="px-2">Tables</TableHead>
                        <TableHead className="px-2">Publishes</TableHead>
                        <TableHead className="@max-stack:hidden">Owner</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {data.publications.map((publication) => (
                        <TableRow key={publication.name}>
                          <TableCell className="py-2 font-id">{publication.name}</TableCell>
                          <TableCell className="numeric px-2 py-2">
                            {publication.allTables
                              ? "every table"
                              : publication.tables.toLocaleString()}
                          </TableCell>
                          <TableCell className="px-2 py-2">
                            <span className="flex flex-wrap gap-x-2.5">
                              {(["insert", "update", "delete", "truncate"] as const)
                                .filter((kind) => publication[kind])
                                .map((kind) => (
                                  <Tag key={kind}>{kind}</Tag>
                                ))}
                            </span>
                          </TableCell>
                          <TableCell className="py-2 @max-stack:hidden">
                            {publication.owner ? <Named name={publication.owner} /> : <NoFigure />}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </Block>
              )}

              {data.subscriptions.length > 0 && (
                <Block title="Subscriptions">
                  <Table>
                    <TableHeader>
                      <TableRow className="hover:bg-transparent">
                        <TableHead>Subscription</TableHead>
                        <TableHead className="px-2">State</TableHead>
                        <TableHead className="px-2">To</TableHead>
                        <TableHead className="@max-stack:hidden">Last message</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {data.subscriptions.map((subscription) => (
                        <TableRow key={subscription.name}>
                          <TableCell className="py-2 font-id">{subscription.name}</TableCell>
                          <TableCell className="px-2 py-2">
                            <Status
                              tone={
                                !subscription.enabled
                                  ? "stopped"
                                  : subscription.running
                                    ? "running"
                                    : "warning"
                              }
                              label={
                                !subscription.enabled
                                  ? "Disabled"
                                  : subscription.running
                                    ? "Receiving"
                                    : "Not running"
                              }
                            />
                          </TableCell>
                          <TableCell className="px-2 py-2 font-id">
                            {subscription.publications.join(", ")}
                          </TableCell>
                          <TableCell
                            className="py-2 text-muted-foreground @max-stack:hidden"
                            title={timestamp(subscription.lastMessage)}
                          >
                            {subscription.lastMessage ? (
                              relativeTime(subscription.lastMessage)
                            ) : (
                              <NoFigure />
                            )}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </Block>
              )}

              {data.facts && Object.keys(data.facts).length > 0 && (
                <section className="space-y-2">
                  <p className="eyebrow">Settings that decide it</p>
                  <DetailList>
                    {Object.entries(data.facts)
                      .sort(([a], [b]) => a.localeCompare(b))
                      .map(([name, value]) => (
                        <Detail key={name} label={<span className="font-id">{name}</span>}>
                          <span className="font-id wrap-anywhere">{value || "(empty)"}</span>
                        </Detail>
                      ))}
                  </DetailList>
                </section>
              )}

              <Notes notes={data.notes} />
            </PanelBody>
          )
        }}
      </Read>
    </Panel>
  )
}

const ROLE: Record<DbReplication["role"], string> = {
  primary: "Primary",
  replica: "Replica",
  standalone: "Standalone",
  "": "Server",
}

/**
 * What the server is in the chain, in one line over the tables that say the
 * rest: its role, how many replicas follow it, and how many slots hold its log,
 * with those nothing reads called out, since they are what to act on here.
 */
function RoleLine({ data }: { data: DbReplication }) {
  const idle = data.slots.filter((slot) => !slot.active).length
  return (
    <p
      data-slot="replication-role"
      className="flex flex-wrap items-center gap-x-3 gap-y-1 text-body"
    >
      <span className="font-medium">{ROLE[data.role] ?? data.role}</span>
      <span className="numeric text-muted-foreground">
        {[
          data.sources.length > 0 ? `follows ${plural(data.sources.length, "server")}` : undefined,
          plural(data.replicas.length, "replica"),
          data.slots.length > 0 ? plural(data.slots.length, "slot") : undefined,
        ]
          .filter(Boolean)
          .join(" · ")}
      </span>
      {idle > 0 && <Status tone="warning" label={`${plural(idle, "slot")} with no reader`} />}
    </p>
  )
}

/** A named table inside the view, bled to the panel's edge like the tables of the views beside it. */
function Block({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="space-y-1">
      <p className="eyebrow">{title}</p>
      {/* A container: the tables inside give up a column by this block's
          width, not the window's. The three left on a phone stand closer, and
          the last of them ends at the page's edge. */}
      <div
        className={cn(
          "@container @max-stack:[&_tr>*:first-child]:pr-2 @max-stack:[&_tr>*:nth-child(3)]:pr-0",
          FIT_COLUMN,
        )}
      >
        {children}
      </div>
    </section>
  )
}

function Slots({ slots }: { slots: DbReplicationSlot[] }) {
  return (
    <Block title="Slots">
      <Table>
        <TableHeader>
          <TableRow className="hover:bg-transparent">
            <TableHead>Slot</TableHead>
            <TableHead className="px-2">Read by</TableHead>
            <TableHead className="px-2 text-right">Log held back</TableHead>
            <TableHead className="@max-stack:hidden">Kind</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {slots.map((slot) => (
            <TableRow key={slot.name}>
              <TableCell className="py-2 font-id">{slot.name}</TableCell>
              <TableCell className="px-2 py-2">
                {/* An idle slot keeps the log from being recycled: it is the
                    reading this table exists for. */}
                <Status
                  tone={slot.active ? "running" : "warning"}
                  label={slot.active ? "A reader" : "Nothing — it holds the log"}
                />
              </TableCell>
              <TableCell className="numeric px-2 py-2 text-right">
                {slot.retainedBytes < 0 ? <NoFigure /> : bytes(slot.retainedBytes)}
              </TableCell>
              <TableCell className="py-2 @max-stack:hidden">
                <span className="flex flex-wrap items-center gap-x-2.5">
                  {slot.type && <Tag>{slot.type}</Tag>}
                  {slot.plugin && <Tag mono>{slot.plugin}</Tag>}
                  {slot.temporary && <Tag>temporary</Tag>}
                  {slot.walStatus && slot.walStatus !== "reserved" && (
                    <Tag tone={slot.walStatus === "lost" ? "danger" : "warning"}>
                      {slot.walStatus}
                    </Tag>
                  )}
                </span>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </Block>
  )
}

/** The server this one follows: where it is, whether both halves of the link run, how far behind. */
function Sources({ sources }: { sources: DbReplicaSource[] }) {
  return (
    <section className="space-y-3">
      <p className="eyebrow">Follows</p>
      {sources.map((source, index) => {
        const up = source.ioRunning && source.sqlRunning
        return (
          <div key={`${source.channel}:${index}`} className="space-y-2">
            <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-body">
              <span className="font-id font-medium">
                {source.host ?? "unknown"}
                {source.port ? `:${source.port}` : ""}
              </span>
              <Status
                tone={up ? "running" : "danger"}
                label={
                  up
                    ? "Receiving and applying"
                    : !source.ioRunning && !source.sqlRunning
                      ? "Stopped"
                      : source.ioRunning
                        ? "Receiving, not applying"
                        : "Applying, not receiving"
                }
              />
              {source.channel && <Tag mono>{source.channel}</Tag>}
            </p>
            <DetailList>
              <Detail label="Behind">
                <Lag seconds={source.lagSeconds} />
              </Detail>
              {source.user && <Detail label="Signs in as">{source.user}</Detail>}
              {source.state && <Detail label="State">{source.state}</Detail>}
              {source.position && (
                <Detail label="Position" className="font-id wrap-anywhere">
                  {source.position}
                </Detail>
              )}
              {source.gtid && (
                <Detail label="GTID" className="font-mono wrap-anywhere">
                  {source.gtid}
                </Detail>
              )}
              {source.lastError && (
                <Detail label="Last error" className="wrap-anywhere text-destructive">
                  {source.lastError}
                </Detail>
              )}
            </DetailList>
          </div>
        )
      })}
    </section>
  )
}
