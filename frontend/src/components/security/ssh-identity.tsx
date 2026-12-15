"use client"

import { Explain } from "@/components/explain"
import Link from "next/link"
import { Fact } from "@/components/fact-line"
import { Key, Play, SecureConnection, Warning } from "@/components/icons"
import { IdentityHeader } from "@/components/identity-header"

import { Status } from "@/components/status-dot"
import { Tag } from "@/components/tag"
import { Button } from "@/components/ui/button"
import { VerbMenu, type VerbSpec } from "@/components/verbs"
import type { SSHDConfig } from "@/lib/types"
import { sshRunning, sshVerdict } from "@/components/security/ssh-model"
import { HEAD_LINE } from "@/components/security/view-frame"

/**
 * sshd's line, as every Security page opens: its name and the port in the
 * port hue, how a login gets in as its state, and only the facts that are not
 * the expected answer — a socket unit holding the listener, Match blocks,
 * values read from the file because sshd would not print them, a service
 * that does not start at boot. Its one command is Add a key, or Start when
 * sshd is stopped and the reader may start it; the rest is behind `⋯`.
 */
export function SSHIdentity({
  config,
  verbs,
  canStart,
  starting,
  onStart,
}: {
  config: SSHDConfig
  verbs: VerbSpec[]
  canStart: boolean
  starting: boolean
  onStart: () => void
}) {
  const verdict = sshVerdict(config)
  const running = sshRunning(config)
  const ports = config.ports.length > 0 ? config.ports : ["22"]
  const fromFile = !config.source.endsWith("-T")
  const matches = (config.matchBlocks ?? []).filter((block) => !block.own).length
  const service = config.service
  const notAtBoot =
    service && running && !config.socket?.unit && service.enabled && service.enabled !== "enabled"
  const startable = !running && canStart && service !== undefined
  return (
    <IdentityHeader
      label="About sshd"
      slot="ssh-identity"
      className={HEAD_LINE}
      fallback={SecureConnection}
      title={
        <span className="flex items-baseline gap-2">
          sshd
          <span className="numeric font-mono text-body font-normal text-muted-foreground">
            {ports.length === 1 ? "port" : "ports"}{" "}
            <span className="text-tag-pink">{ports.join(", ")}</span>
          </span>
        </span>
      }
      state={<Status tone={verdict.tone} label={verdict.label} />}
      facts={
        <>
          {config.socket?.unit && (
            <Fact title="The systemd socket that holds the listener">
              held by <span className="font-mono text-foreground">{config.socket.unit}</span>
            </Fact>
          )}
          {matches > 0 && (
            <Fact>
              <Tag
                tone="warning"
                icon={Warning}
                title="Some values are overridden for particular users or addresses. What is shown is the unconditional configuration."
              >
                {matches === 1 ? "match block" : `${matches} match blocks`}
              </Tag>
            </Fact>
          )}
          {fromFile && (
            <Fact>
              <span className="inline-flex items-center gap-1 align-top">
                read from the file
                <Explain label="Why the file was read">
                  sshd would not print its configuration, so these are the values in{" "}
                  <span className="font-mono">{config.configFile ?? "sshd_config"}</span>, with
                  sshd&rsquo;s defaults for what it leaves out.
                </Explain>
              </span>
            </Fact>
          )}
          {notAtBoot && <Fact>not started at boot</Fact>}
        </>
      }
      command={
        startable ? (
          <Button size="sm" onClick={onStart} pending={starting} disabled={starting}>
            <Play aria-hidden />
            Start
          </Button>
        ) : (
          <Button size="sm" asChild>
            <Link href="/system-users">
              <Key aria-hidden />
              Add a key
            </Link>
          </Button>
        )
      }
      menu={verbs.length > 0 ? <VerbMenu verbs={verbs} label="SSH actions" /> : undefined}
    />
  )
}

/** The line while sshd's configuration is still being read: its final shape (D11). */
export function SSHIdentityWaiting() {
  return (
    <IdentityHeader
      slot="ssh-identity"
      className={HEAD_LINE}
      fallback={SecureConnection}
      title="sshd"
      state={<Status tone="unknown" label="reading" />}
      loading
      command
    />
  )
}
