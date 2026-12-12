"use client"

import { useEffect, useRef, useState } from "react"
import { post } from "@/lib/api"
import { notify } from "@/lib/toast"
import type { EngineInstallHint, Job } from "@/lib/types"
import { useAuth } from "@/hooks/use-auth"
import { CopyButton } from "@/components/copy"
import { Fact, FactLine } from "@/components/fact-line"
import { InstallHandoff, usePackageKnown } from "@/components/install-handoff"
import { JobConsole, useJobConsole } from "@/components/job-console"
import { LoadingRows } from "@/components/loading"
import { MissingThing } from "@/components/missing-thing"
import { Status } from "@/components/status-dot"
import { EngineHead } from "@/components/security/engine-head"
import type { EngineId } from "@/components/security/intrusion-model"
import { cn } from "@/lib/utils"

/**
 * An engine's facts after its state on its line: words, mono for a version
 * or an address, amber for the one that is late.
 *
 * A function that returns the `Fact`s themselves, called inside the line, not
 * a component around them: `FactLine` draws a child that is not a `Fact` as
 * one fact, so a wrapper's facts stood inside that one with every dot showing,
 * the first one's too.
 */
export function engineFacts(
  facts: { key: string; text: string; mono?: boolean; tone?: "warning" }[],
) {
  return facts.map((fact) => (
    <Fact key={fact.key}>
      <span
        data-fact={fact.key}
        className={cn(fact.mono && "font-mono", fact.tone === "warning" && "text-warning")}
      >
        {fact.text}
      </span>
    </Fact>
  ))
}

/**
 * An engine's view while its read is out, in the shape it will have: the
 * engine's line, then the rows of its first table. `EngineWaiting` draws the
 * reading lines these views no longer open on, so they hold their own.
 */
export function EngineHolding({ id, name }: { id: EngineId; name: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-6" aria-busy="true">
      <EngineHead
        id={id}
        name={name}
        state={<Status tone="unknown" label="reading" />}
        facts={<FactLine>{" "}</FactLine>}
      />
      <LoadingRows rows={6} hold label={`Reading ${name}`} />
    </div>
  )
}

/**
 * An engine that is not on this server: what it adds, in one sentence, and
 * the way to install it here. Where the package manager has the package the
 * install runs from the page; where it does not, the distribution's own step
 * is said with the commands to copy, because a button that ends in "Unable to
 * locate package" is worse than the sentence.
 */
export function EngineMissing({
  id,
  name,
  pkg,
  hint,
  children,
  onInstalled,
}: {
  id: EngineId
  name: string
  pkg: string
  hint?: EngineInstallHint
  children: React.ReactNode
  onInstalled: () => void
}) {
  const known = usePackageKnown(pkg)
  if (known === "known") {
    return (
      <InstallHandoff
        pkg={pkg}
        products={id === "suricata" ? [] : [id]}
        title={`${name} is not installed`}
        onInstalled={onInstalled}
        phases={false}
      >
        {children}
      </InstallHandoff>
    )
  }
  return (
    <MissingThing
      reason="not-installed"
      size="block"
      thing={id === "suricata" ? undefined : id}
      title={`${name} is not installed`}
      step={
        known === "asking" ? (
          <span className="text-hint text-muted-foreground">Asking the package manager…</span>
        ) : undefined
      }
      more={hint && known !== "asking" ? <InstallSteps hint={hint} /> : undefined}
    >
      {children}
    </MissingThing>
  )
}

function InstallSteps({ hint }: { hint: EngineInstallHint }) {
  return (
    <div className="flex min-w-0 flex-col gap-2" data-slot="install-steps">
      <p className="text-body text-muted-foreground">
        {hint.distro && <span className="text-foreground">{hint.distro}: </span>}
        {hint.words}
      </p>
      {(hint.commands ?? []).length > 0 && (
        <ol className="flex min-w-0 flex-col gap-1.5">
          {(hint.commands ?? []).map((command) => (
            <li key={command} className="flex min-w-0 items-center gap-2">
              <code className="min-w-0 flex-1 truncate rounded-md bg-muted px-2 py-1 font-mono text-hint">
                {command}
              </code>
              <CopyButton text={command} label={`Copy ${command}`} />
            </li>
          ))}
        </ol>
      )}
    </div>
  )
}

/**
 * The one console an engine's fixes stream into, under its findings. Each fix
 * that is a job starts here; the view reads again when the job ends.
 */
export function useEngineJob(onDone: () => void) {
  const console_ = useJobConsole({ onSuccess: onDone })
  const [starting, setStarting] = useState<string | null>(null)
  // A job that fails has often changed something on its way (a collection
  // installed before the configuration was refused): the view reads again
  // then too, once per job.
  const status = console_.job?.status
  const failedId = status === "failed" || status === "cancelled" ? console_.job?.id : undefined
  const done = useRef(onDone)
  useEffect(() => {
    done.current = onDone
  })
  useEffect(() => {
    if (failedId) done.current()
  }, [failedId])
  const start = async (key: string, path: string, body: unknown, what: string) => {
    setStarting(key)
    try {
      console_.attach(await post<Job>(path, body))
    } catch (err) {
      notify.error(`Could not start ${what}`, err)
    } finally {
      setStarting(null)
    }
  }
  const busy = starting !== null || console_.running
  const panel = console_.job ? (
    <JobConsole
      job={console_.job}
      lines={console_.lines}
      onDismiss={console_.dismiss}
      onCancel={console_.cancel}
    />
  ) : null
  return { start, busy, starting, panel }
}

/** Whether the reader may run an engine's fixes: every one is root on the host. */
export function useEngineAdmin() {
  const { can } = useAuth()
  return can("system.admin")
}
