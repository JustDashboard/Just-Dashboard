"use client"

import { useEffect, useId, useLayoutEffect, useReducer, useRef, useState } from "react"
import { Router } from "@/components/icons"
import { errorMessage, get, post, put } from "@/lib/api"
import { afterSave } from "@/lib/edits"
import { notify } from "@/lib/toast"
import { cn } from "@/lib/utils"
import type { DbConnection } from "@/lib/types"
import { useAuth } from "@/hooks/use-auth"
import { CopyValue } from "@/components/copy"
import { Segments } from "@/components/segments"
import { SettingForm, SettingSection, settingStatus } from "@/components/settings/setting-card"
import { Detail, DetailList } from "@/components/detail-list"
import { SETTING_FACTS } from "@/components/database/ops/fact-columns"
import { Field, FieldRow, FormNote } from "@/components/form"
import { Well } from "@/components/panel"
import { Notice } from "@/components/state"
import { Status } from "@/components/status-dot"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import type { DbTestResponse } from "@/components/database/fleet/types"
import { EnvironmentTag, ProtectedTag } from "@/components/database/kit"
import {
  addressDraft,
  type AddressEdits,
  type AddressShape,
} from "@/components/database/ops/settings-address-model"
import { maskedDsn, readDsn } from "@/components/database/ops/settings-dsn"
import { usePendingReport } from "@/components/database/ops/settings-pending"
import { settingsAddress } from "@/components/database/ops/settings-pending-model"
import { useDatabase } from "@/components/database/shell/database-context"
import { useDatabases } from "@/components/database/shell/databases-context"
import type { DbConnectionSummary } from "@/components/database/shell/types"
import { MonoValue } from "@/components/wire/mono-value"

type Answer = { ok: boolean; words: string }

/**
 * The address the dashboard dials, said as facts (the account it signs in
 * as, the server that answers, the database it opens) with its fields under
 * them and Test at the head's end.
 *
 * Any role tests the connection as it is saved. An administrator changes it,
 * in place, and the page's one Save writes it.
 */
export function AddressSection() {
  const { id } = useDatabase()
  const { can } = useAuth()
  // Only the address editor starts over. The labels beside it can have their own edits.
  const [revision, reset] = useReducer((n: number) => n + 1, 0)
  return can("system.admin") ? (
    <AddressForm key={`${id}:${revision}`} reset={reset} />
  ) : (
    <AddressReading />
  )
}

/** Dials the connection as it is saved, and says what answered. */
function useSavedTest() {
  const { id, status } = useDatabase()
  const [testing, setTesting] = useState(false)
  const [answer, setAnswer] = useState<Answer>()
  const test = async () => {
    setTesting(true)
    try {
      const said = await get<DbConnectionSummary>(`/databases/${id}`)
      setAnswer(
        said.ok
          ? {
              ok: true,
              words: `Answered${said.latencyMs ? ` in ${said.latencyMs} ms` : ""}${said.version ? `: ${said.version}` : ""}`,
            }
          : { ok: false, words: said.error ?? `The server is ${said.state}; it was not dialled.` },
      )
    } catch (err) {
      setAnswer({ ok: false, words: errorMessage(err) })
    } finally {
      setTesting(false)
      status.refresh()
    }
  }
  return { testing, answer, test, forget: () => setAnswer(undefined) }
}

/** What the saved connection answered, where the reader pressed Test. */
function SavedAnswer({ answer }: { answer: Answer | undefined }) {
  if (!answer) return null
  return answer.ok ? (
    <span className="flex animate-rise" data-slot="test-result">
      <Status tone="running" label={answer.words} />
    </span>
  ) : (
    <Notice tone="danger" title="It did not answer">
      <span className="break-words whitespace-pre-wrap">{answer.words}</span>
    </Notice>
  )
}

/** The address for a role that reads it: its facts, and Test. */
function AddressReading() {
  const { conn } = useDatabase()
  const saved = useSavedTest()
  return (
    <SettingSection
      id="address"
      title="Address"
      actions={
        <Button
          size="sm"
          variant="outline"
          pending={saved.testing}
          onClick={() => void saved.test()}
        >
          <Router />
          Test
        </Button>
      }
    >
      <AddressFacts />
      <div aria-live="polite" className="empty:hidden">
        <SavedAnswer answer={saved.answer} />
      </div>
      {conn.broken && (
        <Notice tone="danger" title="It cannot be opened">
          <span className="break-words">
            {conn.brokenReason ?? "The saved string cannot be read."}
          </span>
        </Notice>
      )}
    </SettingSection>
  )
}

type Tested = { dsn: string; answer: DbTestResponse }

/**
 * Change the address the dashboard dials, or the password it signs in with,
 * in the page's own column and under its one Save.
 *
 * It was a dialog with a Save of its own, opened from an Edit beside Test, on
 * a page whose other fields are saved by the bar. The fields are on the page
 * now, as a project's repository is, showing what the connection's row
 * already says: host, port, account and database.
 *
 * The string itself is sealed on the server and its read is recorded, so it
 * is not asked for to draw the page. It is asked for when the reader first
 * changes a field, and the change is then made in place: the fields are the
 * characters of the saved string that say them, and every option it carries
 * (an `sslmode`, a `replicaSet`, a timeout) stays exactly as saved and is
 * listed, so nothing is lost by changing a password. A string with something
 * the fields do not cover is edited whole, and the two editors are one string
 * (`settings-address-model.ts`).
 *
 * Save dials the new string before it writes it, unless Test already has: a
 * string that does not answer is not saved, and the refusal offers the one
 * way round it, for a server that is not answering now. A save that is
 * refused leaves the fields as they were typed.
 */
function AddressForm({ reset }: { reset: () => void }) {
  const { id, conn, engine, status, addressSaved, awaitingAddress } = useDatabase()
  const { refresh } = useDatabases()
  const field = useId()
  const file = engine.can("fileBased")
  const saved = useSavedTest()
  const [row, setRow] = useState(conn)
  const address = settingsAddress(conn)
  const changed = settingsAddress(row) !== address
  const [stored, setStored] = useState<string>()
  // The string the fields are laid over: the saved one, until the whole string is retyped.
  const [base, setBase] = useState<string>()
  const [unread, setUnread] = useState<string>()
  // A row that cannot be opened has no string to read: a new one is typed whole.
  const [shape, setShape] = useState<AddressShape>(conn.broken ? "whole" : "fields")
  const [edits, setEdits] = useState<AddressEdits>({})
  const [whole, setWhole] = useState("")
  const [unfielded, setUnfielded] = useState(false)
  const [tested, setTested] = useState<Tested>()
  const [testing, setTesting] = useState(false)
  const [switching, setSwitching] = useState(false)
  const [saving, setSaving] = useState(false)
  const locked = saving || changed
  const [refusal, setRefusal] = useState<string>()
  const reading = useRef<Promise<string | undefined>>(undefined)
  const wholeNow = useRef(whole)
  useEffect(() => {
    wholeNow.current = whole
  })
  const revision = useRef(0)
  useLayoutEffect(() => {
    // Neither a late string nor a successful dial may authorize a write to a new address.
    const next = revision.current + 1
    return () => {
      revision.current = next
      reading.current = undefined
    }
  }, [address])

  /** The saved string, read once and only when a change needs it. */
  const ask = () => {
    if (stored !== undefined) return Promise.resolve(stored)
    if (reading.current) return reading.current
    if (conn.broken || changed) return Promise.resolve(undefined)
    const started = revision.current
    reading.current = get<{ url: string }>(`/databases/${id}/url`, { target: "host" })
      .then((answer) => {
        if (started !== revision.current) return undefined
        setStored(answer.url)
        setBase(answer.url)
        return answer.url
      })
      .catch((err) => {
        if (started !== revision.current) return undefined
        // A string that cannot be read is replaced whole.
        setUnread(errorMessage(err))
        setShape("whole")
        return undefined
      })
    return reading.current
  }

  const draft = addressDraft({ stored, base, shape, edits, whole, row })
  const { parts, dsn, dirty, changes } = draft
  // The list can still show the previous row just after Save. Once the new
  // address is accepted, forget the entire clean editor, including its cached
  // string. A draft stays with its original address until it is discarded.
  useLayoutEffect(() => {
    if (changed && !awaitingAddress && !dirty && !saving) reset()
  }, [changed, awaitingAddress, dirty, saving, reset])
  const result = !changed && tested?.dsn === dsn ? tested.answer : undefined
  const passed = result?.ok ? result : undefined
  const failed = !result?.ok ? result?.error : undefined

  const set = (patch: AddressEdits) => {
    setEdits((held) => ({ ...held, ...patch }))
    setRefusal(undefined)
    void ask()
  }
  const value = (key: "host" | "port" | "user" | "database") =>
    edits[key] ?? (parts ? parts[key] : (row[key] ?? ""))

  /** The string a press acts on, read if it has not been: a press may come before the read lands. */
  const target = async () => {
    if (shape === "whole") return whole.trim()
    const from = base ?? (await ask())
    return from === undefined
      ? ""
      : addressDraft({ stored: from, base: from, shape, edits, whole, row }).dsn
  }

  const dial = async (string: string) => {
    try {
      return await post<DbTestResponse>("/databases/test", { driver: conn.driver, dsn: string })
    } catch (err) {
      return { ok: false, error: errorMessage(err) } as DbTestResponse
    }
  }

  const test = async () => {
    if (changed) return
    if (!dirty) return saved.test()
    const started = revision.current
    setTesting(true)
    setRefusal(undefined)
    try {
      const string = await target()
      if (!string || started !== revision.current) return
      const answer = await dial(string)
      if (started === revision.current) setTested({ dsn: string, answer })
    } finally {
      setTesting(false)
    }
  }

  const save = async (untested = false) => {
    if (!dirty) return true
    if (locked) return false
    const started = revision.current
    setSaving(true)
    setRefusal(undefined)
    try {
      const string = await target()
      if (!string || started !== revision.current) return false
      if (!untested && !(tested?.dsn === string && tested.answer.ok)) {
        const answer = await dial(string)
        if (started !== revision.current) return false
        setTested({ dsn: string, answer })
        if (!answer.ok) return false
      }
      const updated = await put<DbConnection>(`/databases/${id}`, { dsn: string })
      if (started !== revision.current) {
        refresh()
        status.refresh()
        return false
      }
      addressSaved(updated)
      reading.current = undefined
      setRow(updated)
      setStored(string)
      setBase(string)
      // What was typed while the string was dialled and written is not in it, and stays.
      setEdits((now) => afterSave(now, edits, {}))
      const rewritten = wholeNow.current !== whole
      if (!rewritten) setWhole("")
      setUnread(undefined)
      setUnfielded(false)
      setTested(undefined)
      saved.forget()
      setShape(rewritten || (!file && readDsn(string).shape === "path") ? "whole" : "fields")
      refresh()
      status.refresh()
      return true
    } catch (err) {
      if (started === revision.current) setRefusal(errorMessage(err))
      return false
    } finally {
      setSaving(false)
    }
  }

  const discard = () => {
    setEdits({})
    setWhole("")
    setBase(stored)
    setUnfielded(false)
    setTested(undefined)
    setRefusal(undefined)
    setShape(conn.broken || (unread && stored === undefined) ? "whole" : "fields")
  }

  const reshape = async (next: AddressShape) => {
    if (next === shape) return
    setRefusal(undefined)
    setUnfielded(false)
    if (next === "whole") {
      const started = revision.current
      setSwitching(true)
      // The whole string is what the fields have made of it, every time.
      const string = await target()
      setSwitching(false)
      if (started !== revision.current) return
      setWhole(string)
      setShape("whole")
      return
    }
    const typed = whole.trim()
    if (typed && typed !== draft.fromFields) {
      // A string the fields cannot take apart stays where it can be read whole.
      if (readDsn(typed).shape === "path") {
        setUnfielded(true)
        return
      }
      setBase(typed)
      setEdits({})
    } else if (base === undefined) {
      // Nothing was read and nothing typed: there is no string to lay fields over.
      return
    }
    setShape("fields")
  }

  usePendingReport("address", {
    edits: dirty ? [{ name: "Address", state: "changed" }] : [],
    ready: !saving,
  })

  return (
    <SettingForm
      name="Address"
      onSave={() => save()}
      dirty={dirty}
      changes={changes}
      saving={saving}
      invalid={draft.empty}
      held={changed ? "These edits belong to a different address" : undefined}
      canEdit
      applies="immediately"
      onDiscard={discard}
      error={refusal && `It was not saved. ${refusal}`}
    >
      <SettingSection
        id="address"
        title="Address"
        status={settingStatus({ dirty, refused: dirty && Boolean(refusal || failed) })}
        actions={
          <Button
            size="sm"
            variant="outline"
            pending={testing || saved.testing}
            disabled={locked}
            onClick={() => void test()}
          >
            <Router />
            Test
          </Button>
        }
      >
        <AddressFacts />
        <div aria-live="polite" className="empty:hidden">
          {dirty ? (
            passed ? (
              <span className="flex animate-rise" data-slot="test-result">
                <Status tone="running" label={`Draft · Answered: ${passed.version}`} />
              </span>
            ) : (
              failed && (
                <Notice tone="danger" title="It refused the connection">
                  <span className="break-words whitespace-pre-wrap">{failed}</span>
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    className="mt-2 block"
                    pending={saving}
                    onClick={() =>
                      void save(true).then(
                        (done) => done && notify.success(`Saved the address of ${conn.name}`),
                      )
                    }
                  >
                    Save it untested
                  </Button>
                </Notice>
              )
            )
          ) : (
            <SavedAnswer answer={saved.answer} />
          )}
        </div>
        {conn.broken && (
          <Notice tone="danger" title="It cannot be opened">
            <span className="break-words">
              {conn.brokenReason ?? "The saved string cannot be read."} Type the whole string again
              to repair it.
            </span>
          </Notice>
        )}
        {unread && !conn.broken && (
          <Notice tone="warning" title="The saved string could not be read">
            <span className="break-words">{unread}</span> Type the whole string again to replace it.
          </Notice>
        )}

        {!file && (
          <Segments
            activation="manual"
            scrollable
            label="How the address is edited"
            value={shape}
            disabled={switching || locked}
            onChange={(next) => void reshape(next)}
            options={[
              { value: "fields", label: "Fields" },
              { value: "whole", label: "Whole string" },
            ]}
          />
        )}
        {unfielded && (
          <FormNote role="status">
            The fields cannot take this string apart (it is not written as an address), so it is
            edited whole.
          </FormNote>
        )}

        {shape === "whole" ? (
          <Field
            label="Connection string"
            htmlFor={`${field}-whole`}
            info="As the application that uses it would write it. It replaces the saved one whole."
          >
            <Input
              id={`${field}-whole`}
              readOnly={locked}
              // A connection string is a password with an address round it.
              type="password"
              value={whole}
              onChange={(event) => {
                setWhole(event.target.value)
                setRefusal(undefined)
                setUnfielded(false)
              }}
              placeholder={engine.dsnExample}
              className="font-id"
              autoComplete="off"
              spellCheck={false}
            />
          </Field>
        ) : file ? (
          <Field
            label={engine.databaseField}
            htmlFor={`${field}-database`}
            info="A path on this server inside the dashboard's file roots."
          >
            <Input
              id={`${field}-database`}
              readOnly={locked}
              value={value("database")}
              data-fault={draft.empty || undefined}
              onChange={(event) => set({ database: event.target.value })}
              className="font-id"
              autoComplete="off"
              spellCheck={false}
            />
          </Field>
        ) : (
          <>
            {parts?.hosts ? (
              <Field
                label="Hosts"
                info="This string names several servers. Edit them in the whole string."
              >
                <Well plain className="font-id wrap-anywhere">
                  <MonoValue value={parts.hosts} />
                </Well>
              </Field>
            ) : (
              <FieldRow columns={3}>
                <Field label="Host" htmlFor={`${field}-host`} className="sm:col-span-2">
                  <Input
                    id={`${field}-host`}
                    readOnly={locked}
                    value={value("host")}
                    data-fault={draft.empty || undefined}
                    onChange={(event) => set({ host: event.target.value })}
                    className="font-id"
                    autoComplete="off"
                    spellCheck={false}
                  />
                </Field>
                <Field label="Port" htmlFor={`${field}-port`}>
                  <Input
                    id={`${field}-port`}
                    readOnly={locked}
                    value={value("port")}
                    onChange={(event) => set({ port: event.target.value.replace(/[^0-9]/g, "") })}
                    placeholder={engine.defaultPort}
                    className="font-id"
                    inputMode="numeric"
                    autoComplete="off"
                  />
                </Field>
              </FieldRow>
            )}
            <FieldRow>
              <Field label="Account" htmlFor={`${field}-user`}>
                <Input
                  id={`${field}-user`}
                  readOnly={locked}
                  value={value("user")}
                  onChange={(event) => set({ user: event.target.value })}
                  className="font-id"
                  autoComplete="off"
                  spellCheck={false}
                />
              </Field>
              <Field
                label="Password"
                htmlFor={`${field}-password`}
                info="Empty keeps the saved one. It is never put back into the page."
              >
                <Input
                  id={`${field}-password`}
                  readOnly={locked}
                  type="password"
                  value={edits.password ?? ""}
                  onChange={(event) => set({ password: event.target.value })}
                  placeholder={parts && !parts.password ? "none saved" : "unchanged"}
                  className="font-id"
                  autoComplete="new-password"
                />
              </Field>
            </FieldRow>
            <FieldRow>
              <Field label={engine.databaseField} htmlFor={`${field}-database`}>
                <Input
                  id={`${field}-database`}
                  readOnly={locked}
                  value={value("database")}
                  onChange={(event) => set({ database: event.target.value })}
                  className="font-id"
                  autoComplete="off"
                  spellCheck={false}
                />
              </Field>
              <Field
                label={base !== undefined && base !== stored ? "Kept as written" : "Kept as saved"}
                info="Everything else the string carries (an sslmode, a replicaSet, a timeout) stays exactly as it is. Change it in the whole string."
              >
                <p
                  data-slot="kept-options"
                  title={parts?.options.join(" ")}
                  className={cn(
                    "flex h-11 items-center truncate rounded-lg bg-surface-sunken px-3 text-xs sm:h-9",
                    parts?.options.length ? "font-id" : "text-muted-foreground",
                  )}
                >
                  <span className="truncate">
                    {!parts
                      ? "its other options"
                      : parts.options.length > 0
                        ? parts.options.join(" · ")
                        : "no option besides these fields"}
                  </span>
                </p>
              </Field>
            </FieldRow>
          </>
        )}

        {shape === "fields" && !file && base !== undefined && dirty && dsn ? (
          <FormNote className="wrap-anywhere">
            Draft{" "}
            <span className="font-id" data-slot="connection-preview">
              {maskedDsn(dsn)}
            </span>
          </FormNote>
        ) : (
          <FormNote>The string is sealed on the server, and read back only to change it.</FormNote>
        )}
      </SettingSection>
    </SettingForm>
  )
}

/**
 * How the dashboard reaches the database, as facts: the account it signs in
 * as, the server that answers and whether it does, and the database it opens.
 * A file is two: the account line says it opens the file, and the file.
 */
function AddressFacts() {
  const { conn, engine, summary, status } = useDatabase()
  const file = engine.can("fileBased")
  const state = status.state
  const broken = state === "unreachable" || state === "broken"
  const answer =
    state === "running"
      ? summary?.latencyMs
        ? `answers in ${summary.latencyMs} ms`
        : "answers"
      : state === "stopped"
        ? "stopped"
        : state === "paused"
          ? "paused"
          : broken
            ? "does not answer"
            : "not checked yet"
  const numbered = engine.can("logicalDatabases")
  const version = `${engine.label}${summary?.versionNumber ? ` ${summary.versionNumber}` : ""}`

  return (
    <DetailList
      stackOnNarrow
      aria-label="How the dashboard reaches it"
      data-slot="address-facts"
      className={SETTING_FACTS}
    >
      <Detail label="Signs in as">
        {conn.user ? (
          <span className="font-id">{conn.user}</span>
        ) : file ? (
          "Opens the file"
        ) : engine.kind === "keyvalue" ? (
          // A key–value server asked with no user name signs its client in as its default user.
          <span className="font-id">default</span>
        ) : (
          "No account"
        )}
      </Detail>
      <Detail label={file ? "Saved file" : "Saved endpoint"} className="wrap-anywhere">
        <span className="flex min-w-0 flex-wrap items-center gap-x-1.5">
          {file && conn.database ? (
            <CopyValue value={conn.database} label="Copy saved file path" wrap="anywhere" />
          ) : !file && conn.host ? (
            <span className="font-id">
              {conn.host}:{conn.port || engine.defaultPort}
            </span>
          ) : (
            "Unavailable"
          )}
          <span className={cn("text-muted-foreground", broken && "text-destructive")}>
            {version} ·{" "}
            <span className="whitespace-nowrap">{file ? "a file on this server" : answer}</span>
          </span>
        </span>
      </Detail>
      {!file && (
        <Detail label={engine.databaseField}>
          <span className="flex flex-wrap items-center gap-x-2">
            <span className="font-id wrap-anywhere">
              {conn.database ? (numbered ? `db ${conn.database}` : conn.database) : "none named"}
            </span>
            {conn.environment && <EnvironmentTag environment={conn.environment} />}
            {conn.readOnly && <ProtectedTag />}
          </span>
        </Detail>
      )}
    </DetailList>
  )
}
