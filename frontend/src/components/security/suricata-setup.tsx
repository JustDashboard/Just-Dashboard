"use client"

import { Explain } from "@/components/explain"
import { useState } from "react"
import { bytes, plural, relativeTime } from "@/lib/format"
import type { SuricataHostInterface, SuricataView } from "@/lib/types"
import { cn } from "@/lib/utils"
import { useConfirm } from "@/components/confirm-dialog"

import { Panel } from "@/components/panel"
import { Section } from "@/components/section"
import { Status } from "@/components/status-dot"
import { Button } from "@/components/ui/button"
import { Select, SelectItem } from "@/components/ui/select"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { useEngineJob } from "@/components/security/engine-parts"
import { dropShare, refusedOutcome } from "@/components/security/suricata-model"

/** What an interface carries, in the words the choice shows beside its name. */
export function interfaceWords(i: SuricataHostInterface): string {
  const parts: string[] = []
  if (i.defaultRoute) parts.push("the internet")
  else if (i.kind === "tunnel") parts.push("a tunnel")
  else if (i.kind === "bridge") parts.push("containers")
  else if (i.kind === "physical") parts.push("a network")
  if (i.addresses.length > 0) parts.push(i.addresses[0])
  if (!i.up) parts.push("down")
  return parts.join(" · ")
}

const ONE_LINE = "max-w-0 truncate"

/**
 * Suricata's set-up as a table of what it needs, each row a setting with its
 * value and, where the page can change it, the one verb: the interface it
 * captures on (moved where the service has it written, tested with
 * `suricata -T`, put back if Suricata does not come back), whether that
 * capture sees packets, IDS or IPS, the rules and their update, the log it
 * writes, and the service. It is the view's first section until Suricata is
 * running with rules, and its last after.
 *
 * The inline queue is the one part only read: a queue rule without bypass
 * drops what it queues whenever Suricata is not reading, the dashboard's own
 * traffic included if it is queued, so the page names the rules and whether
 * they fail open, and writes none.
 */
export function SuricataSetup({
  data,
  onChanged,
  admin,
}: {
  data: SuricataView
  onChanged: () => void
  admin: boolean
}) {
  const job = useEngineJob(onChanged)
  const configured = data.interfaces.configured[0]
  const { confirm, dialog } = useConfirm(undefined, configured)
  const [iface, setIface] = useState<string>()
  const chosen = iface ?? configured
  const host = data.interfaces.host ?? []
  // A configured interface the host does not have is not a choice; the trigger names it instead.
  const listed = host.some((i) => i.name === chosen) ? chosen : undefined
  const capture = data.capture
  const drops = dropShare(data)
  const where = data.interfaces.source ?? "suricata.yaml"

  const move = () =>
    chosen &&
    confirm((configured) => ({
      title: `Capture on ${chosen}`,
      confirmLabel: "Move",
      description: (
        <p>
          {where} changes from <span className="font-id">{configured ?? "nothing"}</span> to{" "}
          <span className="font-id">{chosen}</span>. The configuration is tested with{" "}
          <span className="font-mono">suricata -T</span>, Suricata restarts onto it, and the
          previous file is put back if it does not come back.
        </p>
      ),
      // The move is a job: its console says how it ends, and the dialog
      // adds no "completed" of its own when it has only started.
      action: async () => {
        await job.start(
          "interface",
          "/security/suricata/interface",
          { interface: chosen },
          "the move",
        )
        return "reported" as const
      },
    }))

  const rows: {
    key: string
    name: string
    tip?: string
    value: React.ReactNode
    verb?: React.ReactNode
    /** A reading with no command of its own, ever: its value takes both columns. */
    bare?: boolean
  }[] = []
  // systemd refuses an environment file with a line that is not UTF-8 whole:
  // the engine starts without it, or, named without "-", does not start.
  if (data.refused) {
    rows.push({
      key: "refused",
      name: "Settings file",
      bare: true,
      value: (
        <span>
          <Status tone={data.refused.stops ? "danger" : "warning"} label="refused by systemd" />
          <span className="font-id"> {data.refused.path}</span>
          <span className="text-muted-foreground">
            {" "}
            · a line is not valid UTF-8, so {refusedOutcome(data)}
          </span>
        </span>
      ),
    })
  }
  rows.push({
    key: "interface",
    name: "Captures on",
    tip: `Written in ${where}.`,
    value:
      admin && data.interfaces.editable && host.length > 0 ? (
        <Select
          value={listed}
          onValueChange={setIface}
          size="sm"
          aria-label="Interface to capture on"
          className="w-full max-w-md"
          placeholder={chosen ? `${chosen}, not on this server` : "Choose an interface"}
        >
          {host.map((i) => (
            <SelectItem key={i.name} value={i.name} disabled={!i.up}>
              <span className="font-id">{i.name}</span>
              {/* A phone's closed field has room for the name alone. */}
              <span className="text-muted-foreground max-sm:in-data-[slot=select-value]:hidden">
                {" "}
                {interfaceWords(i)}
              </span>
            </SelectItem>
          ))}
        </Select>
      ) : (
        <span>
          <span className="font-id">{data.interfaces.configured.join(", ") || "nothing"}</span>
          {data.interfaces.reason && (
            <span className="text-muted-foreground"> · {data.interfaces.reason}</span>
          )}
        </span>
      ),
    verb:
      admin && data.interfaces.editable && chosen && chosen !== configured ? (
        <Button
          size="xs"
          variant="outline"
          onClick={move}
          disabled={job.busy}
          pending={job.starting === "interface"}
        >
          Move
        </Button>
      ) : undefined,
  })
  rows.push({
    key: "seeing",
    name: "Sees packets",
    bare: true,
    value: !capture ? (
      <span className="text-muted-foreground">no stats event read yet</span>
    ) : capture.kernelPackets > 0 || capture.decoderPackets > 0 ? (
      <span>
        <Status tone="running" label={`${capture.kernelPackets.toLocaleString("en")} packets`} />
        {drops !== undefined && drops > 0 && (
          <span className="text-muted-foreground">
            {" "}
            · {drops < 0.001 ? "under 0.1%" : `${Math.round(drops * 1000) / 10}%`} dropped
          </span>
        )}
      </span>
    ) : (
      <Status tone="warning" label={`none in ${plural(capture.uptimeSeconds, "second")}`} />
    ),
  })
  rows.push({
    key: "mode",
    name: "Mode",
    bare: true,
    tip: "Changing between watching and dropping is a change of the service and the firewall together; the page reads it and changes neither.",
    value: (
      <span>
        {data.mode === "ips"
          ? "IPS: in the packet path, drops what its drop rules match"
          : "IDS: watches a copy of the traffic and alerts"}
        {data.modeSource && <span className="text-muted-foreground"> · {data.modeSource}</span>}
      </span>
    ),
  })
  const files = data.rules.files ?? []
  rows.push({
    key: "rules",
    name: "Rules",
    tip:
      files.length > 0
        ? files.map((f) => `${f.path}: ${f.exists ? f.rules : "missing"}`).join("\n")
        : undefined,
    value: (
      <span>
        {data.rulesLoaded !== undefined ? plural(data.rulesLoaded, "rule") : "none loaded"}
        {data.rules.sources.length > 0 && (
          <span className="text-muted-foreground"> · {data.rules.sources.join(", ")}</span>
        )}
        {data.rules.updatedAt && (
          <span className="text-muted-foreground" title={data.rules.updatedAt}>
            {" "}
            · updated {relativeTime(data.rules.updatedAt)}
          </span>
        )}
        {!data.rules.updater && (
          <span className="text-muted-foreground"> · suricata-update is not installed</span>
        )}
      </span>
    ),
    verb:
      admin && data.rules.updater ? (
        <Button
          size="xs"
          variant="outline"
          disabled={job.busy}
          pending={job.starting === "rules"}
          onClick={() =>
            job.start("rules", "/security/suricata/rules/update", {}, "the rules update")
          }
        >
          Update
        </Button>
      ) : undefined,
  })
  rows.push({
    key: "log",
    name: "Writes",
    bare: true,
    value: (
      <span>
        <span className="font-id">{data.logPath}</span>
        {data.log && (
          <span className="text-muted-foreground">
            {" "}
            · {bytes(data.log.size)}
            {data.log.logrotate ? " · rotated" : " · nothing rotates it"}
          </span>
        )}
      </span>
    ),
  })
  if (!data.active) {
    // A start systemd refuses for the settings file would only fail: the row
    // says why there is none.
    const held = data.refused?.stops
    rows.push({
      key: "service",
      name: "Service",
      value: (
        <span>
          <Status tone="warning" label="stopped" />
          {held && (
            <span className="text-muted-foreground">
              {" "}
              · can start once the settings file is fixed
            </span>
          )}
        </span>
      ),
      verb:
        admin && !held ? (
          <Button
            size="xs"
            variant="outline"
            disabled={job.busy}
            pending={job.starting === "start"}
            onClick={() => job.start("start", "/security/suricata/start", {}, "Suricata")}
          >
            Start
          </Button>
        ) : undefined,
    })
  }
  const showQueue = data.mode === "ips" || data.inline.queues.length > 0

  return (
    <div
      id="suricata-setup"
      className="flex min-w-0 scroll-mt-6 flex-col gap-3"
      data-slot="suricata-setup"
    >
      {dialog}
      <Section title="Set-up" grouped>
        <Table aria-label="Suricata's set-up">
          <TableHeader className="sr-only">
            <TableRow>
              <TableHead>Setting</TableHead>
              <TableHead>Value</TableHead>
              <TableHead>Action</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((row) => (
              // One height whatever a row holds: a choice, a button or words.
              <TableRow key={row.key} data-setting={row.key} className="h-12">
                <TableCell className="w-32 py-0 pl-5 whitespace-nowrap text-muted-foreground sm:w-40">
                  <span className="inline-flex items-center gap-1">
                    {row.name}
                    {row.tip && <Explain label={row.name}>{row.tip}</Explain>}
                  </span>
                </TableCell>
                {/* Two lines fit the row's height; a phone, with no pointer to ask
                    for the rest, takes as many as the value needs. A row that
                    never has a command gives the value that column too. */}
                <TableCell
                  colSpan={row.bare ? 2 : undefined}
                  className={cn(
                    "max-w-0 py-0 wrap-anywhere whitespace-normal max-sm:py-2 sm:[&>span:not([data-slot])]:line-clamp-2",
                    row.bare && "pr-5",
                  )}
                >
                  {row.value}
                </TableCell>
                {!row.bare && (
                  <TableCell className="w-20 py-0 pr-5 text-right sm:w-24">{row.verb}</TableCell>
                )}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Section>
      {job.panel}
      {showQueue && <InlineQueue data={data} />}
    </div>
  )
}

/** The queue rules an inline deployment depends on, read and never written. */
function InlineQueue({ data }: { data: SuricataView }) {
  const { inline } = data
  return (
    <Section title="Queue rules" count={inline.queues.length} slot="suricata-queue">
      <p className="text-hint text-muted-foreground">{inline.words}</p>
      {inline.queues.length > 0 && (
        <Panel framed>
          <Table aria-label="Queue rules">
            <TableHeader>
              <TableRow>
                <TableHead className="pl-5">Chain</TableHead>
                <TableHead>Queue</TableHead>
                <TableHead className="pr-5">When Suricata stops</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {inline.queues.map((q) => (
                <TableRow key={`${q.source}-${q.rule}`} title={q.rule}>
                  <TableCell className={cn("w-2/5 py-2.5 pl-5 font-id", ONE_LINE)}>
                    {q.chain}
                  </TableCell>
                  <TableCell className="py-2.5 font-id">{q.queue}</TableCell>
                  <TableCell className="py-2.5 pr-5 whitespace-nowrap">
                    {q.bypass ? "passes" : <Status tone="warning" label="drops" />}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Panel>
      )}
      {inline.error && <p className="text-hint text-muted-foreground">{inline.error}</p>}
    </Section>
  )
}
