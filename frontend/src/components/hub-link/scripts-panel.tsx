"use client"

import { useState } from "react"
import { Terminal } from "@/components/icons"
import { del, get, put } from "@/lib/api"
import { shortDigest } from "@/lib/format"
import { notify } from "@/lib/toast"
import type { HubScript, HubScripts } from "@/lib/types"
import { usePoll } from "@/hooks/use-poll"
import { MarkTile } from "@/components/account-link/marks"
import { ChoiceList, ChoiceListSkeleton, ChoiceRow } from "@/components/choice-row"
import { CodeBlock } from "@/components/code"
import { Detail, DetailList } from "@/components/detail-list"
import { Modal } from "@/components/modal"
import { Section } from "@/components/section"
import { EmptyState, ErrorState } from "@/components/state"
import { Status } from "@/components/status-dot"
import { Button } from "@/components/ui/button"

const SCRIPTS = "/dashboard/hub/scripts"

/**
 * Script sources belong to this local session. Read them only on demand, outside the shell's
 * shared status, and never swap in another revision while the owner is reviewing one.
 */
export function ScriptsPanel({
  serverId,
  host,
  className,
}: {
  serverId: string
  host: string
  className?: string
}) {
  const [review, setReview] = useState<HubScript>()
  const [generation, setGeneration] = useState(0)
  const { data, loading, error } = usePoll(
    async (signal) => {
      const result = await get<HubScripts>(SCRIPTS, { serverId }, signal)
      if (result.serverId !== serverId) throw new Error("The hub link changed. Reload the page.")
      return result
    },
    0,
    [serverId, generation],
  )
  // Drop the old approvals immediately, including after a refusal for a changed definition.
  const refresh = () => {
    setReview(undefined)
    setGeneration((n) => n + 1)
  }
  return (
    <Section
      title="Local scripts"
      className={className}
      actions={
        !error && (
          <Button size="xs" variant="outline" onClick={refresh} pending={loading}>
            Refresh
          </Button>
        )
      }
    >
      {error ? (
        <ErrorState what="local scripts" error={error} onRetry={refresh} />
      ) : !data ? (
        <ChoiceListSkeleton rows={1} lines={2} />
      ) : data.scripts.length === 0 ? (
        <EmptyState
          icon={Terminal}
          title="No local scripts"
          description={
            <>
              As root, put a UTF-8 shell script such as{" "}
              <code className="font-mono wrap-anywhere">
                /etc/just-dashboard/hub-scripts/weekly-check.sh
              </code>{" "}
              on this server, then refresh. Use a regular file of up to 64 KiB. Root must own the
              file and folders, with no group or other write access.
            </>
          }
        />
      ) : (
        <>
          <p className="max-w-prose text-body text-muted-foreground">
            Open a script to review its source. The hub sees only approved IDs and revisions.
            Editing a script ends its approval. Turning off script runs revokes all approvals.
          </p>
          <ChoiceList>
            {data.scripts.map((script) => (
              <ChoiceRow
                key={script.id}
                leading={<MarkTile mark={{ glyph: Terminal, hue: "var(--tag-violet)" }} />}
                verb={`Review ${script.id}`}
                title={<span className="font-mono">{script.id}</span>}
                description={<span className="font-mono">{shortDigest(script.revision)}</span>}
                trailing={
                  script.approved ? (
                    <Status tone="running" label="Approved" />
                  ) : script.saved ? (
                    <Status tone="notice" label="Saved" />
                  ) : (
                    <Status tone="stopped" label="Not saved" />
                  )
                }
                onSelect={() => setReview(script)}
              />
            ))}
          </ChoiceList>
          {review && (
            <ScriptReview
              host={host}
              definitions={data}
              script={review}
              onClose={() => setReview(undefined)}
              onRefresh={refresh}
            />
          )}
        </>
      )}
    </Section>
  )
}

type Action = "save" | "approve" | "remove"

function ScriptReview({
  host,
  definitions,
  script,
  onClose,
  onRefresh,
}: {
  host: string
  definitions: HubScripts
  script: HubScript
  onClose: () => void
  onRefresh: () => void
}) {
  const [busy, setBusy] = useState<Action>()
  const { serverId, identity, limits } = definitions
  const { id, revision, saved, approved, source } = script
  const change = async (action: Action) => {
    const path = `${SCRIPTS}/${encodeURIComponent(id)}`
    setBusy(action)
    try {
      if (action === "remove") {
        await del(path, { query: { serverId, revision } })
        notify.success(approved ? "Approval revoked" : "Saved revision removed")
      } else {
        await put(path, { serverId, revision, approved: action === "approve" })
        if (action === "save") {
          notify.success("Revision saved", { description: `Open ${id} again to approve it.` })
        } else {
          notify.success(`Approved ${id} for ${host}`)
        }
      }
    } catch (err) {
      notify.error(`Could not ${action} this revision`, err)
    } finally {
      onRefresh()
    }
  }
  return (
    <Modal
      open
      size="lg"
      initialFocus="body"
      title="Review script"
      description={`Review ${id} and its execution settings for ${host}.`}
      onOpenChange={(open) => {
        if (!open && !busy) onClose()
      }}
      footer={
        <>
          <Button variant="ghost" disabled={!!busy} onClick={onClose}>
            Cancel
          </Button>
          {saved && (
            <Button
              variant={approved ? "destructive" : "outline"}
              pending={busy === "remove"}
              disabled={!!busy}
              onClick={() => void change("remove")}
            >
              {approved ? "Revoke" : "Discard"}
            </Button>
          )}
          {!approved && (
            <Button
              variant="outline"
              disabled={!!busy}
              pending={busy === "save" || busy === "approve"}
              onClick={() => void change(saved ? "approve" : "save")}
            >
              {saved ? "Approve" : "Save"}
            </Button>
          )}
        </>
      }
    >
      <div className="flex min-w-0 flex-col gap-4">
        <DetailList size="body">
          <Detail label="Script" mono className="wrap-anywhere">
            {id}
          </Detail>
          <Detail label="Hub" mono className="wrap-anywhere">
            {host}
          </Detail>
          <Detail label="Runs as">{identity}</Detail>
          <Detail label="Limits">{limits}</Detail>
          <Detail label="SHA-256" mono className="wrap-anywhere">
            {revision}
          </Detail>
        </DetailList>
        <CodeBlock title={`${id}.sh`} copy={source}>
          <span dir="ltr" className="block wrap-anywhere whitespace-pre-wrap">
            {source}
          </span>
        </CodeBlock>
        <p className="text-body text-muted-foreground">
          {approved
            ? "The hub can run this revision now or on a schedule. Revoke removes the saved revision and prevents future runs. The file stays on this server."
            : saved
              ? "Approving lets this hub run this exact revision now or on a schedule. Discard removes the saved revision and keeps the file on this server."
              : "Save pins this revision on this server. The hub can run it only after you approve it separately."}
        </p>
      </div>
    </Modal>
  )
}
