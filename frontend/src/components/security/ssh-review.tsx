"use client"

import { useRef, useState } from "react"
import { get, post } from "@/lib/api"
import type { Job, SSHDConfig } from "@/lib/types"
import { useHostName } from "@/hooks/use-metrics"
import { usePoll } from "@/hooks/use-poll"
import { TextLink } from "@/components/inline-link"
import { Modal } from "@/components/modal"
import { boundaryVerdict } from "@/components/security/boundary"
import { BoundaryImpacts, useBoundaryCheck } from "@/components/security/boundary-view"
import { addedPorts, matchesSetting } from "@/components/security/ssh-model"
import { Button } from "@/components/ui/button"
import { Switch } from "@/components/ui/switch"

/**
 * The review Save opens: each staged directive with the value sshd runs and
 * the value it would, what the change does to the way the dashboard is
 * reached, and which recovery stands behind it. Where the host has the
 * watchdog the change is kept only once this session confirms a fresh
 * dashboard response, unless the reader turns that off here.
 *
 * Port, forwarding and AllowUsers decide who can still open a tunnel to the
 * dashboard, so the staged change is judged against the boundary while the
 * review is open: an effect is acknowledged by applying, a cut holds the
 * button, and the server decides again whatever this says.
 *
 * A port move says the two things it leaves behind: the firewall has to admit
 * the new port before sshd moves (the server refuses the change until it
 * does), and fail2ban's sshd jail bans on the port named `ssh`, which is 22.
 */
export function ApplyReview({
  config,
  changes,
  recoverable,
  onBusy,
  onClose,
  onApplied,
}: {
  config: SSHDConfig
  changes: Record<string, string>
  recoverable: boolean
  onBusy: (busy: boolean) => void
  onClose: () => void
  onApplied: (job: Job) => void
}) {
  const host = useHostName()
  const cancel = useRef<HTMLButtonElement>(null)
  const [confirmAfter, setConfirmAfter] = useState(true)
  const [busy, setBusy] = useState(false)
  const [refusal, setRefusal] = useState<string>()
  const boundary = useBoundaryCheck({ kind: "ssh", settings: changes })
  const crossing = boundaryVerdict(boundary.impacts ?? [])
  const pendingApply = recoverable && confirmAfter
  const keys = Object.keys(changes)
  const moved = addedPorts(config, changes.port)
  const conditional = keys.flatMap((key) =>
    matchesSetting(config, key).map((block) => ({ key, block })),
  )
  // Asked only for a port move: whether a jail watches sshd at all.
  const fail2ban = usePoll<{ jails?: { name: string }[] }>(
    (signal) => get("/fail2ban/", undefined, signal),
    0,
    [],
    { enabled: moved.length > 0 },
  )
  const jailed = fail2ban.data?.jails?.some((jail) => jail.name === "sshd")

  const blocked = busy || boundary.checking || crossing === "refused"
  const apply = async () => {
    if (blocked) return
    setBusy(true)
    onBusy(true)
    setRefusal(undefined)
    try {
      // The plan, including every lockout guard, is checked before this
      // returns, so a refusal is this dialog's answer. What comes back is a
      // job for the write, the sshd -t and the reload, which is the part
      // worth watching: this is the one operation where "it said it worked"
      // is not the same as knowing the daemon came back.
      const job = await post<Job>(
        "/ssh/config",
        {
          settings: changes,
          ...(crossing === "acknowledge" && { acknowledgeBoundary: true }),
        },
        { networkApply: pendingApply ? "pending" : undefined },
      )
      onApplied(job)
    } catch (err) {
      setRefusal(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
      onBusy(false)
    }
  }

  return (
    <Modal
      open
      onOpenChange={(open) => !open && !busy && onClose()}
      title="Apply SSH changes"
      initialFocus={cancel}
      description="What changes, what it does to the way the dashboard is reached, and how it is undone."
      footer={
        <>
          <Button ref={cancel} variant="outline" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button onClick={() => void apply()} pending={busy} disabled={blocked}>
            Test and apply
          </Button>
        </>
      }
    >
      <div className="space-y-4 text-body leading-relaxed wrap-anywhere">
        <p>
          Review SSH access on <strong>{host || "this server"}</strong>. Existing sessions stay
          open.
        </p>
        <ul aria-label="Staged changes" className="space-y-1">
          {keys.map((key) => {
            const s = config.settings.find((candidate) => candidate.key === key)
            return (
              <li key={key} className="flex min-w-0 flex-wrap items-baseline gap-x-2">
                <span className="font-medium">{s?.label ?? key}</span>
                <span className="min-w-0 font-mono text-hint wrap-anywhere text-muted-foreground">
                  {s?.value || "unset"} → {changes[key] || "unset"}
                </span>
              </li>
            )
          })}
        </ul>
        <p>
          Written to <code className="font-mono">{config.managedFile}</code>, tested with
          sshd&rsquo;s own parser and put back if the test fails or sshd does not take the value.
        </p>
        {config.legacyFile && (
          <p data-slot="ssh-legacy-fold">
            The lines of <code className="font-mono">{config.legacyFile}</code> move there too, and
            it is removed. A line another file was beating moves as a comment.
          </p>
        )}
        {conditional.length > 0 && (
          <ul aria-label="Kept by Match blocks" className="space-y-1">
            {conditional.map(({ key, block }) => (
              <li key={`${key}-${block.file}-${block.line}`}>
                <span className="font-mono">Match {block.criteria}</span> keeps its own{" "}
                {config.settings.find((s) => s.key === key)?.label ?? key} for whom it matches.{" "}
                <span className="font-mono text-hint text-muted-foreground">
                  {block.file}:{block.line}
                </span>
              </li>
            ))}
          </ul>
        )}
        {moved.length > 0 && (
          <ul aria-label="Before sshd moves" className="space-y-1" data-slot="ssh-port-move">
            <li>
              The firewall must already allow <span className="font-mono">{moved.join(", ")}</span>.{" "}
              <TextLink href="/network/firewall">Firewall</TextLink>
            </li>
            {jailed && (
              <li>
                fail2ban&rsquo;s sshd jail bans on port <span className="font-mono">ssh</span>,
                which is 22. <TextLink href="/security/intrusion/jails/sshd">Jail</TextLink>
              </li>
            )}
          </ul>
        )}
        <BoundaryImpacts impacts={boundary.impacts} />
        {recoverable && (
          <label className="flex min-h-9 items-center justify-between gap-4 border-y border-hairline py-2 font-medium">
            Restore unless confirmed within 90 seconds
            <Switch
              checked={confirmAfter}
              disabled={busy}
              onCheckedChange={setConfirmAfter}
              aria-label="Restore unless confirmed after reconnecting"
            />
          </label>
        )}
        {pendingApply ? (
          <p>
            The previous files are kept by the host. Unless you verify a new dashboard response and
            confirm within 90 seconds, the host restores them and reloads sshd, even if this
            dashboard can no longer be reached.
          </p>
        ) : (
          <p className="text-destructive">
            Keep this session open and confirm you can still log in from a second terminal before
            closing it.
          </p>
        )}
        {refusal && (
          <p role="alert" className="animate-rise text-destructive">
            {refusal}
          </p>
        )}
      </div>
    </Modal>
  )
}
