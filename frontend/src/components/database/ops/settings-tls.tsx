"use client"

import { Explain } from "@/components/explain"
import { useState } from "react"
import { Download, RefreshClockwise, ShieldCheck, Trash } from "@/components/icons"
import { downloadUrl, errorMessage, get, post, put } from "@/lib/api"
import { calendarDate } from "@/lib/format"
import { notify } from "@/lib/toast"
import type { DbPooler, DbTLS } from "@/lib/types"
import { useAuth } from "@/hooks/use-auth"
import { CopyValue } from "@/components/copy"
import { usePoll } from "@/hooks/use-poll"
import { Segments } from "@/components/segments"
import { SettingForm, SettingSection, settingStatus } from "@/components/settings/setting-card"
import { Field, FormFact, FormNote } from "@/components/form"
import { Detail, DetailList } from "@/components/detail-list"
import { SETTING_FACTS } from "@/components/database/ops/fact-columns"
import { Status } from "@/components/status-dot"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { TextShimmer } from "@/components/ui/text-shimmer"
import { VerbMenu, type Verb } from "@/components/verbs"
import { read } from "@/components/database/home/read"
import { EngineMark } from "@/components/database/kit"
import { useAsk } from "@/components/database/ops/settings-ask"
import { usePendingReport } from "@/components/database/ops/settings-pending"
import {
  applicationsWords,
  certificateLife,
  changeEffects,
  changedWords,
  namesLine,
  portWords,
  shortFingerprint,
  tlsClientTitle,
  tlsState,
  type TLSChange,
} from "@/components/database/ops/settings-tls-model"
import { useDatabase } from "@/components/database/shell/database-context"

/**
 * Whether the server speaks TLS, with a certificate from this dashboard's own
 * authority, and the few things that change it: turning it on or off, refusing
 * plain text, and replacing the certificate before it ends.
 *
 * It opens on the connection's facts: whether this dashboard checks the
 * certificate, how long the certificate has left, and what the port accepts.
 * A state that could not be read is the same rows with the certificate
 * unknown and Try again at the head, not a notice where the section should be.
 *
 * Whether plain text is still accepted is a field: two segments, held as a
 * draft and saved by the page's bar. Turning TLS on or off and renewing the
 * certificate are acts, at the section's head. Every one of them recreates
 * the container (the same act as changing where it can be reached from, with
 * the same dropped sessions) so each says what it does before it is taken,
 * and a renewal is asked for the same way, because the engine that cannot
 * read the new certificate while running is restarted.
 *
 * Any role reads the word the summary has. The certificate, the connection
 * string and the changes are an administrator's.
 */
export function TransportSecuritySection() {
  const { id, conn, engine, status } = useDatabase()
  const { can } = useAuth()
  const admin = can("system.admin")
  const [working, setWorking] = useState<TLSChange>()
  const [edit, setEdit] = useState<boolean>()
  const [refusal, setRefusal] = useState<string>()
  const [now] = useState(() => Date.now())
  const { ask, dialog, asking } = useAsk()
  const tlsRead = usePoll(
    (signal) =>
      read<DbTLS>(
        `/databases/${id}/tls`,
        (answer) => typeof answer.supported === "boolean" && Array.isArray(answer.names),
        undefined,
        signal,
      ),
    0,
    [id],
    { enabled: admin },
  )
  // A published pooler does not encrypt, so requiring TLS brings it back here.
  const pooler = usePoll(
    (signal) => get<DbPooler>(`/databases/${id}/pooler`, undefined, signal),
    0,
    [id],
    { enabled: admin && engine.can("pooler") },
  )
  const publishedPooler =
    pooler.data?.enabled && pooler.data.exposure === "public" ? pooler.data.container : undefined
  const data = tlsRead.data
  const words = data ? tlsState(data) : undefined
  const mayChange =
    admin && can("destructive") && data?.supported === true && !working && !tlsRead.loading
  const chooses = Boolean(data?.enabled && data.canOptional)
  const require = edit ?? Boolean(data?.require)
  const dirty = chooses && mayChange && require !== Boolean(data?.require)

  /** Asks for a change with what it does, sends it once confirmed, and says how it ended. */
  const change = (to: TLSChange) => {
    if (!data) return Promise.resolve(false)
    setRefusal(undefined)
    const effects = changeEffects(to, data, engine.label, publishedPooler)
    const body =
      to === "off"
        ? { enabled: false }
        : { enabled: true, require: to === "require" || (to === "on" && !data.canOptional) }
    return ask(
      {
        title: effects.title,
        confirmLabel: effects.confirm,
        subject: {
          mark: <EngineMark engine={engine} size="sm" />,
          name: conn.name,
          facts: (
            <>
              <FormFact label="Container" mono>
                {data.container ?? "—"}
              </FormFact>
              <FormFact label="Port" mono>
                {data.port ?? "—"}
              </FormFact>
            </>
          ),
        },
        description: (
          <>
            <p>{effects.lead}</p>
            {effects.cautions.map((caution) => (
              <p key={caution}>{caution}</p>
            ))}
          </>
        ),
      },
      async () => {
        // The recreate can take a minute: the section says it is happening.
        setWorking(to)
        try {
          if (to === "renew") await post<DbTLS>(`/databases/${id}/tls/renew`)
          else {
            const answer = await put<DbTLS>(`/databases/${id}/tls`, body)
            if (answer.pooler?.error) {
              notify.warning(
                answer.pooler.removed
                  ? "The connection pooler could not be brought back and was removed"
                  : "The connection pooler is still published without encryption",
                { description: answer.pooler.error },
              )
            }
          }
          notify.success(changedWords(to, conn.name))
          setEdit(undefined)
          return true
        } catch (err) {
          // In the section, where the bar still holds the choice: a toast would lie over its Save.
          setRefusal(errorMessage(err))
          return false
        } finally {
          setWorking(undefined)
          tlsRead.refresh()
          status.refresh()
        }
      },
    )
  }

  const download = () => {
    const link = document.createElement("a")
    link.href = downloadUrl("/databases/tls/authority")
    link.download = "just-dashboard-database-ca.pem"
    link.click()
  }

  usePendingReport("tls", {
    edits: dirty ? [{ name: "Plain text", state: "changed" }] : [],
  })

  const verbs: Verb[] = [
    {
      key: "renew",
      label: "Renew certificate",
      icon: RefreshClockwise,
      disabled: !mayChange,
      run: () => void change("renew"),
    },
    {
      key: "off",
      label: "Turn off TLS",
      icon: Trash,
      danger: true,
      disabled: !mayChange,
      run: () => void change("off"),
    },
  ]

  const section = (
    <SettingSection
      id="tls"
      title="Encryption in transit"
      state={
        words ? (
          words.on ? (
            <Status verdict="ok" label={words.word} />
          ) : (
            <Status tone="unknown" label={words.word} />
          )
        ) : admin ? (
          // The line the state takes, kept while it is read and when it could not be.
          <Status tone="unknown" label={tlsRead.error ? "Not known" : "Reading…"} />
        ) : undefined
      }
      status={
        working ? (
          <Status key="working" tone="running" label={<TextShimmer>Changing TLS…</TextShimmer>} />
        ) : (
          settingStatus({ dirty, refused: Boolean(refusal) })
        )
      }
      actions={
        admin && !data && tlsRead.error ? (
          <Button size="sm" variant="outline" onClick={tlsRead.refresh}>
            <RefreshClockwise />
            Try again
          </Button>
        ) : data?.supported && !data.enabled ? (
          <Button
            size="sm"
            variant="outline"
            disabled={!mayChange}
            onClick={() => void change("on")}
          >
            <ShieldCheck />
            Turn on TLS
          </Button>
        ) : data?.enabled ? (
          <>
            <Button size="sm" variant="outline" onClick={download}>
              <Download />
              CA certificate
            </Button>
            <VerbMenu verbs={verbs} label="More for the certificate" />
          </>
        ) : undefined
      }
    >
      {admin ? (
        <TlsFacts tls={data} error={data ? undefined : tlsRead.error} now={now} />
      ) : (
        <FormNote>
          The certificate and the connection string are an administrator&rsquo;s to read and to
          change.
        </FormNote>
      )}

      {data && !data.supported && data.reason && (
        <FormNote data-slot="tls-refusal">
          <span className="font-medium text-foreground">Not changed from here.</span> {data.reason}
        </FormNote>
      )}

      {data?.enabled && data.canOptional && (
        <Field
          label="Plain text"
          info="Allowed: a client may use TLS or plain text, and this dashboard always uses TLS. Refused: a client that does not use TLS cannot connect. Save asks first: either way the container is replaced and its sessions dropped."
        >
          <Segments
            scrollable
            label="Whether plain text is accepted"
            value={require ? "require" : "allow"}
            disabled={!mayChange || asking}
            onChange={(next) => {
              setEdit(next === "require")
              setRefusal(undefined)
            }}
            options={[
              { value: "allow", label: "Allowed" },
              { value: "require", label: "Refused" },
            ]}
          />
        </Field>
      )}

      {data?.enabled && (
        <>
          {applicationsWords(data.applications) && (
            <FormNote data-slot="tls-applications">
              {applicationsWords(data.applications)} Their traffic stays on this server&rsquo;s
              internal network.
            </FormNote>
          )}

          {data.client && (
            <div className="grid gap-2">
              <p className="flex items-center gap-1.5 text-body font-medium">
                {tlsClientTitle(data.client.host, data.exposure)}
                <Explain label="How to verify the server certificate">
                  Save the CA certificate as <span className="font-id">{data.client.caFile}</span>{" "}
                  to verify the server. Supply your own password.
                </Explain>
              </p>
              {data.client.url && <PasteLine label="Connection string" text={data.client.url} />}
              <PasteLine label="Command" text={data.client.command} />
            </div>
          )}
        </>
      )}

      {refusal && (
        <FormNote tone="danger" role="alert" className="animate-rise">
          It was not changed. {refusal}
        </FormNote>
      )}
      {admin && data?.supported && !can("destructive") && (
        <FormNote>Changing it recreates the container, which your role may not do.</FormNote>
      )}
    </SettingSection>
  )

  return (
    <>
      {/* One form in every state, so the section is not drawn again when the read lands. */}
      <SettingForm
        name="Encryption in transit"
        onSave={() => change(require ? "require" : "allow")}
        dirty={dirty}
        changes={dirty ? 1 : 0}
        saving={Boolean(working)}
        canEdit={chooses && admin && can("destructive")}
        applies="immediately"
        onDiscard={() => {
          setEdit(undefined)
          setRefusal(undefined)
        }}
      >
        {section}
      </SettingForm>
      {dialog}
    </>
  )
}

/**
 * The connection in three facts: whether this dashboard checks the
 * certificate, how long the certificate has left, and what the port accepts.
 * The three rows stand in every state (read, being read, unreadable, not held
 * here) so the section does not change height when the read lands.
 */
function TlsFacts({
  tls,
  error,
  now,
}: {
  tls: DbTLS | undefined
  error: Error | undefined
  now: number
}) {
  const { conn } = useDatabase()
  const on = Boolean(tls?.enabled)
  const port = tls?.port ?? conn.port
  const waiting = <Skeleton className="inline-block h-3 w-28 max-w-full align-middle" />
  return (
    <DetailList
      stackOnNarrow
      aria-label="How the connection is encrypted"
      data-slot="tls-facts"
      className={SETTING_FACTS}
    >
      <Detail label="This dashboard">
        {!tls
          ? error
            ? "Connects to it"
            : waiting
          : !on
            ? "Connects in plain text"
            : tls.verified
              ? "Checks the certificate, always uses TLS"
              : "Does not check the certificate, always uses TLS"}
      </Detail>
      <Detail label="Certificate" className="wrap-anywhere">
        {error ? (
          <>
            <span role="status">Could not be read</span>: {errorMessage(error)}
          </>
        ) : !tls ? (
          waiting
        ) : on ? (
          <>
            {certificateLife(tls, now)}
            {tls.notAfter && ` · ends ${calendarDate(tls.notAfter)}`}
            {tls.renewedAt && ` · renewed ${calendarDate(tls.renewedAt)}`}
          </>
        ) : tls.supported ? (
          "None"
        ) : (
          "Not held here: the dashboard does not hold it"
        )}
      </Detail>
      <Detail label="Port">
        <span className="font-id">:{port || "?"}</span>
        {tls && <span className="text-muted-foreground"> {portWords(tls)}</span>}
      </Detail>
      {tls?.enabled && (
        <>
          <Detail label="Names" mono className="wrap-anywhere">
            {namesLine(tls.names)}
          </Detail>
          {tls.authority && (
            <Detail label="Authority" className="wrap-anywhere">
              {tls.authority.subject}
              <span className="ml-2 font-mono text-muted-foreground">
                {shortFingerprint(tls.authority.fingerprint)}
              </span>
              <span className="ml-2 text-muted-foreground">
                ends {calendarDate(tls.authority.notAfter)}
              </span>
            </Detail>
          )}
        </>
      )}
    </DetailList>
  )
}

/** A string to paste, with the tick that says it was copied. */
function PasteLine({ label, text }: { label: string; text: string }) {
  return <CopyValue framed wrap="anywhere" value={text} label={`Copy ${label.toLowerCase()}`} />
}
