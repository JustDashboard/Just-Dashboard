"use client"

import { useEffect, useRef, useState } from "react"
import { useConfirm } from "@/components/confirm-dialog"
import { CopyValue } from "@/components/copy"
import { Disclosure } from "@/components/form"
import { External, Layers } from "@/components/icons"
import { JobConsole, useJobConsole } from "@/components/job-console"
import { LoadingRows } from "@/components/loading"
import { ProductLogo } from "@/components/product-logo"
import { ErrorState, Notice } from "@/components/state"
import { Button } from "@/components/ui/button"
import { useAuth } from "@/hooks/use-auth"
import { usePoll } from "@/hooks/use-poll"
import { del, errorMessage, get, post, put } from "@/lib/api"
import { notify } from "@/lib/toast"
import type { Job, VMProvider, VMSetup } from "@/lib/types"
import { providerHref } from "@/lib/vms"
import { CloudFields } from "./cloud-fields"
import { providerLogo, useVMJobs } from "./shared"

const setupButton = "h-auto max-w-full whitespace-normal wrap-anywhere py-2"

type Props = { provider: VMProvider; refresh: () => void }

export function ProviderSetup({ provider, refresh }: Props) {
  const { can } = useAuth()
  if (provider.observations) {
    return (
      <Notice title="Read-only process inventory">
        These processes can include machines already listed by a manager. Check the manager before
        acting. Standalone processes are excluded from the fleet count.
      </Notice>
    )
  }
  const admin = can("system.admin")
  return (
    <div className="flex min-w-0 flex-col gap-3">
      {provider.status === "ready" && provider.message && (
        <Notice tone="warning" title="VM creation is unavailable">
          {provider.message}
        </Notice>
      )}
      {provider.status === "unavailable" && (
        <Notice
          tone="warning"
          title={`Cannot read ${provider.name}`}
          live="status"
          action={
            <Button className={setupButton} size="sm" variant="outline" onClick={refresh}>
              Check again
            </Button>
          }
        >
          {provider.message ?? "The provider did not return its inventory."}
        </Notice>
      )}
      {provider.cloud ? (
        admin &&
        (provider.connected || !!provider.fields?.length) && (
          <Connection
            key={`${provider.connectionDraft}:${provider.revision ?? "new"}`}
            provider={provider}
            refresh={refresh}
          />
        )
      ) : (
        <LocalSetup provider={provider} refresh={refresh} admin={admin} />
      )}
    </div>
  )
}

function subject(provider: VMProvider) {
  return {
    name: provider.name,
    mark: <ProductLogo size="sm" id={providerLogo(provider.id)} fallback={Layers} />,
  }
}

function Instructions({ href }: { href?: string }) {
  if (!href?.startsWith("https://")) return null
  return (
    <Button className={setupButton} asChild variant="outline" size="sm">
      <a href={href} target="_blank" rel="noopener noreferrer">
        Provider documentation <External aria-hidden />
      </a>
    </Button>
  )
}

function LocalSetup({ provider, refresh, admin }: Props & { admin: boolean }) {
  const base = providerHref(provider.id)
  const setup = usePoll((signal) => get<VMSetup>(`${base}/setup`, undefined, signal), 60000, [base])
  const { confirm, dialog } = useConfirm()
  const jobs = useVMJobs(admin)
  const active = jobs.data?.find(
    (item) =>
      item.kind === "packages.install" && item.target === provider.id && item.status === "running",
  )
  const { job, lines, running, open, attach, dismiss } = useJobConsole({
    recentJobs: jobs.data,
    onSuccess: () => {
      setup.refresh()
      refresh()
    },
  })
  const previous = useRef<string | undefined>(undefined)
  useEffect(() => {
    if (active && active.id !== previous.current && active.id !== job?.id) void open(active.id)
    previous.current = active?.id
  }, [active, job?.id, open])

  const plan = setup.data
  const ready = provider.status === "ready"
  if (!plan || plan.provider !== provider.id) {
    if (setup.error) return <ErrorState error={setup.error} retryable onRetry={setup.refresh} />
    return ready ? null : <LoadingRows rows={3} />
  }

  // Show and send the same reviewed plan, even across a poll. The server
  // checks the host again and refuses a plan that has since changed.
  const install = () =>
    confirm({
      title: "Install VM provider",
      subject: subject(provider),
      description: (
        <div className="space-y-2">
          <p>
            This changes packages on the server and may start system services. Review the changes
            before continuing.
          </p>
          {plan.additions?.length ? (
            <>
              <p>
                The dashboard verifies all {plan.additions.length} packages again before installing.
                If the selection changes, you’ll need to review it again.
              </p>
              <ul
                aria-label="Packages to install"
                className="max-h-48 space-y-1 overflow-y-auto rounded-md border border-hairline p-3 font-mono text-xs wrap-anywhere"
                // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- scroll the complete transaction with the keyboard before approving it
                tabIndex={0}
              >
                {plan.additions.map((item) => (
                  <li key={item.name + ":" + item.architecture}>
                    {item.name} · {item.version} · {item.architecture}
                  </li>
                ))}
              </ul>
            </>
          ) : (
            <code className="block text-xs wrap-anywhere">{plan.command}</code>
          )}
        </div>
      ),
      confirmLabel: "Install",
      action: async () => {
        try {
          const started = await post<Job>(`${base}/install`, { plan: plan.plan })
          attach(started)
          jobs.refresh()
          notify.success(`Started installing ${provider.name}`)
          return "reported" as const
        } catch (error) {
          setup.refresh()
          throw error
        }
      },
    })

  const content = (
    <div className="flex max-w-2xl min-w-0 flex-col gap-4">
      {!ready && (
        <Notice title={plan.toolDetected ? "Check the local service" : `Set up ${provider.name}`}>
          {plan.reason || provider.message}
        </Notice>
      )}
      <SetupSteps label="Requirements" items={plan.requirements} />
      {plan.command && !ready && (
        <CopyValue
          value={plan.command}
          label={plan.additions?.length ? "Manual installation command" : "Installation command"}
          framed
        />
      )}
      <div className="flex flex-wrap items-center gap-2">
        {admin && !ready && plan.canInstall && plan.plan && plan.command && !setup.error && (
          <Button className={setupButton} disabled={running || Boolean(active)} onClick={install}>
            Install {provider.name}
          </Button>
        )}
        <Instructions href={plan.docsURL} />
      </div>
      {!admin && !ready && plan.canInstall && (
        <Notice title="An administrator can install this provider." />
      )}
      <SetupSteps label={ready ? "Configuration" : "After installation"} items={plan.nextSteps} />
    </div>
  )
  return (
    <>
      {setup.error && <ErrorState error={setup.error} retryable onRetry={setup.refresh} />}
      {ready ? (
        <Disclosure summary="Provider setup" quiet>
          {content}
        </Disclosure>
      ) : (
        content
      )}
      <JobConsole job={job} lines={lines} onDismiss={running ? undefined : dismiss} />
      {dialog}
    </>
  )
}

function SetupSteps({ label, items }: { label: string; items: string[] }) {
  if (!items?.length) return null
  return (
    <div className="space-y-1.5">
      <h3 className="text-sm font-medium">{label}</h3>
      <ul className="list-disc space-y-1 pl-5 text-sm text-muted-foreground">
        {items.map((text) => (
          <li key={text} className="wrap-anywhere">
            {text}
          </li>
        ))}
      </ul>
    </div>
  )
}

function Connection({ provider, refresh }: Props) {
  const { can } = useAuth()
  const { confirm, dialog } = useConfirm()
  const [fields, setFields] = useState<Record<string, string>>({})
  const [error, setError] = useState("")
  const [saving, setSaving] = useState(false)
  const lock = useRef(false)
  const connected = provider.connected
  const path = `${providerHref(provider.id)}/connection`
  const revision = provider.revision ?? ""
  const inputs = provider.fields ?? []
  const draft = provider.connectionDraft
  const damaged = connected && !inputs.length
  const complete =
    Boolean(draft) &&
    inputs.length > 0 &&
    inputs.every((item) => item.optional || fields[item.key]?.trim())
  const save = async () => {
    if (lock.current || !complete) return
    lock.current = true
    setSaving(true)
    setError("")
    try {
      await put(path, { credentials: fields, revision, draft })
      setFields({})
      notify.success(`Connected to ${provider.name}`)
      refresh()
    } catch (cause) {
      setError(errorMessage(cause))
    } finally {
      setSaving(false)
      lock.current = false
    }
  }
  const disconnect = () =>
    confirm({
      title: "Disconnect cloud account",
      subject: subject(provider),
      description:
        "Remove the credentials saved for your dashboard account. Existing VMs keep running and the provider continues to bill for them.",
      confirmLabel: "Disconnect",
      action: async () => {
        await del(path, { body: { revision } })
        setFields({})
        refresh()
      },
    })

  const form = (
    <form
      autoComplete="off"
      className="flex max-w-xl min-w-0 flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault()
        void save()
      }}
    >
      {damaged ? (
        <Notice title="Saved credentials cannot be opened">
          Check the server’s master key first. You can also disconnect this account to remove the
          unreadable credentials, then connect again.
        </Notice>
      ) : (
        <>
          <Notice title={connected ? "Replace this connection" : `Connect to ${provider.name}`}>
            Use credentials limited to the resources you manage. The dashboard verifies inventory
            access and stores the credentials encrypted for your account.
            {connected &&
              " Saving replaces the current credentials and invalidates existing VM links."}
          </Notice>
          <fieldset disabled={saving} className="min-w-0">
            <CloudFields
              fields={inputs}
              values={fields}
              onChange={(key, value) => setFields((prev) => ({ ...prev, [key]: value }))}
            />
          </fieldset>
        </>
      )}
      {error && (
        <Notice tone="danger" live="alert" title="Could not save the connection">
          {error}
        </Notice>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {!damaged && (
          <Button className={setupButton} type="submit" pending={saving} disabled={!complete}>
            {connected ? "Replace connection" : "Connect account"}
          </Button>
        )}
        <Instructions href={provider.setupUrl} />
        {connected && can("destructive") && (
          <Button
            className={setupButton}
            type="button"
            variant="outline"
            disabled={saving}
            onClick={disconnect}
          >
            Disconnect
          </Button>
        )}
      </div>
    </form>
  )
  return (
    <>
      {connected && !damaged ? (
        <Disclosure quiet summary="Cloud connection">
          {form}
        </Disclosure>
      ) : (
        form
      )}
      {dialog}
    </>
  )
}
