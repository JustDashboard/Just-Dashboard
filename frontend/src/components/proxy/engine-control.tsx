"use client"

import { useState } from "react"
import { Warning } from "@/components/icons"
import { post } from "@/lib/api"
import { notify } from "@/lib/toast"
import type { EngineAction, EngineControlResult } from "@/lib/types"
import { OutputReading } from "@/components/proxy/nginx-output"
import { CopyButton } from "@/components/copy"
import { Disclosure } from "@/components/form"
import { Modal } from "@/components/modal"
import { Well } from "@/components/panel"
import { Notice } from "@/components/state"
import { Button } from "@/components/ui/button"
import { ConfigEditor } from "@/components/proxy/config-editor"
import { DiagnosticList, type ProxyPlace } from "@/components/proxy/diagnostic-list"
import { engineRoots } from "@/components/proxy/config-test"
import {
  openableFile,
  refusalHeadline,
  refusalOf,
  type Refusal,
} from "@/components/proxy/engine-lifecycle"
import type { ProxyStatus } from "@/components/proxy/proxy-context"

/** The verbs that open the dialog: the two that confirm, and a start the test refused. */
type Asked = "start" | "restart" | "stop"

const DONE: Record<EngineAction, (engine: string) => string> = {
  start: (engine) => `${engine} started`,
  restart: (engine) => `${engine} restarted`,
  stop: (engine) => `${engine} stopped`,
  enable: (engine) => `${engine} starts at boot`,
  "reset-failed": (engine) => `${engine}'s failed state cleared`,
}

const FAILED: Record<EngineAction, (engine: string) => string> = {
  start: (engine) => `${engine} did not start`,
  restart: (engine) => `${engine} did not restart`,
  stop: (engine) => `${engine} did not stop`,
  enable: (engine) => `${engine} was not set to start at boot`,
  "reset-failed": (engine) => `${engine}'s failed state was not cleared`,
}

export type EngineControl = {
  /** The engine as its name reads: nginx, or Caddy. */
  engine: string
  /**
   * The verb in flight, or one that landed whose unit has not been read
   * since, so the line does not say "not running" under "nginx started".
   */
  pending: EngineAction | undefined
  run: (action: EngineAction) => void
  /** Restart and stop, which say what they interrupt before they run. */
  ask: (action: "restart" | "stop") => void
  /**
   * The confirmation, a refusal's diagnostics, and the file one of them opens,
   * which closes back into the refusal it came from.
   */
  dialog: React.ReactNode
}

/**
 * The engine's service verbs, through the proxy's own route. A start or
 * restart the config test turns down opens the dialog on nginx's own lines,
 * each at its file and line, rather than a toast of the output: the reason is
 * the thing to act on, and a toast is gone in twelve seconds.
 */
export function useEngineControl({
  status,
  unit,
  onChanged,
}: {
  status: ProxyStatus | undefined
  /** The unit's last read, which ends a landed verb's pending state. */
  unit: { fetchedAt?: number; error?: Error }
  onChanged: () => void
}): EngineControl {
  const engine = status?.nginx ? "nginx" : "Caddy"
  const [busy, setBusy] = useState<EngineAction>()
  const [landed, setLanded] = useState<{ action: EngineAction; at: number }>()
  // What the dialog says, kept while it closes so its words do not change
  // under the fade.
  const [asked, setAsked] = useState<{ action: Asked; refusal?: Refusal }>()
  const [dialogOpen, setDialogOpen] = useState(false)
  // The line whose file the editor opened, kept once it closes: closing it
  // brings its refusal back with the keyboard on that line's button, so the
  // dialog's Start or Restart is a press away from the file just fixed.
  const [opened, setOpened] = useState<ProxyPlace>()
  const [editing, setEditing] = useState(false)

  const run = async (action: EngineAction) => {
    if (busy) return
    setBusy(action)
    try {
      await post<EngineControlResult>(`/proxy/engine/${action}`)
      setLanded({ action, at: Date.now() })
      setDialogOpen(false)
      notify.success(DONE[action](engine))
      onChanged()
    } catch (err) {
      const refusal = refusalOf(err)
      if (refusal && (action === "start" || action === "restart")) {
        setAsked({ action, refusal })
        setDialogOpen(true)
        // The refused test is the engine's last one now.
        onChanged()
      } else {
        setDialogOpen(false)
        notify.error(FAILED[action](engine), err)
        // systemctl may have got as far as leaving the unit failed.
        onChanged()
      }
    } finally {
      setBusy(undefined)
    }
  }

  const reread = landed && !unit.error && (unit.fetchedAt ?? 0) <= landed.at
  const pending = busy ?? (reread ? landed.action : undefined)

  const roots = engineRoots(status)
  const open = (place: ProxyPlace) => {
    if (!place.file) return
    setDialogOpen(false)
    setOpened(place)
    setEditing(true)
  }

  const dialog = (
    <>
      <EngineDialog
        engine={engine}
        open={dialogOpen}
        asked={asked}
        busy={busy !== undefined}
        roots={roots}
        opened={opened}
        onOpenFile={open}
        onRun={(action) => void run(action)}
        onClose={() => setDialogOpen(false)}
      />
      <ConfigEditor
        open={editing}
        onOpenChange={(next) => {
          if (next) return
          setEditing(false)
          setDialogOpen(true)
        }}
        path={opened?.file ?? ""}
        kind={status?.nginx ? "nginx" : "caddy"}
        title={opened?.file?.split("/").pop() ?? "Configuration"}
        initialLine={opened?.line}
      />
    </>
  )

  return {
    engine,
    pending,
    run: (action) => void run(action),
    ask: (action) => {
      setAsked({ action })
      setDialogOpen(true)
    },
    dialog,
  }
}

/**
 * Restart or stop, said before it happens; or a start or restart the config
 * test refused, said after. The command stays at the dialog's foot either way,
 * so a file fixed in another window, or in the editor a line opened, is one
 * press from being tried again.
 */
function EngineDialog({
  engine,
  open,
  asked,
  busy,
  roots,
  opened,
  onOpenFile,
  onRun,
  onClose,
}: {
  engine: string
  open: boolean
  asked: { action: Asked; refusal?: Refusal } | undefined
  busy: boolean
  roots: string[]
  /** The line whose file the editor last opened, which takes the keyboard back. */
  opened: ProxyPlace | undefined
  onOpenFile: (place: ProxyPlace) => void
  onRun: (action: Asked) => void
  onClose: () => void
}) {
  const action = asked?.action ?? "restart"
  const refusal = asked?.refusal
  const verb = { start: "Start", restart: "Restart", stop: "Stop" }[action]

  return (
    <Modal
      open={open}
      onOpenChange={(next) => !next && !busy && onClose()}
      title={`${verb} ${engine}`}
      description={
        refusal
          ? `${engine} refused its configuration.`
          : `What ${verb.toLowerCase()}ing ${engine} interrupts.`
      }
      size={refusal ? "lg" : "md"}
      initialFocus={refusal ? "body" : "first"}
      footer={
        <>
          {refusal && (
            <CopyButton
              size="sm"
              text={refusal.validation?.output || refusal.message}
              label="Copy output"
            />
          )}
          <Button variant="outline" onClick={onClose} disabled={busy}>
            {refusal ? "Close" : "Cancel"}
          </Button>
          <Button
            variant={action === "start" ? "default" : "destructive"}
            onClick={() => onRun(action)}
            pending={busy}
          >
            {verb}
          </Button>
        </>
      }
    >
      {refusal ? (
        <RefusalView
          engine={engine}
          action={action}
          refusal={refusal}
          roots={roots}
          opened={opened}
          onOpenFile={onOpenFile}
        />
      ) : action === "stop" ? (
        <p className="text-body leading-relaxed">
          Every site this proxy serves goes offline until it is started again.
        </p>
      ) : (
        <div className="space-y-2 text-body leading-relaxed">
          <p>
            Every connection is dropped and every site is unreachable until the process is back. A
            reload applies configuration changes without either.
          </p>
          <p>
            The configuration is tested first. If {engine} refuses it, nothing is restarted and the
            reason is shown.
          </p>
        </div>
      )}
    </Modal>
  )
}

/**
 * What the test said, a line per diagnostic with its file one press away, and
 * nginx's whole output folded under them. Output the parser found nothing in
 * is shown as it is.
 */
function RefusalView({
  engine,
  action,
  refusal,
  roots,
  opened,
  onOpenFile,
}: {
  engine: string
  action: Asked
  refusal: Refusal
  roots: string[]
  opened: ProxyPlace | undefined
  onOpenFile: (place: ProxyPlace) => void
}) {
  const diagnostics = refusal.validation?.diagnostics ?? []
  const output = refusal.validation?.output ?? refusal.message.split("\n").slice(1).join("\n")
  return (
    <OutputReading className="space-y-4" result={refusal} label={refusalHeadline(refusal)}>
      <Notice live="alert" tone="danger" icon={Warning} title={refusalHeadline(refusal)}>
        {action === "restart"
          ? `Nothing ${engine} serves was interrupted. Fix what the test found, then restart again.`
          : `Fix what the test found, then start ${engine} again.`}
      </Notice>
      {diagnostics.length > 0 ? (
        <>
          <DiagnosticList
            diagnostics={diagnostics}
            canOpen={(file) => openableFile(file, roots)}
            returnTo={opened}
            onOpen={onOpenFile}
          />
          {output && (
            <Disclosure quiet summary={`${refusal.validation?.command ?? "Test"} output`}>
              <Well
                tabIndex={0}
                className="max-h-64 wrap-anywhere whitespace-pre-wrap focus-ring-inset select-text"
              >
                {output}
              </Well>
            </Disclosure>
          )}
        </>
      ) : (
        output && (
          <Well
            tabIndex={0}
            className="max-h-64 wrap-anywhere whitespace-pre-wrap focus-ring-inset select-text"
          >
            {output}
          </Well>
        )
      )}
    </OutputReading>
  )
}
