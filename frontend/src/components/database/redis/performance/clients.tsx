"use client"

import { useState } from "react"
import { Cross } from "@/components/icons"
import { bytes, duration } from "@/lib/format"
import { LANES, hueFor } from "@/lib/hue"
import type { PollState } from "@/hooks/use-poll"
import { Detail } from "@/components/detail-list"
import { VerbMenu } from "@/components/verbs"
import { FILTER_HEAD, RETURNS_FOCUS, useAsk } from "@/components/database/ops/performance-parts"
import { CompactReading, PerformanceReadings } from "@/components/database/ops/performance-readings"
import { Stale } from "@/components/stale"
import { FormFact } from "@/components/form"
import { IconAction } from "@/components/icon-action"
import { SearchInput } from "@/components/search-input"
import { Panel, PanelBody, PanelHeader } from "@/components/panel"
import { ErrorState, EmptyNote } from "@/components/state"
import { LoadingPanel } from "@/components/loading"
import { Tag } from "@/components/tag"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { EngineMark } from "@/components/database/kit"
import { redisKillClient } from "@/components/database/redis/api"

import type { RedisClientInfo } from "@/components/database/redis/types"
import type { Redis } from "@/components/database/redis/use-redis"
import { DbClientMark } from "@/components/database/client-mark"
import { clientOf, clientProduct } from "@/components/database/clients"
import { useKnownClients } from "@/components/database/use-known-clients"

/** The server's flag letters that say something a reader would act on. */
const FLAGS: Record<string, string> = {
  S: "replica",
  M: "primary",
  P: "pub/sub",
  x: "in a transaction",
  b: "blocked",
  O: "monitor",
  r: "read-only",
  c: "closing",
  u: "unblocked",
}

function flagWords(client: RedisClientInfo): string[] {
  return [...client.flags].map((flag) => FLAGS[flag]).filter(Boolean)
}

/**
 * Who is connected: where from, as whom, doing what, for how long.
 *
 * Each request the dashboard makes opens a short connection of its own, so
 * its reads pass through this list; the one this very request used is marked
 * and cannot be disconnected from here. Disconnecting a client is a removal
 * on the server's side and is offered to a role that may remove things — on
 * a protected connection too, since it changes no data.
 */
export function ClientsView({
  redis,
  clients,
}: {
  redis: Redis
  clients: PollState<RedisClientInfo[]>
}) {
  const { id, conn, engine } = redis
  const { confirm, dialog } = useAsk()
  const [filter, setFilter] = useState("")
  const mayKill = (client: RedisClientInfo) => redis.canKill && engine.can("kill") && !client.self
  const known = useKnownClients()

  if (clients.error && !clients.data) {
    return <ErrorState retryable error={clients.error} onRetry={clients.refresh} />
  }
  if (!clients.data) return <LoadingPanel plain rows={5} />

  const wanted = filter.trim().toLowerCase()
  const shown = clients.data.filter(
    (client) =>
      !wanted ||
      `${client.addr} ${client.name} ${client.user ?? ""} ${client.command} ${client.library ?? ""}`
        .toLowerCase()
        .includes(wanted),
  )

  const kill = (client: RedisClientInfo) => {
    if (!mayKill(client)) return
    confirm({
      title: "Disconnect client",
      subject: {
        mark: <EngineMark engine={engine} size="sm" />,
        name: <span className="font-id">{client.name || client.addr}</span>,
        facts: (
          <>
            <FormFact label="From" mono>
              {client.addr}
            </FormFact>
            <FormFact label="Client ID">{client.id}</FormFact>
            <FormFact label="On">{conn.name}</FormFact>
            {client.user && <FormFact label="As">{client.user}</FormFact>}
          </>
        ),
      },
      description:
        "The server closes this connection. What the client was in the middle of is lost; a client that reconnects will come back.",
      confirmLabel: "Disconnect",
      action: async () => {
        await redisKillClient(id, client.id)
      },
      onDone: clients.refresh,
    })
  }

  const mark = (client: RedisClientInfo) => {
    const app = clientOf(client.name, known)
    return (
      <DbClientMark
        product={app.product ?? clientProduct(client.library)}
        projectId={app.projectId}
        self={client.self}
      />
    )
  }
  const badges = (client: RedisClientInfo) => (
    <>
      {client.self && <Tag>this dashboard</Tag>}
      {flagWords(client).map((word) => (
        <Tag key={word}>{word}</Tag>
      ))}
    </>
  )

  return (
    <Panel aria-label="Connected clients" className="focus-ring" {...RETURNS_FOCUS}>
      {dialog}
      <PanelHeader
        title="Connected clients"
        className={FILTER_HEAD}
        actions={
          <SearchInput
            dense
            aria-label="Filter the clients"
            placeholder="Filter clients"
            aria-description="Filter by address, name, account, command or library"
            value={filter}
            containerClassName="sm:w-64"
            onChange={(event) => setFilter(event.target.value)}
          />
        }
      />
      <Stale
        form="strip"
        error={clients.error}
        onRetry={clients.refresh}
        subject="connected clients"
      />
      <PanelBody flush>
        {shown.length === 0 ? (
          <EmptyNote>{wanted ? `No client matches ${filter}.` : "Nobody is connected."}</EmptyNote>
        ) : (
          <PerformanceReadings
            label="Connected clients"
            tableFrom={840}
            compact={() =>
              shown.map((client) => (
                <CompactReading
                  key={client.id}
                  title={client.addr}
                  label={`Details for client ${client.id} at ${client.addr}`}
                  action={
                    mayKill(client) && (
                      <VerbMenu
                        label={`Actions for client ${client.id} at ${client.addr}`}
                        verbs={[
                          {
                            key: "disconnect",
                            label: "Disconnect",
                            danger: true,
                            run: () => kill(client),
                          },
                        ]}
                      />
                    )
                  }
                  details={
                    <>
                      <Detail label="Client ID">{client.id}</Detail>
                      <Detail label="Name" mono>
                        {client.name || "—"}
                      </Detail>
                      <Detail label="As" mono>
                        {client.user ?? "—"}
                      </Detail>
                      <Detail label="Last command" code>
                        {client.command || "—"}
                      </Detail>
                      <Detail label="Database" mono>
                        db{client.db}
                      </Detail>
                      <Detail label="Connected">{duration(client.ageSeconds)}</Detail>
                      <Detail label="Idle">{duration(client.idleSeconds)}</Detail>
                      <Detail label="Memory">{bytes(client.totalMemory)}</Detail>
                    </>
                  }
                >
                  <span className="flex w-full min-w-0 items-center gap-2">
                    {mark(client)}
                    <span className="min-w-0 font-id font-medium">{client.addr}</span>
                  </span>
                  <span className="flex w-full min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-muted-foreground">
                    {badges(client)}
                    {client.name && <span>{client.name}</span>}
                    <span className="font-mono">{client.command || "—"}</span>
                  </span>
                </CompactReading>
              ))
            }
          >
            {() => (
              <Table>
                <TableHeader>
                  <TableRow className="hover:bg-transparent">
                    <TableHead>Client</TableHead>
                    <TableHead>As</TableHead>
                    <TableHead>Last command</TableHead>
                    <TableHead className="text-right">Database</TableHead>
                    <TableHead className="text-right">Connected</TableHead>
                    <TableHead className="text-right">Idle</TableHead>
                    <TableHead className="text-right">Memory</TableHead>
                    <TableHead>
                      <span className="sr-only">Actions</span>
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {shown.map((client) => (
                    <TableRow key={client.id}>
                      <TableCell className="py-1.5 whitespace-normal">
                        <span className="flex flex-wrap items-center gap-2 wrap-anywhere">
                          {mark(client)}
                          <span className="font-id">{client.addr}</span>
                          {client.name && (
                            <span
                              className="font-medium"
                              style={{ color: hueFor(client.name.toLowerCase(), LANES) }}
                            >
                              {client.name}
                            </span>
                          )}
                          {badges(client)}
                        </span>
                      </TableCell>
                      <TableCell className="min-w-24 font-id wrap-anywhere whitespace-normal text-muted-foreground">
                        {client.user ?? "—"}
                      </TableCell>
                      <TableCell className="font-mono wrap-anywhere whitespace-normal">
                        {client.command || "—"}
                      </TableCell>
                      <TableCell className="numeric text-right">db{client.db}</TableCell>
                      <TableCell className="numeric text-right text-muted-foreground">
                        {duration(client.ageSeconds)}
                      </TableCell>
                      <TableCell className="numeric text-right text-muted-foreground">
                        {duration(client.idleSeconds)}
                      </TableCell>
                      <TableCell className="numeric text-right text-muted-foreground">
                        {bytes(client.totalMemory)}
                      </TableCell>
                      <TableCell className="py-1 text-right">
                        {mayKill(client) && (
                          <IconAction
                            label={`Disconnect ${client.name || client.addr}`}
                            className="pointer-coarse:size-11"
                            onClick={() => kill(client)}
                          >
                            <Cross />
                          </IconAction>
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </PerformanceReadings>
        )}
      </PanelBody>
    </Panel>
  )
}
