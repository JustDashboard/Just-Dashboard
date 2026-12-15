"use client"

import { useCallback } from "react"
import {
  ArrowCircleUp,
  Logs,
  Play,
  RefreshClockwise,
  RotateClockwise,
  StopCircle,
  Terminal,
} from "@/components/icons"
import { notify } from "@/lib/toast"
import { useAuth } from "@/hooks/use-auth"
import type { ConfirmRequest } from "@/components/confirm-dialog"
import { ProductLogo } from "@/components/product-logo"
import type { Verb } from "@/components/verbs"
import { COMPOSE_PARTICIPLE, type ComposeActionKey } from "@/components/docker/stack-state"
import type { ServiceReading } from "@/components/docker/stack-service-readings"

/** How a compose command for the stack is run: the page's runner, with its console and its pending line. */
export type RunCompose = (
  action: ComposeActionKey,
  opts?: { confirmPhrase?: string; service?: string; onOutput?: (line: string) => void },
) => Promise<void>

/**
 * The compose verbs one service takes, each said for that service: what it
 * does in one sentence and the command as it runs, under the service's mark.
 * The server runs each with the service's name after it (`composeSteps`).
 */
const SERVICE_ACTIONS = {
  restart: {
    verb: "Restart",
    command: (s: string) => `docker compose restart ${s}`,
    blastRadius: "Stopped and started again. Nothing is recreated.",
  },
  stop: {
    verb: "Stop",
    command: (s: string) => `docker compose stop ${s}`,
    blastRadius: "Stopped. Its container stays, and Start brings it back.",
  },
  recreate: {
    verb: "Recreate",
    command: (s: string) => `docker compose up -d --force-recreate --remove-orphans ${s}`,
    blastRadius: "Its container is replaced. What it wrote outside a volume is lost.",
  },
  update: {
    verb: "Redeploy",
    command: (s: string) =>
      `docker compose pull ${s} && docker compose up -d --remove-orphans ${s}`,
    blastRadius: "A newer image is pulled, and its container replaced if the image changed.",
  },
} as const

type ServiceActionKey = keyof typeof SERVICE_ACTIONS

/** Why a held verb is held, on its title: it waits rather than is missing. */
const HELD = "Waits for the command that is running"

/**
 * One service's verbs, for its row: Start, Restart and Stop inline as the
 * state allows, Recreate and Redeploy behind the row's menu, and the ways
 * into its container (its logs, a shell). The compose verbs are offered only
 * where the stack has a compose file the dashboard can reach (`control`) and
 * the reader may run them; while a command runs they are held, not hidden,
 * so the row keeps its shape.
 *
 * Returns the row's verbs and, for a service the file declares and compose
 * never created, the press that creates it (undefined where the reader may
 * not).
 */
export function useServiceVerbs({
  control,
  busy,
  run,
  confirm,
  productOf,
  open,
}: {
  /** The stack has a reachable compose file and the reader administers the server. */
  control: boolean
  /** A compose command is running. */
  busy: boolean
  run: RunCompose
  confirm: (request: ConfirmRequest) => void
  productOf: (service: string) => string | undefined
  /** Opens the service's container on one of its views. */
  open: (reading: ServiceReading, tab?: "logs" | "shell") => void
}): {
  verbsFor: (reading: ServiceReading) => Verb[]
  onCreate?: (reading: ServiceReading) => void
} {
  const { can } = useAuth()
  const starts = control && can("service.control")
  const changes = control && can("destructive")
  const shell = can("terminal")

  const verbsFor = useCallback(
    (reading: ServiceReading): Verb[] => {
      const service = reading.service.name
      const up = reading.state === "running"
      const act = (action: ServiceActionKey) => {
        const meta = SERVICE_ACTIONS[action]
        confirm({
          title: `${meta.verb} ${service}`,
          confirmLabel: meta.verb,
          subject: { mark: <ProductLogo id={productOf(service)} size="sm" />, name: service },
          description: (
            <>
              <p>{meta.blastRadius}</p>
              <p className="font-mono text-hint text-muted-foreground">{meta.command(service)}</p>
            </>
          ),
          workingLabel: `${COMPOSE_PARTICIPLE[action]} ${service}…`,
          action: (phrase, report) =>
            run(action, {
              service,
              confirmPhrase: phrase,
              onOutput: (line) => report({ detail: line.slice(-500) }),
            }),
        })
      }
      const held = { disabled: busy, reason: busy ? HELD : undefined }
      const verbs: Verb[] = []
      if (starts && !up && reading.state !== "restarting") {
        verbs.push({
          key: "start",
          label: "Start",
          icon: Play,
          inline: true,
          ...held,
          run: () =>
            void run("start", { service }).catch((err) =>
              notify.error(`Start ${service} failed`, err),
            ),
        })
      }
      if (changes && up) {
        verbs.push({
          key: "restart",
          label: "Restart",
          icon: RotateClockwise,
          inline: true,
          ...held,
          run: () => act("restart"),
        })
      }
      if (changes && (up || reading.state === "restarting")) {
        verbs.push({
          key: "stop",
          label: "Stop",
          icon: StopCircle,
          inline: true,
          ...held,
          run: () => act("stop"),
        })
      }
      if (changes) {
        verbs.push(
          {
            key: "recreate",
            label: "Recreate",
            icon: RefreshClockwise,
            ...held,
            run: () => act("recreate"),
          },
          {
            key: "update",
            label: "Redeploy",
            icon: ArrowCircleUp,
            ...held,
            run: () => act("update"),
          },
        )
      }
      if (reading.containerId) {
        verbs.push({ key: "logs", label: "Logs", icon: Logs, run: () => open(reading, "logs") })
        if (up && shell) {
          verbs.push({
            key: "shell",
            label: "Shell",
            icon: Terminal,
            run: () => open(reading, "shell"),
          })
        }
      }
      return verbs
    },
    [busy, changes, confirm, open, productOf, run, shell, starts],
  )

  const onCreate = starts
    ? (reading: ServiceReading) =>
        void run("up", { service: reading.service.name }).catch((err) =>
          notify.error(`Create ${reading.service.name} failed`, err),
        )
    : undefined
  return { verbsFor, onCreate }
}
