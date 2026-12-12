"use client"

import { CopyButton } from "@/components/copy"
import { TerminalWindow, Warning } from "@/components/icons"
import { EmptyState, Notice } from "@/components/state"
import { Button } from "@/components/ui/button"
import type { SSHDConfig } from "@/lib/types"

/**
 * No SSH server on this host: one sentence and the next step, which is the
 * package and the command that installs it on this distribution, read from
 * its os-release. Nothing else on the page has anything to say.
 */
export function SSHAbsent({ config }: { config?: SSHDConfig }) {
  const install = config?.install
  return (
    <EmptyState
      icon={TerminalWindow}
      title="No SSH server on this host"
      description={
        install
          ? `Install ${install.package} to sign in over SSH.`
          : (config?.error ?? "Neither sshd nor its configuration was found.")
      }
      action={
        install && (
          <span
            className="inline-flex max-w-full min-w-0 items-center gap-2 rounded-md border border-hairline bg-card py-1 pr-1 pl-3"
            data-slot="ssh-install"
          >
            <code className="min-w-0 truncate font-mono text-hint">{install.command}</code>
            <CopyButton text={install.command} label="Copy the install command" />
          </span>
        )
      }
    />
  )
}

/**
 * sshd refuses its own configuration: in its words, over the views, which
 * stay open so the directive at fault can still be changed from here.
 */
export function SSHInvalid({ message, onOpen }: { message: string; onOpen: () => void }) {
  return (
    <Notice tone="danger" icon={Warning} title="sshd refuses its configuration" live="alert">
      <span className="flex min-w-0 flex-col items-start gap-2">
        <code className="block max-w-full font-mono text-hint break-words whitespace-pre-wrap">
          {message}
        </code>
        <Button size="xs" variant="outline" onClick={onOpen}>
          Settings
        </Button>
      </span>
    </Notice>
  )
}
