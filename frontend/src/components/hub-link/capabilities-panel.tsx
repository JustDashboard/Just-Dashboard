"use client"

import { useState } from "react"
import { notify } from "@/lib/toast"
import type { HubLinkCapability } from "@/lib/types"
import { OptionRow } from "@/components/form"
import { Section } from "@/components/section"

/**
 * What the hub may ask of this server (hub-link-protocol §7.5). Protocol 2 lets a hub ask for the
 * things protocol 1 promised it never touches — packages, reboots, SSH keys, backups, apps — so
 * each is off until an administrator turns it on here, in a session of this dashboard's own. The
 * status lists only the capabilities a kind of this build names, so a server whose build has
 * none draws nothing.
 *
 * Each switch says what it lets the hub do in the words a refusal quotes, and under it the honest
 * sentence: what someone who took over the hub could do with it on. Turning one off takes effect
 * for the next command and never undoes what was done, and the panel says so once.
 */
export function CapabilitiesPanel({
  capabilities,
  canManageScripts,
  canRunScripts,
  onChange,
  className,
}: {
  capabilities: HubLinkCapability[]
  canManageScripts: boolean
  canRunScripts: boolean
  onChange: (name: string, on: boolean) => Promise<unknown>
  className?: string
}) {
  const [busy, setBusy] = useState<string>()
  const scriptNote = !canManageScripts
    ? "Only the owner signed in on this server can change this."
    : !canRunScripts
      ? "Scripts need an active link with Maintain scope."
      : ""
  const change = async (c: HubLinkCapability, on: boolean) => {
    setBusy(c.name)
    try {
      await onChange(c.name, on)
    } catch (err) {
      notify.error(on ? "Could not turn it on" : "Could not turn it off", err)
    } finally {
      setBusy(undefined)
    }
  }
  return (
    <Section title="What the hub may do here" className={className}>
      <div data-slot="hub-capabilities" className="flex min-w-0 flex-col gap-4">
        <p className="max-w-prose text-body text-muted-foreground">
          Each is off until you turn it on, and the hub asks only for what is on. Turning one off
          stops the next request; it never undoes what was already done.
        </p>
        <div className="flex min-w-0 flex-col">
          {capabilities.map((c) => {
            const scripts = c.name === "script.run"
            // The owner can still revoke everything after a downgrade.
            const locked = scripts && (!canManageScripts || (!c.on && !canRunScripts))
            return (
              <OptionRow
                key={c.name}
                title={c.words}
                hint={scripts && scriptNote ? `${c.honest} ${scriptNote}` : c.honest}
                tone={c.name === "ssh.keys" || scripts ? "warning" : "default"}
                checked={c.on}
                disabled={busy !== undefined || locked}
                onCheckedChange={(on) => void change(c, on)}
              />
            )
          })}
        </div>
      </div>
    </Section>
  )
}
