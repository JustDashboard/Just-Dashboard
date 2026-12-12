"use client"

import { useState } from "react"
import { post } from "@/lib/api"
import type { BackupJob } from "@/lib/types"
import { ChoiceGrid, ProductCard } from "@/components/choice-card"
import { Field, FieldRow, FormNote, OptionList, OptionRow } from "@/components/form"
import { CloudUpload, Servers } from "@/components/icons"
import { Status } from "@/components/status-dot"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { encrypts } from "@/components/backups/encryption"
import {
  draftSecrets,
  draftTarget,
  keepsCredentials,
  whereProblem,
  type JobDraft,
} from "@/components/backups/job-draft"
import { destinations, type Destination } from "@/components/backups/marks"
import { partnerSentence, rcloneService } from "@/components/backups/shared"

type Kind = BackupJob["targetKind"]

/** The kinds of place a backup can be kept, as a person would name them. */
const KINDS: { kind: Kind; label: string; detail: string; product?: string }[] = [
  { kind: "local", label: "This server", detail: "A folder on its own disk" },
  { kind: "s3", label: "S3 bucket", detail: "Amazon S3, Cloudflare R2, MinIO", product: "aws" },
  { kind: "b2", label: "Backblaze B2", detail: "A B2 bucket", product: "backblaze" },
  { kind: "sftp", label: "SFTP server", detail: "Another machine, over SSH" },
  { kind: "rclone", label: "Cloud drive", detail: "Google Drive, OneDrive, Dropbox" },
]

/**
 * Where the copies go, as one choice: a place the other backups already
 * write to, taken with its keys, or a kind of place and its few fields.
 *
 * It was a select of five kinds over whichever fields the kind needed, with
 * the keys typed again for every job that wrote to the same bucket, and no
 * way to find out the place worked before the first run failed there at
 * three in the morning. So a place already in use is offered first and
 * costs one press, and *Test* tries the destination as it is typed: it signs
 * in, makes the folder and writes a file there.
 */
export function WhereFields({
  draft,
  onChange,
  opened,
  jobs,
}: {
  draft: JobDraft
  onChange: (patch: Partial<JobDraft>) => void
  /** The job being edited, as it was saved. */
  opened?: BackupJob
  /** Every job, for the places already written to. */
  jobs: BackupJob[]
}) {
  if (opened?.peer) {
    return (
      <p className="text-body text-muted-foreground">
        {partnerSentence(opened)} It writes there over SFTP on the tailnet, always encrypted, with
        the keeper&apos;s host key pinned since they were paired; pairing them again in Just Hub
        changes it.
      </p>
    )
  }
  // A place another job writes to off this server, which is where keys are:
  // a folder here is its path and nothing else, and is the first kind below.
  const used = destinations(
    jobs.filter((job) => !job.peer && job.id !== opened?.id && job.targetKind !== "local"),
  )
  const from = used.find((place) => place.jobs.some((job) => job.id === draft.destinationFrom))
  // Leaving this server's disk for a place somebody else holds puts the
  // encryption back to that place's default, which is on: "not encrypted"
  // was an answer about a folder on this server, and carrying it silently to
  // a bucket sent plain archives off the machine.
  const pickKind = (kind: Kind) =>
    onChange({
      targetKind: kind,
      destinationFrom: null,
      ...(draft.targetKind === "local" && kind !== "local" && draft.encrypt === false
        ? { encrypt: null }
        : {}),
    })
  const pickPlace = (place: Destination) =>
    onChange({
      targetKind: place.jobs[0].targetKind,
      destinationFrom: place.jobs[0].id,
      ...(draft.targetKind === "local" && draft.encrypt === false ? { encrypt: null } : {}),
    })
  const kept = keepsCredentials(draft, opened)
  const encrypt = encrypts(draft.encrypt, draft.targetKind)

  return (
    <div className="flex min-w-0 flex-col gap-5">
      <ChoiceGrid mode="single" label="Destination" columns={3} className="grid-cols-1 gap-2">
        {used.map((place) => (
          <ProductCard
            key={place.key}
            product={place.product}
            fallback={CloudUpload}
            label={place.service}
            detail={place.place}
            mono
            selected={from === place}
            onClick={() => pickPlace(place)}
          >
            <span className="truncate text-micro text-muted-foreground">
              where {place.jobs[0].name} goes
            </span>
          </ProductCard>
        ))}
        {KINDS.map((option) => (
          <ProductCard
            key={option.kind}
            product={option.product}
            fallback={option.kind === "local" ? Servers : CloudUpload}
            label={option.label}
            detail={option.detail}
            selected={!from && draft.targetKind === option.kind}
            onClick={() => pickKind(option.kind)}
          />
        ))}
      </ChoiceGrid>

      {from ? (
        <FormNote>
          Written to the same place as {from.jobs[0].name}, with the keys saved for it.
        </FormNote>
      ) : draft.targetKind === "local" ? (
        <Field
          label="Folder"
          htmlFor="job-path"
          hint="Made if it is not there. On the same disk as what it copies: it survives a mistake, not the loss of the server."
        >
          <Input
            id="job-path"
            value={draft.path}
            onChange={(event) => onChange({ path: event.target.value })}
            spellCheck={false}
            className="font-mono"
          />
        </Field>
      ) : draft.targetKind === "sftp" ? (
        <SftpFields draft={draft} onChange={onChange} opened={opened} kept={kept} />
      ) : draft.targetKind === "rclone" ? (
        <RcloneFields draft={draft} onChange={onChange} opened={opened} kept={kept} />
      ) : (
        <BucketFields draft={draft} onChange={onChange} kept={kept} />
      )}

      <OptionList>
        <OptionRow
          title="Encrypt with this server's backup key"
          hint="Restores and downloads here decrypt as they read. Export the key from Backups to open a copy anywhere else."
          checked={encrypt}
          onCheckedChange={(on) => onChange({ encrypt: on })}
        />
      </OptionList>

      <TestDestination draft={draft} onChange={onChange} opened={opened} />
    </div>
  )
}

function BucketFields({
  draft,
  onChange,
  kept,
}: {
  draft: JobDraft
  onChange: (patch: Partial<JobDraft>) => void
  kept: boolean
}) {
  const b2 = draft.targetKind === "b2"
  return (
    <>
      <FieldRow>
        <Field label="Bucket" htmlFor="job-bucket">
          <Input
            id="job-bucket"
            value={draft.bucket}
            onChange={(event) => onChange({ bucket: event.target.value })}
            spellCheck={false}
          />
        </Field>
        <Field label="Folder in the bucket" htmlFor="job-prefix" hint="Optional.">
          <Input
            id="job-prefix"
            value={draft.prefix}
            onChange={(event) => onChange({ prefix: event.target.value })}
            spellCheck={false}
          />
        </Field>
      </FieldRow>
      <FieldRow>
        <Field
          label="Endpoint"
          htmlFor="job-endpoint"
          hint={b2 ? "From the bucket's details page." : "Blank for Amazon S3."}
        >
          <Input
            id="job-endpoint"
            value={draft.endpoint}
            onChange={(event) => onChange({ endpoint: event.target.value })}
            placeholder={b2 ? "s3.us-west-004.backblazeb2.com" : ""}
            spellCheck={false}
          />
        </Field>
        <Field label="Region" htmlFor="job-region">
          <Input
            id="job-region"
            value={draft.region}
            onChange={(event) => onChange({ region: event.target.value })}
            placeholder="us-east-1"
            spellCheck={false}
          />
        </Field>
      </FieldRow>
      <FieldRow>
        <Field label="Access key ID" htmlFor="job-access">
          <Input
            id="job-access"
            value={draft.accessKey}
            onChange={(event) => onChange({ accessKey: event.target.value })}
            placeholder={kept ? "unchanged" : ""}
            autoComplete="off"
            spellCheck={false}
          />
        </Field>
        <Field
          label="Secret access key"
          htmlFor="job-secret"
          hint="Sealed on this server and never shown again."
        >
          <Input
            id="job-secret"
            type="password"
            value={draft.secretKey}
            onChange={(event) => onChange({ secretKey: event.target.value })}
            placeholder={kept ? "unchanged" : ""}
            autoComplete="off"
          />
        </Field>
      </FieldRow>
    </>
  )
}

function RcloneFields({
  draft,
  onChange,
  opened,
  kept,
}: {
  draft: JobDraft
  onChange: (patch: Partial<JobDraft>) => void
  opened?: BackupJob
  kept: boolean
}) {
  return (
    <>
      <Field
        label="Remote configuration"
        htmlFor="job-rclone-config"
        hint={
          kept
            ? `Saved for ${rcloneService(opened?.target.remoteType)}. Paste a new configuration to replace it.`
            : "Set the remote up with rclone config on any computer, then paste what rclone config show <name> prints, token included. Sealed on this server and never shown again."
        }
      >
        <Textarea
          id="job-rclone-config"
          value={draft.rcloneConfig}
          onChange={(event) => onChange({ rcloneConfig: event.target.value })}
          rows={5}
          spellCheck={false}
          className="font-mono text-xs"
          placeholder={
            kept
              ? "unchanged"
              : '[gdrive]\ntype = drive\nscope = drive\ntoken = {"access_token":"…"}'
          }
        />
      </Field>
      <Field
        label="Folder"
        htmlFor="job-rclone-path"
        hint="Inside the remote. For object storage, the bucket comes first."
      >
        <Input
          id="job-rclone-path"
          value={draft.rclonePath}
          onChange={(event) => onChange({ rclonePath: event.target.value })}
          placeholder="backups/this-server"
          spellCheck={false}
          className="font-mono"
        />
      </Field>
    </>
  )
}

/**
 * An SFTP server: where it is, who signs in, and the host key the dashboard
 * pinned the first time it reached it. A password, a key, or both; a key may
 * carry its passphrase.
 */
function SftpFields({
  draft,
  onChange,
  opened,
  kept,
}: {
  draft: JobDraft
  onChange: (patch: Partial<JobDraft>) => void
  opened?: BackupJob
  kept: boolean
}) {
  const unchanged = kept ? "unchanged" : ""
  const saved = opened?.targetKind === "sftp" ? opened.target : undefined
  // The pin belongs to the server it was taken from; another address is
  // pinned afresh, so its fingerprint stops applying the moment it is typed.
  const samePlace =
    saved &&
    saved.host?.toLowerCase() === draft.sftpHost.trim().toLowerCase() &&
    (saved.port ?? 22) === (Number(draft.sftpPort) || 22)
  const fingerprint = samePlace ? saved?.hostKeyFingerprint : undefined
  // A key shown by a test belongs to the address it was shown for.
  const place = (patch: Partial<JobDraft>) => onChange({ ...patch, hostKey: "" })
  return (
    <>
      <FieldRow>
        <Field label="Server" htmlFor="job-sftp-host">
          <Input
            id="job-sftp-host"
            value={draft.sftpHost}
            onChange={(event) => place({ sftpHost: event.target.value })}
            placeholder="backup.example.com"
            spellCheck={false}
          />
        </Field>
        <Field label="Port" htmlFor="job-sftp-port">
          <Input
            id="job-sftp-port"
            value={draft.sftpPort}
            onChange={(event) => place({ sftpPort: event.target.value.replace(/[^0-9]/g, "") })}
            inputMode="numeric"
            placeholder="22"
          />
        </Field>
      </FieldRow>
      <FieldRow>
        <Field label="Account" htmlFor="job-sftp-user">
          <Input
            id="job-sftp-user"
            value={draft.sftpUser}
            onChange={(event) => onChange({ sftpUser: event.target.value })}
            spellCheck={false}
            autoComplete="off"
          />
        </Field>
        <Field
          label="Folder"
          htmlFor="job-sftp-path"
          hint="Under the account's home unless it starts with /."
        >
          <Input
            id="job-sftp-path"
            value={draft.sftpPath}
            onChange={(event) => onChange({ sftpPath: event.target.value })}
            spellCheck={false}
            className="font-mono"
          />
        </Field>
      </FieldRow>
      <FieldRow>
        <Field label="Password" htmlFor="job-sftp-password" hint="A password, a key, or both.">
          <Input
            id="job-sftp-password"
            type="password"
            value={draft.sftpPassword}
            onChange={(event) => onChange({ sftpPassword: event.target.value })}
            placeholder={unchanged}
            autoComplete="off"
          />
        </Field>
        <Field
          label="Key passphrase"
          htmlFor="job-sftp-passphrase"
          hint="Only for a protected key."
        >
          <Input
            id="job-sftp-passphrase"
            type="password"
            value={draft.sftpPassphrase}
            onChange={(event) => onChange({ sftpPassphrase: event.target.value })}
            placeholder={unchanged}
            autoComplete="off"
          />
        </Field>
      </FieldRow>
      <Field
        label="Private key"
        htmlFor="job-sftp-key"
        hint="OpenSSH or PEM. Sealed on this server and never shown again."
      >
        <Textarea
          id="job-sftp-key"
          value={draft.sftpKey}
          onChange={(event) => onChange({ sftpKey: event.target.value })}
          rows={3}
          spellCheck={false}
          className="font-mono text-xs"
          placeholder={unchanged || "-----BEGIN OPENSSH PRIVATE KEY-----"}
        />
      </Field>
      {fingerprint ? (
        <OptionList>
          <OptionRow
            title="Pin the server again"
            hint={
              <>
                Pinned to <span className="font-mono">{fingerprint}</span>; a server presenting
                another key is refused. Turn this on after reinstalling the server, and its new key
                is pinned the next time it is reached.
              </>
            }
            checked={draft.forgetHostKey}
            onCheckedChange={(on) => onChange({ forgetHostKey: on })}
          />
        </OptionList>
      ) : (
        <FormNote>
          The server&apos;s host key is pinned the first time it is reached. Test shows its
          fingerprint: compare it with the server&apos;s own.
        </FormNote>
      )}
    </>
  )
}

type TestResult = {
  ok: boolean
  error?: string
  hostKey?: string
  hostKeyFingerprint?: string
}

/**
 * Tries the destination as it stands in the form, before anything is saved:
 * the server signs in, makes the folder and writes a file there. An SFTP
 * server answers with its host key, which the form then carries, so the job
 * is pinned to the key that was looked at rather than to whichever one
 * answers its first run.
 */
function TestDestination({
  draft,
  onChange,
  opened,
}: {
  draft: JobDraft
  onChange: (patch: Partial<JobDraft>) => void
  opened?: BackupJob
}) {
  const [busy, setBusy] = useState(false)
  // The answer belongs to the destination it was asked of: another place, or
  // another key, and it is no longer an answer.
  const [answer, setAnswer] = useState<{ of: string; result: TestResult } | null>(null)
  const asked = JSON.stringify([
    draft.destinationFrom,
    draft.targetKind,
    draftTarget({ ...draft, hostKey: "" }),
    draftSecrets(draft),
  ])
  const result = answer?.of === asked ? answer.result : null
  const problem = whereProblem(draft, opened)

  const test = async () => {
    setBusy(true)
    try {
      const res = draft.destinationFrom
        ? await post<TestResult>(`/backups/${draft.destinationFrom}/test`)
        : await post<TestResult>("/backups/test", {
            jobId: opened?.id,
            targetKind: draft.targetKind,
            target: draftTarget({ ...draft, hostKey: "" }),
            secrets: draftSecrets(draft),
            forgetHostKey: draft.forgetHostKey || undefined,
          })
      setAnswer({ of: asked, result: res })
      if (res.ok && res.hostKey && !draft.destinationFrom) onChange({ hostKey: res.hostKey })
    } catch (err) {
      setAnswer({
        of: asked,
        result: { ok: false, error: err instanceof Error ? err.message : "The test did not run." },
      })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2">
      <Button
        type="button"
        size="sm"
        variant="outline"
        pending={busy}
        disabled={Boolean(problem)}
        onClick={() => void test()}
      >
        Test
      </Button>
      <span aria-live="polite" className="min-w-0 flex-1 basis-56 text-hint">
        {busy ? (
          <span className="text-muted-foreground">Signing in and writing a file…</span>
        ) : result?.ok ? (
          <Status
            state="success"
            label={
              result.hostKeyFingerprint ? (
                <>
                  Reachable and writable · host key{" "}
                  <span className="font-mono break-all">{result.hostKeyFingerprint}</span>
                </>
              ) : (
                "Reachable and writable"
              )
            }
          />
        ) : result ? (
          <Status tone="danger" label={result.error ?? "Could not be reached"} />
        ) : (
          // What the destination still needs is the page's to say, once, where
          // its command is held; here only what the button does.
          !problem && (
            <span className="text-muted-foreground">
              Signs in and writes a file, before anything is saved.
            </span>
          )
        )}
      </span>
    </div>
  )
}
