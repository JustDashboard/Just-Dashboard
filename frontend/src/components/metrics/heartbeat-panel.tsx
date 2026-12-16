"use client"

import { useId, useState } from "react"
import { ApiError, del, post, put } from "@/lib/api"
import { relativeTime, timestamp } from "@/lib/format"
import { cadenceWords, heartbeatStatus, type HostHeartbeat } from "@/lib/host-alerts"
import { notify } from "@/lib/toast"
import { useConfirm } from "@/components/confirm-dialog"
import { Fact, FactLine } from "@/components/fact-line"
import { Field, FormNote } from "@/components/form"
import { Heart, Pause, Pencil, Trash } from "@/components/icons"
import { useHubSession } from "@/components/network/hub-session"
import { Panel, PanelBody, PanelHeader } from "@/components/panel"
import { ProductLogo } from "@/components/product-logo"
import { SidePanel, SidePanelFooter } from "@/components/side-panel"
import { EmptyState, ErrorState } from "@/components/state"
import { Status } from "@/components/status-dot"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { VerbMenu } from "@/components/verbs"

const path = "/system/alerts/heartbeat"

/** The only host alert that must be raised by a different machine. */
export function HeartbeatPanel({
  heartbeat,
  refresh,
}: {
  heartbeat: HostHeartbeat
  refresh: () => void
}) {
  const hub = useHubSession()
  const { confirm, dialog } = useConfirm()
  const [editing, setEditing] = useState(false)
  const [busy, setBusy] = useState(false)
  const { configured, enabled, lastAttempt, lastSuccess, error } = heartbeat
  const cadence = cadenceWords(heartbeat.intervalSeconds)
  const unreadable = !enabled && !!error

  const sendOrResume = async () => {
    setBusy(true)
    try {
      if (enabled) {
        const ping = await post<HostHeartbeat>(`${path}/test`, {})
        if (ping.error) notify.error("Heartbeat failed", ping.error)
        else notify.success("Ping accepted", { description: "Confirm receipt on the monitor." })
      } else {
        await put(path, { enabled: true })
        notify.success("Heartbeat resumed")
      }
      refresh()
    } catch (err) {
      notify.error(enabled ? "Could not send a ping" : "Could not resume the heartbeat", err)
    } finally {
      setBusy(false)
    }
  }

  const stop = (remove: boolean) => {
    const verb = remove ? "Remove" : "Pause"
    confirm({
      title: `${verb} server heartbeat`,
      confirmLabel: `${verb} heartbeat`,
      subject: {
        mark: <ProductLogo size="sm" fallback={Heart} />,
        name: "Server heartbeat",
        facts: remove ? "Forget the ping URL" : "Keep the ping URL",
      },
      description:
        "The external monitor may alert when pings stop. Pause the check there first to avoid a false alarm.",
      action: async () => {
        if (remove) await del(path)
        else await put(path, { enabled: false })
      },
      onDone: refresh,
    })
  }

  return (
    <Panel plain aria-label="Server heartbeat">
      <PanelHeader
        title="Server heartbeat"
        actions={
          configured &&
          !hub && (
            <>
              {!unreadable && (
                <Button size="sm" variant="outline" pending={busy} onClick={sendOrResume}>
                  {enabled ? "Ping now" : "Resume"}
                </Button>
              )}
              <VerbMenu
                label="Heartbeat actions"
                verbs={[
                  {
                    key: "edit",
                    label: "Replace URL",
                    icon: Pencil,
                    disabled: busy,
                    run: () => setEditing(true),
                  },
                  ...(enabled
                    ? [
                        {
                          key: "pause",
                          label: "Pause",
                          icon: Pause,
                          disabled: busy,
                          run: () => stop(false),
                        },
                      ]
                    : []),
                  {
                    key: "remove",
                    label: "Remove",
                    icon: Trash,
                    danger: true,
                    disabled: busy,
                    run: () => stop(true),
                  },
                ]}
              />
            </>
          )
        }
      />
      <PanelBody className="space-y-2">
        {!configured && error ? (
          <ErrorState error={new Error(error)} retryable onRetry={refresh} />
        ) : configured ? (
          <>
            <FactLine className="numeric text-hint text-muted-foreground">
              <Fact>
                <Status {...heartbeatStatus(heartbeat)} />
              </Fact>
              {enabled && <Fact>{cadence}</Fact>}
              {lastAttempt && lastAttempt !== lastSuccess && (
                <Fact title={timestamp(lastAttempt)}>Attempted {relativeTime(lastAttempt)}</Fact>
              )}
              {lastSuccess && (
                <Fact title={timestamp(lastSuccess)}>Last success {relativeTime(lastSuccess)}</Fact>
              )}
            </FactLine>
            {error && (
              <FormNote role="alert" tone="danger">
                {error}
              </FormNote>
            )}
          </>
        ) : (
          <EmptyState
            className="py-5"
            icon={Heart}
            title="Get alerted if this server goes offline"
            description="An external monitor can alert you in Telegram or Slack when this server stops sending pings."
            action={
              !hub && (
                <Button size="sm" variant="outline" onClick={() => setEditing(true)}>
                  Set up heartbeat
                </Button>
              )
            }
          />
        )}
        {hub && <FormNote>Sign in directly to change or test the heartbeat.</FormNote>}
      </PanelBody>
      {!hub && (configured || !error) && (
        <>
          <SidePanel
            open={editing}
            onOpenChange={setEditing}
            size="sm"
            title={configured ? "Replace ping URL" : "Set up server heartbeat"}
            description="Send regular pings to an external monitor."
          >
            {editing && (
              <HeartbeatForm
                replacing={configured}
                enabled={!configured || enabled}
                cadence={cadence}
                close={() => setEditing(false)}
                refresh={refresh}
              />
            )}
          </SidePanel>
          {dialog}
        </>
      )}
    </Panel>
  )
}

// Mount a fresh form each time. Neither a saved URL nor a discarded draft is ever filled in.
function HeartbeatForm({
  replacing,
  enabled,
  cadence,
  close,
  refresh,
}: {
  replacing: boolean
  enabled: boolean
  cadence: string
  close: () => void
  refresh: () => void
}) {
  const formId = useId()
  const [url, setUrl] = useState("")
  const [saving, setSaving] = useState(false)
  const [problem, setProblem] = useState<string>()
  const save = async () => {
    setSaving(true)
    setProblem(undefined)
    try {
      await put(path, { enabled, url: url.trim() })
      notify.success("Heartbeat saved", {
        description: enabled
          ? "Confirm the first ping on the external monitor."
          : "Resume to start sending pings.",
      })
      close()
      refresh()
    } catch (err) {
      if (err instanceof ApiError && err.status < 500) setProblem(err.message)
      else notify.error("Could not save the heartbeat", err)
    } finally {
      setSaving(false)
    }
  }

  return (
    <form
      id={formId}
      className="flex flex-col gap-5"
      onSubmit={(event) => {
        event.preventDefault()
        void save()
      }}
    >
      <ol className="list-decimal space-y-2 pl-5 text-body leading-relaxed">
        <li>
          On another machine or a hosted service, create a check that expects a ping {cadence}.
          Allow 2–3 minutes of grace.
        </li>
        <li>Connect Telegram or Slack there so the monitor can alert you when pings stop.</li>
        <li>
          Paste the check’s ping URL below. After enabling it, confirm the monitor receives a ping.
        </li>
      </ol>
      <Field
        label="Ping URL"
        error={problem}
        hint="Public HTTPS on port 443. The URL stays hidden after saving."
      >
        <Input
          type="password"
          autoComplete="new-password"
          spellCheck={false}
          placeholder="https://…"
          value={url}
          disabled={saving}
          onChange={(event) => {
            setUrl(event.target.value)
            setProblem(undefined)
          }}
        />
      </Field>
      {replacing && (
        <FormNote tone="warning">
          {enabled
            ? "The previous monitor may alert when its pings stop."
            : "The heartbeat will stay paused."}
        </FormNote>
      )}
      <SidePanelFooter>
        <Button type="button" variant="outline" onClick={close} disabled={saving}>
          Cancel
        </Button>
        <Button type="submit" form={formId} pending={saving} disabled={!url.trim()}>
          {replacing ? "Replace URL" : "Enable heartbeat"}
        </Button>
      </SidePanelFooter>
    </form>
  )
}
