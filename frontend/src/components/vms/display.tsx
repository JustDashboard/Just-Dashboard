"use client"

import { useId, useRef, useState } from "react"
import { useConfirm } from "@/components/confirm-dialog"
import { Field } from "@/components/form"
import { DesktopDevice } from "@/components/icons"
import { LoadingRows } from "@/components/loading"
import { Notice } from "@/components/state"
import { Status } from "@/components/status-dot"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { VerbMenu } from "@/components/verbs"
import { isComposingKey } from "@/lib/keys"
import { KEYSYM } from "@/lib/remote-desktop"
import { cn } from "@/lib/utils"
import { displayKeysyms } from "@/lib/vms-display"
import { useDisplayClient, type DisplayTarget } from "./display-client"

type Props = DisplayTarget & { disconnect: () => void }

const ACTION = "h-auto min-h-(--control-h) min-w-0 max-w-full py-1 wrap-anywhere whitespace-normal"

export function VMDisplay(props: Props) {
  const [attempt, setAttempt] = useState(0)
  return <DisplaySession key={attempt} {...props} reconnect={() => setAttempt(attempt + 1)} />
}

function DisplaySession({ disconnect, reconnect, ...target }: Props & { reconnect: () => void }) {
  const { active, name } = target
  const [fit, setFit] = useState(true)
  const [viewOnly, setViewOnly] = useState(false)
  const [keyboard, setKeyboard] = useState(false)
  const instruction = useId()
  const focus = useRef<HTMLButtonElement>(null)
  const { host, client, authenticate, state } = useDisplayClient(target, fit, viewOnly, instruction)
  const { confirm, dialog } = useConfirm()
  const connected = state.phase === "connected"
  const control = connected && active && !viewOnly

  const send = (key: number, code: string | null = null) => {
    if (control && !document.hidden) client.current?.sendKey(key, code)
  }
  const sendSequence = () => {
    const session = client.current
    if (!control || !session || session.viewOnly) return
    confirm({
      title: "Send Ctrl+Alt+Del",
      subject: { name, mark: <DesktopDevice aria-hidden /> },
      description:
        "Depending on the guest operating system, these keys may restart the machine and interrupt running services.",
      confirmLabel: "Send keys",
      action: async () => {
        if (session !== client.current || session.viewOnly || document.hidden)
          throw new Error("The display no longer accepts keyboard input.")
        session.sendCtrlAltDel()
      },
    })
  }
  const verbs = [
    {
      key: "fit",
      label: fit ? "Use actual size" : "Fit to window",
      run: () => setFit(!fit),
    },
    {
      key: "view",
      label: viewOnly ? "Allow input" : "View only",
      run: () => setViewOnly(!viewOnly),
    },
    {
      key: "keyboard",
      label: keyboard ? "Hide keyboard input" : "Show keyboard input",
      run: () => setKeyboard(!keyboard),
      disabled: !control,
    },
    {
      key: "escape",
      label: "Send Escape",
      run: () => send(KEYSYM.escape, "Escape"),
      disabled: !control,
    },
    { key: "tab", label: "Send Tab", run: () => send(KEYSYM.tab, "Tab"), disabled: !control },
    { key: "cad", label: "Send Ctrl+Alt+Del", run: sendSequence, disabled: !control, danger: true },
  ]
  const status =
    state.phase === "connecting"
      ? "Connecting"
      : state.phase === "password"
        ? "Password required"
        : state.phase === "disconnected"
          ? "Disconnected"
          : viewOnly
            ? "View only"
            : "Connected"
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto">
      <div
        role="group"
        aria-label="Display controls"
        className="flex min-w-0 flex-wrap items-center gap-2 border-b border-hairline px-2 py-1.5"
      >
        <Status
          label={status}
          announce="Display"
          live={connected}
          tone={connected ? "running" : "stopped"}
          className={cn(
            "max-w-full whitespace-normal",
            connected && !viewOnly && "@max-lg/tool:sr-only",
          )}
        />
        <span id={instruction} className="text-hint text-muted-foreground @max-2xl/tool:sr-only">
          {control ? "Press Escape to release the keyboard." : ""}
        </span>
        {connected && (
          <>
            <Button
              ref={focus}
              variant="outline"
              size="sm"
              className={cn(ACTION, "ml-auto")}
              disabled={!control}
              onClick={() => client.current?.focus({ preventScroll: true })}
              aria-describedby={instruction}
            >
              Focus display
            </Button>
            <VerbMenu label="Display options" verbs={verbs} />
          </>
        )}
        <Button
          size="sm"
          variant="ghost"
          className={cn(ACTION, !connected && "ml-auto")}
          onClick={disconnect}
        >
          {state.phase === "disconnected" ? "Back" : "Disconnect"}
        </Button>
      </div>
      <div className="relative min-h-32 min-w-0 flex-1 overflow-hidden">
        <div
          ref={host}
          inert={!connected || !active}
          className="absolute inset-1 overflow-hidden focus-ring-within"
          onKeyDownCapture={(event) => {
            if (event.key === "Escape") {
              event.preventDefault()
              event.stopPropagation()
              focus.current?.focus({ preventScroll: true })
            } else if (event.ctrlKey && event.altKey && event.key === "Delete") {
              event.preventDefault()
              event.stopPropagation()
              if (!event.repeat) sendSequence()
            }
          }}
        />
        {!connected && (
          <div className="absolute inset-0 overflow-y-auto bg-card p-4">
            {state.phase === "connecting" ? (
              <LoadingRows rows={3} />
            ) : state.phase === "password" && active ? (
              <DisplayPassword onSubmit={(password) => authenticate.current?.(password)} />
            ) : state.phase === "disconnected" ? (
              <Notice
                tone="warning"
                live="alert"
                title="Display disconnected"
                action={
                  <Button size="sm" className={ACTION} disabled={!active} onClick={reconnect}>
                    Reconnect
                  </Button>
                }
              >
                {state.reason}
              </Notice>
            ) : null}
          </div>
        )}
      </div>
      {control && keyboard && <GuestKeyboard send={send} />}
      {active && connected && dialog}
    </div>
  )
}

function DisplayPassword({ onSubmit }: { onSubmit: (password: string) => void }) {
  const input = useRef<HTMLInputElement>(null)
  return (
    <form
      className="flex max-w-sm min-w-0 flex-col items-start gap-4"
      autoComplete="off"
      onSubmit={(event) => {
        event.preventDefault()
        const field = input.current
        if (!field?.value || document.hidden) return
        const password = field.value
        field.value = ""
        onSubmit(password)
      }}
    >
      <Field label="VNC password" hint="Enter the password configured for this display.">
        <Input
          type="password"
          ref={input}
          required
          autoComplete="new-password"
          spellCheck={false}
        />
      </Field>
      <Button size="sm" type="submit" className={ACTION}>
        Sign in
      </Button>
    </form>
  )
}

// A canvas does not open a phone's software keyboard. Forward a committed
// character once and keep no input history. The clipboard stays local.
function GuestKeyboard({ send }: { send: (key: number, code?: string) => void }) {
  const backspace = () => send(0xff08, "Backspace")
  const enter = () => send(0xff0d, "Enter")
  const commit = (field: HTMLInputElement, text: string) => {
    field.value = ""
    for (const key of displayKeysyms(text)) send(key)
  }
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2 border-t border-hairline p-2">
      <Input
        aria-label="Guest keyboard"
        placeholder="Type into guest"
        className="min-w-0 flex-[1_0_8rem]"
        spellCheck={false}
        autoComplete="off"
        autoCapitalize="none"
        autoCorrect="off"
        onPaste={(e) => e.preventDefault()}
        onDrop={(e) => e.preventDefault()}
        // Leave the browser's draft in place until the input method commits
        // a candidate. Its Enter key must never run a command in the guest.
        onCompositionEnd={(event) => commit(event.currentTarget, event.data)}
        onInput={(event) => {
          const input = event.nativeEvent as InputEvent
          if (input.isComposing) return
          const field = event.currentTarget
          commit(field, input.inputType === "insertText" ? field.value : "")
        }}
        onKeyDown={(event) => {
          if (isComposingKey(event.nativeEvent)) return
          if (event.key !== "Backspace" && event.key !== "Enter") return
          event.preventDefault()
          if (event.key === "Backspace") backspace()
          else enter()
        }}
      />
      <Button size="sm" variant="outline" className={ACTION} onClick={backspace}>
        Backspace
      </Button>
      <Button size="sm" variant="outline" className={ACTION} onClick={enter}>
        Enter
      </Button>
    </div>
  )
}
