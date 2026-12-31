"use client"

import { useCallback, useMemo, useState } from "react"
import { useRouter } from "next/navigation"
import {
  ArrowUpDown,
  Backspace,
  Copy,
  FloppyDisk,
  FolderOpen,
  Logs,
  Play,
  RefreshClockwise,
  RotateClockwise,
  StopCircle,
  Trash,
} from "@/components/icons"
import { del, post } from "@/lib/api"
import { copyText } from "@/lib/clipboard"
import { notify } from "@/lib/toast"
import type { PM2Daemon, PM2Process } from "@/lib/types"
import { useAuth } from "@/hooks/use-auth"
import type { ConfirmRequest } from "@/components/confirm-dialog"
import type { Verb } from "@/components/verbs"
import { isCluster, pm2Key } from "@/components/procs/pm2-shared"

export type ConfirmFn = (request: ConfirmRequest) => void
export type PendingMap = Record<string, string>

const PAST: Record<string, string> = {
  start: "started",
  stop: "stopped",
  restart: "restarted",
  reload: "reloaded",
  reset: "restart counter reset",
  flush: "logs flushed",
}

/**
 * The lifecycle calls, with the row's own "this is happening" state attached.
 * A reload of a cluster takes as long as the slowest worker's start-up, and
 * `pm2 jlist` reports the old state until it is done.
 */
export function usePM2Control(onChanged?: () => void) {
  const [pending, setPending] = useState<PendingMap>({})

  const act = useCallback(
    async (process: PM2Process, action: string, progressive: string, confirmText?: string) => {
      const key = pm2Key(process)
      setPending((p) => ({ ...p, [key]: progressive }))
      try {
        await post(`/pm2/${encodeURIComponent(process.name)}/${action}`, undefined, {
          confirm: confirmText,
          query: { user: process.daemonId, id: process.id },
        })
        notify.success(`${process.name} ${PAST[action] ?? action}`)
        onChanged?.()
      } catch (err) {
        notify.error(`Could not ${action} ${process.name}`, err)
        throw err
      } finally {
        setPending((p) => {
          const next = { ...p }
          delete next[key]
          return next
        })
      }
    },
    [onChanged],
  )

  return { pending, act }
}

/**
 * One worker, even for a cluster. A PM2 id is unique within its daemon,
 * so the confirmation names both before a worker stops serving.
 */
export function usePM2Verbs({
  process,
  confirm,
  act,
  onOpenTab,
  onScale,
  onChanged,
  controlBar,
}: {
  process: PM2Process
  confirm: ConfirmFn
  act: (process: PM2Process, action: string, progressive: string, confirm?: string) => Promise<void>
  /** Opens the application's page at a named view. */
  onOpenTab?: (tab: string) => void
  /** Opens the scale dialog. */
  onScale?: () => void
  onChanged?: () => void
  /** The process's Control view has room to spell out the supervisor's verbs. */
  controlBar?: boolean
}): Verb[] {
  const { can } = useAuth()
  const router = useRouter()

  return useMemo(() => {
    const verbs: Verb[] = []
    const online = process.status === "online"
    const cluster = isCluster(process)

    if (can("service.control")) {
      if (!online) {
        verbs.push({
          key: "start",
          progressive: "Starting",
          label: "Start",
          icon: Play,
          inline: true,
          run: () => void act(process, "start", "Starting").catch(() => undefined),
        })
      } else {
        verbs.push({
          key: "reload",
          progressive: "Reloading",
          label: "Reload",
          icon: RotateClockwise,
          inline: true,
          run: () => void act(process, "reload", "Reloading").catch(() => undefined),
        })
      }
    }

    if (onOpenTab) {
      verbs.push({
        key: "logs",
        label: "Logs",
        icon: Logs,
        run: () => onOpenTab("logs"),
      })
    }

    if (can("service.control") && cluster && onScale) {
      verbs.push({
        key: "scale",
        label: "Scale…",
        icon: ArrowUpDown,
        run: onScale,
      })
    }

    if (can("service.control") && (process.restarts > 0 || process.unstableRestarts > 0)) {
      verbs.push({
        key: "reset",
        label: "Reset restart counter",
        icon: Backspace,
        run: () => void act(process, "reset", "Resetting").catch(() => undefined),
      })
    }

    if (process.cwd) {
      verbs.push({
        key: "cwd",
        label: "Open working directory",
        icon: FolderOpen,
        run: () => router.push(`/files?path=${encodeURIComponent(process.cwd)}`),
      })
    }
    if (process.scriptPath) {
      verbs.push({
        key: "copy-script",
        label: "Copy script path",
        icon: Copy,
        run: () => void copyText(process.scriptPath, "Script path copied"),
      })
    }

    if (can("destructive")) {
      const target = (
        <b className="wrap-anywhere">
          {process.name} #{process.id} ({process.daemonId})
        </b>
      )
      verbs.push({
        key: "restart",
        progressive: "Restarting",
        label: "Restart",
        icon: RefreshClockwise,
        inline: controlBar,
        danger: true,
        run: () =>
          confirm({
            title: "Restart worker",
            confirmLabel: "Restart",
            description: (
              <p>
                {target} stops and starts again. It cannot serve requests while it restarts.
                {online && cluster && " Reload can replace a worker while the others keep serving."}
              </p>
            ),
            action: (phrase) => act(process, "restart", "Restarting", phrase),
          }),
      })
      if (online) {
        verbs.push({
          key: "stop",
          progressive: "Stopping",
          label: "Stop",
          icon: StopCircle,
          inline: controlBar,
          danger: true,
          run: () =>
            confirm({
              title: "Stop worker",
              confirmLabel: "Stop",
              description: (
                <p>{target} stops serving until it is started again. Nothing is removed.</p>
              ),
              action: (phrase) => act(process, "stop", "Stopping", phrase),
            }),
        })
      }
      if (process.logsAvailable !== false) {
        verbs.push({
          key: "flush",
          label: "Flush logs",
          icon: Trash,
          danger: true,
          run: () =>
            confirm({
              title: "Flush logs",
              confirmLabel: "Flush",
              description: (
                <p>
                  The log files of <b>{process.name}</b> are truncated to nothing. Rotated copies
                  are untouched.
                </p>
              ),
              action: (phrase) => act(process, "flush", "Flushing", phrase),
            }),
        })
      }
      verbs.push({
        key: "delete",
        label: "Delete from PM2",
        icon: Trash,
        danger: true,
        run: () =>
          confirm({
            title: "Delete from PM2",
            confirmLabel: "Delete",
            description: (
              <p>
                Removes {target} from PM2 entirely. Files on disk are untouched, but the process
                definition is gone — and so is it from the saved startup list once that is saved
                again.
              </p>
            ),
            action: async (phrase) => {
              await del(`/pm2/${encodeURIComponent(process.name)}`, {
                confirm: phrase,
                query: { user: process.daemonId, id: process.id },
              })
              notify.success(`${process.name} deleted from PM2`)
              onChanged?.()
            },
          }),
      })
    }

    return verbs
  }, [process, can, confirm, act, onOpenTab, onScale, onChanged, controlBar, router])
}

/**
 * The verbs that apply to a whole daemon rather than one application: the
 * startup list and the all-at-once lifecycle. One account at a time, because
 * "restart everything" across accounts is a sentence nobody means literally.
 */
export function useDaemonVerbs({
  daemons,
  confirm,
  onChanged,
}: {
  daemons: PM2Daemon[]
  confirm: ConfirmFn
  onChanged?: () => void
}): Verb[] {
  const { can } = useAuth()
  return useMemo(() => {
    const verbs: Verb[] = []
    const several = daemons.length > 1
    const suffix = (d: PM2Daemon) => (several ? ` (${d.account})` : "")

    if (can("service.control")) {
      verbs.push({
        key: "save",
        label: "Save startup list",
        icon: FloppyDisk,
        run: () =>
          void post("/pm2/save")
            .then(() => {
              notify.success("PM2 startup list saved")
              onChanged?.()
            })
            .catch((err) => notify.error("Could not save the startup list", err)),
      })
      for (const daemon of daemons) {
        verbs.push({
          key: `reload-all:${daemon.account}`,
          label: `Reload all${suffix(daemon)}`,
          icon: RotateClockwise,
          run: () =>
            void post(`/pm2/daemons/${encodeURIComponent(daemon.account)}/reload`)
              .then(() => {
                notify.success(`Reloaded every application of ${daemon.account}`)
                onChanged?.()
              })
              .catch((err) => notify.error("Could not reload", err)),
        })
      }
    }
    if (can("destructive")) {
      for (const daemon of daemons) {
        verbs.push({
          key: `restart-all:${daemon.account}`,
          label: `Restart all${suffix(daemon)}`,
          icon: RefreshClockwise,
          run: () =>
            confirm({
              title: "Restart every application",
              confirmLabel: "Restart all",
              description: (
                <p>
                  Every application under <b>{daemon.account}</b>&apos;s PM2 restarts, and all of
                  them briefly stop serving.
                </p>
              ),
              action: async (phrase) => {
                await post(
                  `/pm2/daemons/${encodeURIComponent(daemon.account)}/restart`,
                  undefined,
                  {
                    confirm: phrase,
                  },
                )
                notify.success(`Restarted every application of ${daemon.account}`)
                onChanged?.()
              },
            }),
        })
      }
      for (const daemon of daemons) {
        verbs.push({
          key: `stop-all:${daemon.account}`,
          label: `Stop all${suffix(daemon)}`,
          icon: StopCircle,
          danger: true,
          run: () =>
            confirm({
              title: "Stop every application",
              confirmLabel: "Stop all",
              description: (
                <p>
                  Every application under <b>{daemon.account}</b>&apos;s PM2 stops serving until
                  started again.
                </p>
              ),
              action: async (phrase) => {
                await post(`/pm2/daemons/${encodeURIComponent(daemon.account)}/stop`, undefined, {
                  confirm: phrase,
                })
                notify.success(`Stopped every application of ${daemon.account}`)
                onChanged?.()
              },
            }),
        })
      }
    }
    return verbs
  }, [daemons, can, confirm, onChanged])
}
