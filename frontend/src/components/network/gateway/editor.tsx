"use client"

import type { ReactNode } from "react"
import type { NetworkLink } from "@/lib/types"
import { Field } from "@/components/form"
import { SidePanel } from "@/components/side-panel"
import { Status } from "@/components/status-dot"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Select, SelectItem } from "@/components/ui/select"
import { useAuth } from "@/hooks/use-auth"

/** The form owns its request, preview, refusal and destructive confirmation. */
export function GatewayEditor({
  id,
  title,
  description,
  size,
  verb,
  entry,
  remove,
  writable,
  canSave,
  busy,
  onClose,
  onSubmit,
  children,
}: {
  id: string
  title: ReactNode
  description: string
  size: "sm" | "md"
  verb: string
  entry?: { enabled: boolean }
  remove: () => void
  writable: boolean
  canSave: boolean
  busy: boolean
  onClose: () => void
  onSubmit: () => Promise<void>
  children: ReactNode
}) {
  const { can } = useAuth()
  const admin = can("system.admin")
  const disabled = !admin || !writable || !canSave || busy
  const close = () => {
    if (!busy) onClose()
  }
  return (
    <SidePanel
      open
      onOpenChange={(open) => {
        if (!open) close()
      }}
      size={size}
      title={title}
      description={description}
      actions={
        entry && (
          <>
            <Status
              tone={entry.enabled ? "running" : "stopped"}
              label={entry.enabled ? "In force" : "Switched off"}
            />
            {admin && can("destructive") && (
              <Button
                size="sm"
                variant="outline"
                className="ml-auto"
                onClick={remove}
                disabled={!writable || busy}
              >
                Remove
              </Button>
            )}
          </>
        )
      }
      footer={
        <>
          <Button variant="outline" onClick={close} disabled={busy}>
            {admin ? "Cancel" : "Close"}
          </Button>
          {admin && (
            <Button type="submit" form={id} disabled={disabled} pending={busy}>
              {verb}
            </Button>
          )}
        </>
      }
    >
      <form
        id={id}
        onSubmit={(event) => {
          event.preventDefault()
          if (!disabled) void onSubmit()
        }}
      >
        <fieldset className="flex min-w-0 flex-col gap-5" disabled={!writable || busy}>
          {children}
        </fieldset>
      </form>
    </SidePanel>
  )
}

type Control = {
  id: string
  label: string
  hint?: string
  error?: string
  value: string
  onChange: (next: string) => void
}

export function GatewayAddress({
  id,
  label,
  hint,
  error,
  value,
  onChange,
  placeholder,
}: Control & { placeholder: string }) {
  return (
    <Field label={label} htmlFor={id} hint={hint} error={error}>
      <Input
        id={id}
        value={value}
        placeholder={placeholder}
        onChange={(event) => onChange(event.target.value)}
        className="font-mono"
        autoComplete="off"
      />
    </Field>
  )
}

/** Only a forward may listen on any device. A translation always needs an exit. */
export function GatewayDevice({
  id,
  label,
  hint,
  error,
  value,
  onChange,
  links,
  any,
}: Control & { links: NetworkLink[]; any?: string }) {
  const devices = links.filter((link) => link.role !== "container" && link.owner !== "kernel")
  return (
    <Field label={label} htmlFor={id} hint={hint} error={error}>
      <Select
        value={value}
        onValueChange={onChange}
        id={id}
        className="w-full"
        placeholder="Choose a device"
      >
        {any && <SelectItem value={any}>Any device</SelectItem>}
        {devices.map((link) => (
          <SelectItem key={link.name} value={link.name}>
            <span className="font-mono">{link.name}</span>
          </SelectItem>
        ))}
      </Select>
    </Field>
  )
}

export function GatewayEffect({ current, draft }: { current?: string; draft: string }) {
  return (
    <dl aria-label="Translation" className="space-y-2 text-hint wrap-anywhere">
      {current && draft !== current && (
        <div>
          <dt className="text-muted-foreground">Saved</dt>
          <dd>{current}</dd>
        </div>
      )}
      <div>
        <dt className="text-muted-foreground">
          {draft === current ? "Translation" : "Proposed translation"}
        </dt>
        <dd>{draft}</dd>
      </div>
    </dl>
  )
}
