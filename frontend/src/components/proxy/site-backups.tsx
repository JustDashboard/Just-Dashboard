"use client"

import { useId, useState } from "react"
import { Archive, RotateCounterClockwise, Trash } from "@/components/icons"
import { del, errorMessage, post } from "@/lib/api"
import { asListed } from "@/lib/current-row"
import { notify } from "@/lib/toast"
import { bytes, plural, relativeTime } from "@/lib/format"
import type { SiteBackup, SitePlacementResult } from "@/lib/types"
import type { PollState } from "@/hooks/use-poll"
import { useConfirm } from "@/components/confirm-dialog"
import { ChoiceList, ChoiceRow } from "@/components/choice-row"
import { Field } from "@/components/form"
import { Modal } from "@/components/modal"
import { Panel, PanelBody, PanelHeader } from "@/components/panel"
import { ProductLogo } from "@/components/product-logo"
import { EmptyState, ErrorState, Notice } from "@/components/state"
import { LoadingRows } from "@/components/loading"
import { VerbMenu } from "@/components/verbs"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Input } from "@/components/ui/input"

const SITE_NAME = /^[a-z0-9][a-z0-9._-]{0,63}$/

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)

function backupPath(b: SiteBackup) {
  return `/proxy/site-backups/${encodeURIComponent(b.layout)}/${encodeURIComponent(b.file)}`
}

/**
 * The copies deletes leave beside a site — <name>.bak — and the leftovers of
 * editors and package managers. nginx reads none of them and the Sites list
 * does not show them, so without this they are found only from a terminal. A
 * restore is tested like an import; a purge is for good.
 *
 * Each is one line: the file over where it is, how big and how old, and at
 * its end what a restore would do. A press on the row is the restore, or,
 * for a file that cannot be one, why.
 */
export function SiteBackupsPanel({
  backups,
  onRestored,
}: {
  /** Read by the page, which reads it again after every delete. */
  backups: PollState<SiteBackup[]>
  onRestored: (res: SitePlacementResult) => void
}) {
  const { confirm, dialog } = useConfirm(backups, backups.data)
  const [restoring, setRestoring] = useState<SiteBackup | null>(null)
  const { data, error, loading, refresh } = backups

  const purge = (row: SiteBackup) =>
    confirm((listed) => {
      const b = asListed(listed, row, (one) => one.path)
      return {
        title: `Delete ${b.file}`,
        confirmLabel: "Delete",
        description: (
          <p>
            <span className="font-id">{b.path}</span> is removed for good.
            {b.site && !b.siteExists
              ? ` It is the only copy of ${b.site} left on this host.`
              : " nginx never read it, so no site changes."}
          </p>
        ),
        action: async () => {
          await del(backupPath(b))
          refresh()
        },
      }
    })

  return (
    <>
      <Panel aria-label="Deleted & backups">
        <PanelHeader
          title="Deleted & backups"
          actions={
            data &&
            data.length > 0 && (
              <span className="numeric text-hint text-muted-foreground">
                {plural(data.length, "copy", "copies")}
              </span>
            )
          }
        />
        <PanelBody flush>
          {loading ? (
            <LoadingRows rows={2} />
          ) : error ? (
            <ErrorState error={error} />
          ) : !data?.length ? (
            <EmptyState
              icon={Archive}
              title="No backups"
              description="Deleting a site keeps its file here as <name>.bak, to restore or delete."
            />
          ) : (
            <ChoiceList aria-label="Deleted sites and backups" className="animate-rise">
              {data.map((b) => (
                <ChoiceRow
                  key={b.path}
                  // One that cannot be restored still answers a press, with
                  // why: a row that did nothing would be drawn without its
                  // edge, two pixels shorter than the rows around it.
                  onSelect={() =>
                    b.restorable
                      ? setRestoring(b)
                      : notify.info(`${b.file} cannot be restored`, {
                          description: b.reason ? `${capital(b.reason)}.` : undefined,
                        })
                  }
                  verb={b.restorable ? `Restore ${b.file}` : `Why ${b.file} cannot be restored`}
                  leading={<ProductLogo id={undefined} size="sm" fallback={Archive} />}
                  title={<span className="font-id">{b.file}</span>}
                  description={`${b.layout} · ${bytes(b.size)} · ${relativeTime(b.modified)}`}
                  trailing={
                    <span
                      className="max-w-64 truncate text-right text-hint text-muted-foreground max-sm:hidden"
                      title={!b.restorable ? `Cannot be restored: ${b.reason}.` : undefined}
                    >
                      {!b.restorable ? (
                        "cannot be restored"
                      ) : b.site && b.siteExists ? (
                        <>
                          <span className="font-id">{b.site}</span> exists
                        </>
                      ) : b.site ? (
                        <>
                          restores as <span className="font-id">{b.site}</span>
                        </>
                      ) : (
                        "restores under a name you give"
                      )}
                    </span>
                  }
                  actions={
                    <VerbMenu
                      label={`More actions for ${b.file}`}
                      verbs={[
                        ...(b.restorable
                          ? [
                              {
                                key: "restore",
                                label: "Restore",
                                icon: RotateCounterClockwise,
                                run: () => setRestoring(b),
                              },
                            ]
                          : []),
                        {
                          key: "delete",
                          label: "Delete for good",
                          icon: Trash,
                          danger: true,
                          run: () => purge(b),
                        },
                      ]}
                    />
                  }
                />
              ))}
            </ChoiceList>
          )}
        </PanelBody>
      </Panel>
      {restoring && (
        <RestoreDialog
          key={restoring.path}
          backup={restoring}
          onClose={() => setRestoring(null)}
          onRestored={(res) => {
            refresh()
            onRestored(res)
          }}
        />
      )}
      {dialog}
    </>
  )
}

function RestoreDialog({
  backup,
  onClose,
  onRestored,
}: {
  backup: SiteBackup
  onClose: () => void
  onRestored: (res: SitePlacementResult) => void
}) {
  const form = useId()
  const [name, setName] = useState(backup.siteExists ? "" : (backup.site ?? ""))
  const [enable, setEnable] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const value = name.trim()
  const invalid = value !== "" && !SITE_NAME.test(value)
  const taken = backup.siteExists && value === backup.site

  const submit = async () => {
    if (!value || invalid || taken) return
    setBusy(true)
    setError(undefined)
    try {
      const res = await post<SitePlacementResult>(`${backupPath(backup)}/restore`, {
        as: value,
        enable,
        reload: true,
      })
      onRestored(res)
      onClose()
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      open
      onOpenChange={(next) => !busy && !next && onClose()}
      title={`Restore ${backup.file}`}
      size="sm"
      footer={
        <>
          <Button variant="outline" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button
            type="submit"
            form={form}
            disabled={busy || !value || invalid || taken}
            pending={busy}
          >
            {enable ? "Restore and reload" : "Restore"}
          </Button>
        </>
      }
    >
      <form
        id={form}
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault()
          void submit()
        }}
      >
        {error && (
          <Notice title="Not restored" tone="danger">
            <span className="break-words whitespace-pre-wrap">{error}</span>
          </Notice>
        )}
        <Field
          label="Site name"
          htmlFor="site-restore-name"
          error={
            invalid
              ? "Lower-case letters, digits, dots, dashes and underscores, up to 64."
              : taken
                ? `${backup.site} exists — give the copy another name.`
                : undefined
          }
          hint={`Written into ${backup.layout} and tested by nginx; the backup stays where it is.`}
        >
          <Input
            id="site-restore-name"
            autoFocus
            autoComplete="off"
            spellCheck={false}
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="font-id"
          />
        </Field>
        {backup.layout === "sites-available" && (
          <label className="flex items-center gap-2 text-hint text-muted-foreground">
            <Checkbox checked={enable} onCheckedChange={(v) => setEnable(v === true)} />
            Enable it, and reload nginx
          </label>
        )}
      </form>
    </Modal>
  )
}
