"use client"

import { useRef, useState } from "react"
import { bytes, plural, relativeTime } from "@/lib/format"
import { LANES, hueFor } from "@/lib/hue"
import { cn } from "@/lib/utils"
import { useMemoryState } from "@/lib/view-state"
import { RankList, type RankItem } from "@/components/rank-list"
import { Segments } from "@/components/segments"
import { Panel, PanelBody, PanelHeader } from "@/components/panel"
import { ErrorState, EmptyState } from "@/components/state"
import { Button } from "@/components/ui/button"
import { TextShimmer } from "@/components/ui/text-shimmer"
import { EngineMark } from "@/components/database/kit"
import { redisAnalysis } from "@/components/database/redis/api"
import { bytesId, bytesLabel, globEscape } from "@/components/database/redis/bytes"
import { TypeComposition } from "@/components/database/redis/composition"
import { DbPicker } from "@/components/database/redis/db-picker"
import { KindMark, kindLabel, sizeOf } from "@/components/database/redis/kinds"
import { Fig, FigureLine } from "@/components/database/ops/performance-words"

import { ttlWord } from "@/components/database/redis/ttl"
import type { RedisAnalysis, RedisAnalysisGroup } from "@/components/database/redis/types"
import type { Redis } from "@/components/database/redis/use-redis"

const SAMPLES = [
  { value: "1000", label: "1,000" },
  { value: "10000", label: "10,000" },
  { value: "50000", label: "50,000" },
]

const EXPIRY: Record<string, string> = {
  none: "Never expires",
  hour: "Within the hour",
  day: "Within the day",
  week: "Within the week",
  later: "Later than a week",
}

/**
 * What the memory is spent on: by type, by namespace, by key and by how soon
 * it will be given back.
 *
 * It is a measurement the server pays for — up to fifty thousand keys, four
 * commands each — so it is made when asked and never on a timer. The server
 * measures a sample and scales it to the database; every figure here says
 * which it is, and the head says how many keys were measured of how many.
 * The last analysis of each database is kept for the tab, so looking at the
 * slow log and coming back does not measure again.
 */
export function MemoryView({ redis }: { redis: Redis }) {
  const { id, target, db, server, engine } = redis
  const [sample, setSample] = useState("10000")
  const [results, setResults] = useMemoryState<Record<string, RedisAnalysis & { at: string }>>(
    `databases.${id}.redis.analysis`,
    {},
  )
  const [running, setRunning] = useState(false)
  const [error, setError] = useState<Error>()
  const inFlight = useRef<AbortController | null>(null)
  const slot = String(db ?? "default")
  const result = results[slot]

  const analyse = async () => {
    inFlight.current?.abort()
    const controller = new AbortController()
    inFlight.current = controller
    setRunning(true)
    setError(undefined)
    try {
      const answer = await redisAnalysis(target, Number(sample), controller.signal)
      setResults((held) => ({ ...held, [slot]: { ...answer, at: new Date().toISOString() } }))
    } catch (err) {
      if (!controller.signal.aborted) setError(err instanceof Error ? err : new Error(String(err)))
    } finally {
      if (inFlight.current === controller) setRunning(false)
    }
  }

  const controls = (
    <div className={cn("flex flex-wrap items-center gap-2", !result && "justify-center")}>
      <DbPicker
        server={server.data}
        db={db}
        onChange={(next) => {
          inFlight.current?.abort()
          redis.setDb(next)
        }}
      />
      <Segments label="Keys to measure" value={sample} onChange={setSample} options={SAMPLES} />
      <Button size="sm" variant="outline" pending={running} onClick={() => void analyse()}>
        {result ? "Analyse again" : "Analyse memory"}
      </Button>
    </div>
  )

  if (!result) {
    return (
      <div className="space-y-4">
        {error && <ErrorState retryable error={error} onRetry={() => void analyse()} />}
        <EmptyState
          mark={<EngineMark engine={engine} />}
          title={running ? "Measuring the keys" : `db${db ?? ""} has not been analysed`}
          description={
            running ? (
              <TextShimmer>
                Reading a sample of the keys, their sizes and their expiries…
              </TextShimmer>
            ) : (
              "An analysis measures a sample of the keys — type, namespace, size, expiry — and scales it to the database. It takes up to 25 seconds and is made only when you ask."
            )
          }
          action={controls}
        />
      </div>
    )
  }

  const noMemory = result.unavailable?.memory
  // Where the server cannot say what a key costs, a group's weight is its keys.
  const weight = (group: RedisAnalysisGroup) =>
    noMemory ? group.estimatedKeys : group.estimatedMemory
  const figure = (group: RedisAnalysisGroup) =>
    noMemory ? group.estimatedKeys.toLocaleString() : bytes(group.estimatedMemory)
  const about = result.complete ? "" : "about "

  // Every key measured is of one type, so the types add up to the database:
  // the whole a namespace's, an expiry's or an encoding's share is of.
  const whole = result.types.reduce((sum, group) => sum + weight(group), 0)
  const of = (group: RedisAnalysisGroup) => (whole > 0 ? weight(group) / whole : undefined)
  const namespaces: RankItem[] = result.namespaces.slice(0, 20).map((group) => {
    const name = bytesLabel(group.name)
    return {
      key: bytesId(group.name),
      label: name || "(no namespace)",
      swatch: hueFor(name.toLowerCase(), LANES),
      value: figure(group),
      share: of(group),
      hint: `${about}${plural(group.estimatedKeys, "key")}`,
      ...(name && typeof group.name === "string"
        ? {
            title: `Open the keys of ${name}`,
            onClick: () =>
              redis.goto("data", {
                db: String(result.db),
                pattern: `${globEscape(name)}${result.delimiter}*`,
              }),
          }
        : {}),
    }
  })
  const top: RankItem[] = result.topKeys.slice(0, 20).map((entry) => {
    const name = bytesLabel(entry.key)
    return {
      key: bytesId(entry.key),
      label: name,
      mark: <KindMark type={entry.type} className="size-3" />,
      value: noMemory ? entry.size.toLocaleString() : bytes(entry.memory),
      // A key's bytes are a share of the database's; its element count is of nothing.
      share:
        !noMemory && result.estimatedMemory > 0 ? entry.memory / result.estimatedMemory : undefined,
      hint: [
        kindLabel(entry.type).toLowerCase(),
        sizeOf(entry.type, entry.size),
        entry.encoding,
        entry.ttl >= 0 ? `expires in ${ttlWord(entry.ttl)}` : "",
      ]
        .filter(Boolean)
        .join(" · "),
      ...(typeof entry.key === "string"
        ? {
            title: `Open ${name}`,
            onClick: () => redis.goto("data", { db: String(result.db), key: name }),
          }
        : {}),
    }
  })
  const expiry: RankItem[] = result.expiry.map((group) => {
    const name = bytesLabel(group.name)
    return {
      key: name,
      label: EXPIRY[name] ?? name,
      mono: false,
      value: figure(group),
      share: of(group),
      hint: `${about}${plural(group.estimatedKeys, "key")}`,
    }
  })
  const encodings: RankItem[] = result.encodings.slice(0, 12).map((group) => {
    const [type, encoding] = bytesLabel(group.name).split(":")
    return {
      key: bytesLabel(group.name),
      label: encoding ?? type,
      mark: <KindMark type={type} className="size-3" />,
      value: figure(group),
      share: of(group),
      hint: `${kindLabel(type).toLowerCase()} · ${about}${plural(group.estimatedKeys, "key")}`,
    }
  })
  const kept = result.expiry.find((group) => bytesLabel(group.name) === "none")

  return (
    <div data-slot="redis-analysis" className="animate-rise space-y-8">
      <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
        {/* What was measured, as a line that reads: four tiles said it as
            a figure over a label each, with the sentence under it. */}
        <FigureLine className="flex-1 basis-80">
          <span>
            <Fig>
              {result.sampled.toLocaleString()} of {result.total.toLocaleString()}
            </Fig>{" "}
            keys measured
            {result.complete
              ? ", so nothing is an estimate"
              : `, scaled ×${result.scale.toFixed(2)} to the database${result.timedOut ? ", stopped at 25 s" : ""}`}
          </span>
          <span>
            {noMemory ? (
              noMemory
            ) : (
              <>
                <Fig>
                  {about}
                  {bytes(result.estimatedMemory)}
                </Fig>{" "}
                in db{result.db} of the {bytes(result.usedMemory)} the server uses
              </>
            )}
          </span>
          {kept && !noMemory && (
            <span>
              <Fig>
                {about}
                {bytes(kept.estimatedMemory)}
              </Fig>{" "}
              never given back: {plural(kept.estimatedKeys, "key")} with no expiry
            </span>
          )}
          <span>
            taken {relativeTime(result.at)} in {result.elapsedMs} ms
          </span>
        </FigureLine>
        {controls}
      </div>
      {error && <ErrorState retryable error={error} onRetry={() => void analyse()} />}

      <Panel>
        <PanelHeader title="By type" />
        <PanelBody>
          <TypeComposition
            shares={result.types.map((group) => ({
              type: bytesLabel(group.name),
              weight: weight(group),
              figure: figure(group),
              detail: `${about}${plural(group.estimatedKeys, "key")}`,
            }))}
          />
        </PanelBody>
      </Panel>

      <div className="grid items-start gap-8 lg:grid-cols-2 [&>*]:min-w-0">
        <Panel>
          <PanelHeader
            title="By namespace"
            actions={
              result.namespacesOmitted ? (
                <span className="text-hint text-muted-foreground">
                  {result.namespacesOmitted.toLocaleString()} smaller ones not listed
                </span>
              ) : undefined
            }
          />
          <PanelBody>
            <RankList items={namespaces} emptyLabel="No key was measured." />
          </PanelBody>
        </Panel>
        <Panel>
          <PanelHeader title="Largest keys" />
          <PanelBody>
            <RankList items={top} emptyLabel="No key was measured." />
          </PanelBody>
        </Panel>
        <Panel>
          <PanelHeader title="When it is given back" />
          <PanelBody>
            <RankList items={expiry} />
          </PanelBody>
        </Panel>
        {encodings.length > 0 && (
          <Panel>
            <PanelHeader title="How it is stored" />
            <PanelBody>
              <RankList items={encodings} />
            </PanelBody>
          </Panel>
        )}
      </div>
    </div>
  )
}
