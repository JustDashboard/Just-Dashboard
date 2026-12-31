"use client"

import { useState } from "react"
import { Download, Warning } from "@/components/icons"
import { downloadUrl, errorMessage, get, post, postFile } from "@/lib/api"
import { calendarDate, timestamp } from "@/lib/format"
import { notify } from "@/lib/toast"
import type {
  Certificate,
  CertificateChain,
  CertificateDetail,
  CertificateFacts,
  CertificateHistory,
  CertificateKey,
  ChainVerdict,
  DecodedPEM,
} from "@/lib/types"
import { usePoll } from "@/hooks/use-poll"
import { Field, OptionList, OptionRow } from "@/components/form"
import { CopyValue } from "@/components/copy"
import { Modal } from "@/components/modal"
import { Detail, DetailList } from "@/components/detail-list"
import { Panel } from "@/components/panel"
import { Section } from "@/components/section"
import { EmptyNote, ErrorState, Notice } from "@/components/state"
import { LoadingRows } from "@/components/loading"
import { Status, type Verdict } from "@/components/status-dot"
import { Tag } from "@/components/tag"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { Segments } from "@/components/segments"

const CHAIN_VERDICT: Record<ChainVerdict, { label: string; verdict: Verdict }> = {
  complete: { label: "Complete", verdict: "ok" },
  "wrong-order": { label: "Wrong order", verdict: "critical" },
  "missing-intermediate": { label: "Missing intermediate", verdict: "critical" },
  "private-ca": { label: "Private CA", verdict: "warning" },
  "self-signed": { label: "Self-signed", verdict: "warning" },
  invalid: { label: "Invalid", verdict: "critical" },
}

/** A name or an address, so in the interface's face and size where a hash is in the code one. */
const NAME = "[&_code]:font-id [&_code]:text-body"

function CopyValues({ values, label }: { values: string[]; label: string }) {
  if (values.length === 0) return <>—</>
  return (
    <div className="flex flex-col gap-1">
      {values.map((value) => (
        <CopyValue
          key={value}
          value={value}
          label={`Copy ${label}`}
          wrap="anywhere"
          className={NAME}
        />
      ))}
    </div>
  )
}

/**
 * A certificate's facts, one group of ruled rows. A value with a copy button
 * sits on the line height of one without, so the rows keep one step. Under a
 * finger the button is 44px tall, so every row is, with both on its centre.
 */
export function CertificateDetails({ children }: { children: React.ReactNode }) {
  return (
    <Panel framed>
      <DetailList
        ruled
        stackOnNarrow
        size="body"
        labelWidth="fixed"
        className="px-5 py-2 pointer-coarse:*:min-h-11 pointer-coarse:*:content-center pointer-coarse:*:py-0 [&_[data-slot=status]]:whitespace-normal [&_code]:leading-5 @max-3xs/details:[&>dt]:min-h-0"
      >
        {children}
      </DetailList>
    </Panel>
  )
}

export function IdentityFacts({ facts }: { facts: CertificateFacts }) {
  const names = [...facts.dnsNames, ...facts.ipAddresses, ...facts.emails, ...facts.uris]
  return (
    <CertificateDetails>
      <Detail label="Subject">
        <CopyValue
          value={facts.subject || "—"}
          label="Copy subject"
          wrap="anywhere"
          className={NAME}
        />
      </Detail>
      <Detail label="Issuer">
        <CopyValue value={facts.issuer} label="Copy issuer" wrap="anywhere" className={NAME} />
      </Detail>
      <Detail label="Alternative names">
        <CopyValues values={names} label="name" />
      </Detail>
      <Detail label="Serial">
        <CopyValue value={facts.serial} label="Copy serial" />
      </Detail>
      <Detail label="SHA-256">
        <CopyValue value={facts.sha256} label="Copy SHA-256 fingerprint" />
      </Detail>
      <Detail label="SHA-1">
        <CopyValue value={facts.sha1} label="Copy SHA-1 fingerprint" />
      </Detail>
      <Detail label="Valid">
        {calendarDate(facts.notBefore)} to {calendarDate(facts.notAfter)}
      </Detail>
      <Detail label="Public key">
        {facts.keyType}
        {facts.keyBits > 0 && ` ${facts.keyBits}-bit`}
      </Detail>
      <Detail label="Signature">{facts.signature}</Detail>
      <Detail label="OCSP">
        <CopyValues values={facts.ocsp} label="OCSP address" />
      </Detail>
      <Detail label="Issuer certificate">
        <CopyValues values={facts.issuerUrls} label="issuer address" />
      </Detail>
      <Detail label="CRL">
        <CopyValues values={facts.crl} label="CRL address" />
      </Detail>
      <Detail label="SCTs">
        <span className="numeric">{facts.scts}</span>
        {facts.scts === 0 && !facts.ca && (
          <span className="block text-hint text-muted-foreground">
            None embedded. Browsers that require Certificate Transparency refuse a public
            certificate without them unless the server staples them.
          </span>
        )}
      </Detail>
    </CertificateDetails>
  )
}

export function KeyFacts({ keyInfo }: { keyInfo: CertificateKey }) {
  return (
    <div className="space-y-3">
      {keyInfo.worldReadable ? (
        <Notice tone="danger" icon={Warning} title="Every account on this host can read the key">
          Mode {keyInfo.mode}. Anyone who reads it can impersonate these sites: chmod 600 it.
        </Notice>
      ) : keyInfo.groupReadable ? (
        <Notice tone="warning" icon={Warning} title="The key's group can read it">
          Mode {keyInfo.mode}, group {keyInfo.group}. Every member of that group can impersonate
          these sites; chmod 600 it unless something in the group needs it.
        </Notice>
      ) : null}
      <CertificateDetails>
        <Detail label="Key file">
          <CopyValue value={keyInfo.path} label="Copy key path" wrap="anywhere" className={NAME} />
        </Detail>
        <Detail label="Found from">{keyInfo.from}</Detail>
        {keyInfo.mode && (
          <Detail label="Permissions">
            <span className="font-id">
              {keyInfo.mode} {keyInfo.owner}:{keyInfo.group}
            </span>
          </Detail>
        )}
        <Detail label="Matches">
          {keyInfo.matches === null ? (
            <span className="text-muted-foreground">{keyInfo.error ?? "Could not tell"}</span>
          ) : keyInfo.matches ? (
            <Status verdict="ok" label="The key belongs to this certificate" />
          ) : (
            <Status
              verdict="critical"
              label="Another certificate's key: nginx refuses to load it"
            />
          )}
        </Detail>
      </CertificateDetails>
    </div>
  )
}

/** The chain in file order, with what a client that fetches nothing makes of it. */
export function ChainView({ chain }: { chain: CertificateChain }) {
  const verdict = CHAIN_VERDICT[chain.verdict]
  return (
    <div className="space-y-3">
      <div className="space-y-1">
        <Status verdict={verdict.verdict} label={verdict.label} />
        <p className="text-xs text-muted-foreground">{chain.note}</p>
      </div>
      <Panel framed>
        <ol className="divide-y divide-hairline px-5 py-2">
          {chain.certificates.map((facts, index) => (
            <li key={facts.sha256} className="min-w-0 space-y-1 py-3">
              <div className="flex flex-wrap items-baseline gap-x-2">
                <span className="text-body font-medium wrap-anywhere">
                  {facts.subject || facts.dnsNames[0] || "—"}
                </span>
                <Tag>{index === 0 ? "leaf" : facts.selfSigned ? "root" : "intermediate"}</Tag>
                {index > 0 && !facts.signsPrevious && (
                  <Tag tone="danger">does not sign the one above</Tag>
                )}
              </div>
              <p className="text-hint wrap-anywhere text-muted-foreground">
                Issued by {facts.issuer} ·{" "}
                <span className="whitespace-nowrap">until {calendarDate(facts.notAfter)}</span>
              </p>
              <CopyValue value={facts.sha256} label="Copy SHA-256 fingerprint" />
            </li>
          ))}
        </ol>
      </Panel>
    </div>
  )
}

export function CertificateTimeline({ name }: { name: string }) {
  const history = usePoll<CertificateHistory>(
    (signal) => get("/certificates/history", { name }, signal),
    0,
    [name],
  )
  if (history.loading && !history.data) return <LoadingRows rows={2} />
  if (history.error) return <ErrorState error={history.error} />
  const events = history.data?.events ?? []
  return (
    <div className="space-y-3">
      {history.data?.note && <p className="text-hint text-muted-foreground">{history.data.note}</p>}
      {events.length === 0 ? (
        <EmptyNote>Nothing recorded for this certificate yet.</EmptyNote>
      ) : (
        <ol className="divide-y divide-hairline">
          {events.map((event, index) => (
            <li
              key={`${event.time}-${event.kind}-${index}`}
              className="min-w-0 space-y-0.5 py-3 first:pt-0 last:pb-0"
            >
              <div className="flex flex-wrap items-baseline gap-x-2">
                <span className="text-body font-medium">{event.title}</span>
                <span className="text-hint text-muted-foreground">{timestamp(event.time)}</span>
              </div>
              {event.detail && (
                <p
                  className={
                    event.kind === "failure"
                      ? "text-hint break-words text-destructive"
                      : "text-hint break-words text-muted-foreground"
                  }
                >
                  {event.detail}
                </p>
              )}
              {event.sha256 && <CopyValue value={event.sha256} label="Copy SHA-256 fingerprint" />}
            </li>
          ))}
        </ol>
      )}
    </div>
  )
}

type CertPart = "fullchain" | "cert" | "chain"

const CERT_PARTS: { part: CertPart; label: string }[] = [
  { part: "fullchain", label: "Full chain" },
  { part: "cert", label: "Certificate" },
  { part: "chain", label: "Chain" },
]

/** The server refuses a shorter one: the file is the key, and it travels by mail and chat. */
const MIN_PFX_PASSWORD = 8

/** Saves a file fetched in memory: the export is a POST, which a link cannot make. */
function saveFile(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement("a")
  anchor.href = url
  anchor.download = filename
  anchor.click()
  URL.revokeObjectURL(url)
}

/**
 * The public parts as downloads anyone signed in may take, and for an administrator the
 * key, which is behind an explicit export dialog.
 */
export function CertificateFiles({ cert, hasChain }: { cert: Certificate; hasChain: boolean }) {
  return (
    <div className="space-y-3">
      <div role="group" aria-label="Public certificate downloads" className="flex flex-wrap gap-2">
        {CERT_PARTS.filter(({ part }) => part !== "chain" || hasChain).map(({ part, label }) => (
          <Button key={part} asChild variant="outline" size="xs">
            <a href={downloadUrl("/certificates/download", { path: cert.path, part })} download>
              <Download />
              {label}
            </a>
          </Button>
        ))}
      </div>
      <p className="text-hint text-muted-foreground">
        PEM files: the full chain is what nginx&apos;s ssl_certificate names. None of them holds the
        key.
      </p>
    </div>
  )
}

/**
 * The private key, bare or sealed in a PFX. Mounted only while open, so the password is
 * gone with the dialog.
 */
export function ExportDialog({ cert, onClose }: { cert: Certificate; onClose: () => void }) {
  const [format, setFormat] = useState<"pfx" | "key">("pfx")
  const [password, setPassword] = useState("")
  const [legacy, setLegacy] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const passwordShort = format === "pfx" && password.length < MIN_PFX_PASSWORD
  const run = async () => {
    if (passwordShort || busy) return
    setBusy(true)
    setError("")
    try {
      const file = await postFile("/certificates/export", {
        path: cert.path,
        format,
        password: format === "pfx" ? password : "",
        legacy,
      })
      saveFile(file.blob, file.filename)
      notify.success(`Exported ${file.filename}`)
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
      onOpenChange={(open) => !open && !busy && onClose()}
      title={<span className="min-w-0 wrap-anywhere">Export the key of {cert.name}</span>}
      description="Downloads the private key, as a PEM file or sealed with a password in a PFX."
      footer={
        <>
          <Button variant="outline" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button onClick={run} disabled={passwordShort || busy} pending={busy}>
            Export
          </Button>
        </>
      }
    >
      <div className="space-y-6">
        <Notice tone="warning" icon={Warning} title="Whoever holds the key can pose as these sites">
          Until the certificate expires, and nothing here can take a copy back: revoke the
          certificate if one leaks. The export is recorded in the audit log.
        </Notice>
        <p className="font-id text-hint wrap-anywhere">{cert.path}</p>
        <Field label="Format">
          <Segments
            label="Format"
            value={format}
            options={[
              { value: "pfx", label: "PFX (PKCS#12)" },
              { value: "key", label: "Private key (PEM)" },
            ]}
            onChange={setFormat}
          />
        </Field>
        {format === "pfx" ? (
          <>
            <Field
              label="Password"
              htmlFor="export-password"
              hint={`At least ${MIN_PFX_PASSWORD} characters. The file holds the key, the certificate and its chain.`}
            >
              <Input
                id="export-password"
                type="password"
                autoComplete="new-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </Field>
            <OptionList>
              <OptionRow
                title="Legacy encryption"
                hint="3DES with a SHA-1 MAC, for Windows before Server 2019, older macOS keychains and Java 8, which refuse the AES-256 default. Weaker: only where the default is refused."
                checked={legacy}
                onCheckedChange={setLegacy}
              />
            </OptionList>
          </>
        ) : (
          <p className="text-hint text-muted-foreground">
            The key alone, unencrypted, exactly as nginx reads it.
          </p>
        )}
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
      </div>
    </Modal>
  )
}

/**
 * What a certificate's file says beyond the inventory's line — its identity,
 * its key, its chain — read on the server when its page opens, not with the
 * list. Caddy's certificates live inside its container, where this host
 * cannot read them, and an unreadable file has nothing more to say.
 */
export function useCertificateDetail(cert: Certificate | undefined) {
  const readable = Boolean(cert) && cert?.source !== "caddy" && !cert?.error
  const detail = usePoll<CertificateDetail>(
    (signal) => get("/certificates/detail", { path: cert?.path ?? "" }, signal),
    0,
    [cert?.path],
    { enabled: readable },
  )
  return { ...detail, readable, leaf: detail.data?.chain.certificates[0] }
}

/** Decodes a pasted certificate, chain or signing request on the server, fetching nothing. */
export function PemDecoder({
  open,
  onOpenChange,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const [text, setText] = useState("")
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<DecodedPEM | null>(null)
  const [error, setError] = useState("")
  const decode = async () => {
    setBusy(true)
    setError("")
    try {
      setResult(await post<DecodedPEM>("/certificates/decode", { pem: text }))
    } catch (err) {
      setResult(null)
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      size="lg"
      title="Paste a certificate"
      description="Decodes a PEM certificate, chain or signing request. Nothing is fetched or kept."
      footer={
        <>
          {!result && (
            <Button variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
              Cancel
            </Button>
          )}
          <Button onClick={decode} disabled={busy || !text.trim()} pending={busy}>
            Decode
          </Button>
        </>
      }
    >
      <div className="space-y-6">
        <Field
          label="PEM"
          htmlFor="decode-pem"
          hint="A private key is never read: paste only the certificate or the request."
          error={error || undefined}
        >
          <Textarea
            id="decode-pem"
            value={text}
            onChange={(e) => {
              setText(e.target.value)
              setResult(null)
            }}
            rows={8}
            className="font-mono text-micro"
            placeholder={"-----BEGIN CERTIFICATE-----\n…"}
          />
        </Field>
        {result && result.refused.length > 0 && (
          <Notice tone="warning" icon={Warning} title="Left unread">
            {result.refused.join("; ")}
          </Notice>
        )}
        {result?.chain && (
          <>
            <Section title="Certificate">
              <IdentityFacts facts={result.chain.certificates[0]} />
            </Section>
            <Section title="Chain">
              <ChainView chain={result.chain} />
            </Section>
          </>
        )}
        {result?.requests.map((csr, index) => (
          <Section key={index} title="Signing request">
            <CertificateDetails>
              <Detail label="Subject">
                <CopyValue
                  value={csr.subject || "—"}
                  label="Copy subject"
                  wrap="anywhere"
                  className={NAME}
                />
              </Detail>
              <Detail label="Alternative names">
                <CopyValues
                  values={[...csr.dnsNames, ...csr.ipAddresses, ...csr.emails]}
                  label="name"
                />
              </Detail>
              <Detail label="Public key">
                {csr.keyType}
                {csr.keyBits > 0 && ` ${csr.keyBits}-bit`}
              </Detail>
              <Detail label="Signature">
                {csr.signature}{" "}
                {csr.signatureValid ? (
                  <Status verdict="ok" label="valid" />
                ) : (
                  <Status verdict="critical" label="does not verify" />
                )}
              </Detail>
            </CertificateDetails>
          </Section>
        ))}
      </div>
    </Modal>
  )
}
