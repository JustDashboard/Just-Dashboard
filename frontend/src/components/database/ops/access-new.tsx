"use client"

import { SecretField } from "@/components/secret-field"
import { useEffect, useId, useState } from "react"
import { UserPlus } from "@/components/icons"
import { ApiError, errorMessage, post } from "@/lib/api"
import { Segments } from "@/components/segments"
import {
  Disclosure,
  Field,
  FieldRow,
  FormFact,
  FormNote,
  OptionList,
  OptionRow,
  Statement,
} from "@/components/form"
import { Input } from "@/components/ui/input"
import { Select, SelectItem } from "@/components/ui/select"
import { generatePassword } from "@/lib/password"
import {
  ATTRIBUTES,
  accountDsn,
  accountNameProblem,
  type AttributeField,
} from "@/components/database/ops/access-model"
import { SecretShown } from "@/components/database/ops/access-parts"
import type {
  DbDatabaseGrantResult,
  DbPresetLevel,
  DbRole,
  DbRoleCreateRequest,
  DbRoleCreated,
} from "@/components/database/ops/access-types"
import { TaskDialog, databaseSubject } from "@/components/database/ops/settings-dialog"
import { useDatabase } from "@/components/database/shell/database-context"
import { agree } from "@/components/database/kit/figures"

type Level = DbPresetLevel | "none"

const LEVELS: { value: Level; label: string }[] = [
  { value: "none", label: "Nothing yet" },
  { value: "read", label: "Read" },
  { value: "write", label: "Read and write" },
  { value: "all", label: "Everything" },
]

/** The switches a new account can be made with, besides being an administrator. */
const EXTRA: AttributeField[] = ["createDb", "createRole", "replication", "bypassRls"]

/**
 * What granting a database to an account will run, as the server plans it.
 * The preview executes nothing; it is asked again a moment after the form
 * stops changing.
 */
function useGrantPreview(
  id: number,
  name: string,
  host: string | undefined,
  database: string,
  level: Level,
) {
  const [state, setState] = useState<{
    key: string
    plan?: DbDatabaseGrantResult
    error?: string
  }>()
  const key = level === "none" || !name || !database ? "" : [name, host, database, level].join("\n")
  useEffect(() => {
    if (!key) return
    let cancelled = false
    const timer = setTimeout(() => {
      post<DbDatabaseGrantResult>(
        `/databases/${id}/server/roles/${encodeURIComponent(name)}/grant`,
        { database, level, ...(host ? { host } : {}) },
        { query: { preview: 1 } },
      )
        .then((plan) => !cancelled && setState({ key, plan }))
        .catch((err) => !cancelled && setState({ key, error: errorMessage(err) }))
    }, 350)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [id, key, name, host, database, level])
  return state?.key === key ? state : undefined
}

/**
 * Make an account. It is given a name, a password the dashboard makes (or one
 * typed), what it may do on the server, and — the usual reason for making one
 * — a database at one of three levels, with the statements that grant it
 * shown as the server plans them.
 *
 * The dialog ends on the account's connection string. The password exists in
 * the clear only here: the server keeps a hash, and nothing brings it back.
 */
export function NewAccount({
  roles,
  editable,
  databases,
  onCreated,
  onClose,
}: {
  /** The accounts that exist, for the names taken and for whether accounts have hosts here. */
  roles: DbRole[]
  /** The fields the create route honours on this engine. */
  editable: string[]
  /** The databases of the server, to give one. */
  databases: string[]
  onCreated: () => void
  onClose: () => void
}) {
  const { id, conn, engine, summary } = useDatabase()
  const field = useId()
  // An engine whose accounts are `name@host` lists them with a host.
  const hosted = roles.some((role) => role.host !== undefined)
  const [name, setName] = useState("")
  const [host, setHost] = useState("%")
  const [initialPassword] = useState(generatePassword)
  const [password, setPassword] = useState(initialPassword)
  const [superuser, setSuperuser] = useState(false)
  const [extra, setExtra] = useState<Partial<Record<AttributeField, boolean>>>({})
  const [limit, setLimit] = useState("")
  const [until, setUntil] = useState("")
  const [database, setDatabase] = useState(conn.database)
  const [level, setLevel] = useState<Level>(conn.database ? "read" : "none")
  const [busy, setBusy] = useState(false)
  const [refusal, setRefusal] = useState<string>()
  const [done, setDone] = useState<{ notes: string[] }>()

  const typed = name.trim()
  const taken = roles
    .filter((role) => !hosted || (role.host ?? "") === host.trim())
    .map((role) => role.name)
  const problem = accountNameProblem(name, taken)
  const giving = level !== "none" && !superuser && Boolean(database)
  const plan = useGrantPreview(
    id,
    problem ? "" : typed,
    hosted ? host.trim() : undefined,
    database,
    giving ? level : "none",
  )
  const extras = EXTRA.filter((one) => editable.includes(one))
  const limitProblem =
    limit.trim() && !/^\d+$/.test(limit.trim()) ? "A whole number of sessions." : undefined

  const create = async () => {
    setBusy(true)
    setRefusal(undefined)
    const body: DbRoleCreateRequest = {
      name: typed,
      password,
      ...(hosted ? { host: host.trim() || "%" } : {}),
      ...(superuser ? { superuser: true } : {}),
      ...Object.fromEntries(extras.filter((one) => extra[one]).map((one) => [one, true])),
      ...(limit.trim() && editable.includes("connectionLimit")
        ? { connectionLimit: Number(limit.trim()) }
        : {}),
      ...(until && editable.includes("validUntil") ? { validUntil: until } : {}),
      ...(giving ? { database, level: level as DbPresetLevel } : {}),
    }
    try {
      const made = await post<DbRoleCreated>(`/databases/${id}/server/roles`, body)
      onCreated()
      setDone({
        notes: [
          ...(made.skippedSchemas ?? []).map(
            (skipped) => `Nothing was granted on the schema ${skipped.name}: ${skipped.reason}.`,
          ),
          ...(made.notes ?? []),
        ],
      })
    } catch (err) {
      // The account exists and its grant did not go through: it is still an
      // account whose password is shown nowhere else.
      if (err instanceof ApiError && err.code === "grant_failed") {
        onCreated()
        setDone({
          notes: [`The account was made, and granting it ${database} failed: ${err.message}`],
        })
      } else setRefusal(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  if (done) {
    return (
      <TaskDialog
        title="Account created"
        description={`${typed} was created; its password is shown once`}
        size="lg"
        dirty={false}
        busy={false}
        oneTime="password"
        onClose={onClose}
      >
        <SecretShown
          title={`${typed} was created`}
          password={password}
          dsn={accountDsn(conn, { user: typed, password, database: giving ? database : undefined })}
          user={typed}
          database={giving ? database : conn.database}
          notes={done.notes}
        />
      </TaskDialog>
    )
  }

  return (
    <TaskDialog
      title="New account"
      description={`Create an account on the server ${conn.name} connects to`}
      size="lg"
      subject={databaseSubject(
        {
          name: summary?.versionNumber ? `${engine.label} ${summary.versionNumber}` : engine.label,
        },
        engine,
        <FormFact label="Server" mono>
          {conn.host}
          {conn.port ? `:${conn.port}` : ""}
        </FormFact>,
      )}
      dirty={
        typed !== "" ||
        host !== "%" ||
        password !== initialPassword ||
        superuser ||
        Object.values(extra).some(Boolean) ||
        limit.trim() !== "" ||
        until !== "" ||
        database !== conn.database ||
        level !== (conn.database ? "read" : "none")
      }
      busy={busy}
      oneTimePending={busy}
      refusal={refusal}
      note="Its password is shown once, after it is made."
      command="Create account"
      commandIcon={UserPlus}
      disabled={Boolean(problem) || !password || Boolean(limitProblem)}
      onRun={() => void create()}
      onClose={onClose}
    >
      <FieldRow columns={hosted ? 3 : 2}>
        <Field
          label="Name"
          htmlFor={`${field}-name`}
          className="sm:col-span-2"
          error={typed ? problem : undefined}
        >
          <Input
            id={`${field}-name`}
            value={name}
            onChange={(event) => setName(event.target.value)}
            autoComplete="off"
            spellCheck={false}
            className="font-id"
          />
        </Field>
        {hosted && (
          <Field label="From host" htmlFor={`${field}-host`} hint="% is anywhere.">
            <Input
              id={`${field}-host`}
              value={host}
              onChange={(event) => setHost(event.target.value)}
              autoComplete="off"
              spellCheck={false}
              className="font-id"
            />
          </Field>
        )}
      </FieldRow>
      <SecretField
        id={`${field}-password`}
        label="Password"
        hint="Made here, thirty characters. Type another if one is wanted."
        value={password}
        onChange={setPassword}
        error={password ? undefined : "An account needs a password."}
      />

      {editable.includes("superuser") && (
        <OptionList>
          <OptionRow
            title="Administrator of the whole server"
            hint="Every privilege on every database, whatever its grants say."
            checked={superuser}
            onCheckedChange={setSuperuser}
            tone={superuser ? "warning" : "default"}
          />
        </OptionList>
      )}

      {!superuser && databases.length > 0 && (
        <div className="space-y-4">
          <Field label="Give it a database">
            <Segments
              label="What it may do in the database"
              value={level}
              onChange={setLevel}
              size="field"
              className="w-full flex-wrap gap-y-2 [&>button]:min-w-fit [&>button]:grow max-sm:[&>button]:basis-2/5"
              options={LEVELS}
            />
          </Field>
          {level !== "none" && (
            <Field label="Which database" htmlFor={`${field}-database`}>
              <Select
                value={database}
                onValueChange={setDatabase}
                id={`${field}-database`}
                className="w-full font-id"
              >
                {databases.map((one) => (
                  <SelectItem key={one} value={one} className="font-id">
                    {one}
                  </SelectItem>
                ))}
              </Select>
            </Field>
          )}
          {giving && (
            <div className="space-y-1.5" aria-live="polite">
              <Statement
                label="What granting it runs"
                sql={plan?.plan ? plan.plan.statements.join(";\n") : ""}
                placeholder={
                  problem
                    ? "Name the account to see the statements."
                    : plan?.error
                      ? `The statements could not be planned: ${plan.error}`
                      : plan?.plan
                        ? "This engine grants it with a role rather than a statement."
                        : "Reading the statements from the server…"
                }
              />
              {plan?.plan?.schemas && plan.plan.schemas.length > 0 && (
                <FormNote>
                  Covers the {agree(plan.plan.schemas.length, "schema", "schemas")}{" "}
                  <span className="font-id">{plan.plan.schemas.join(", ")}</span>.
                </FormNote>
              )}
              {plan?.plan?.skippedSchemas?.map((skipped) => (
                <FormNote key={skipped.name}>
                  Leaves <span className="font-id">{skipped.name}</span> alone: {skipped.reason}.
                </FormNote>
              ))}
              {plan?.plan?.notes?.map((note) => (
                <FormNote key={note}>{note}</FormNote>
              ))}
            </div>
          )}
        </div>
      )}

      {(extras.length > 0 ||
        editable.includes("connectionLimit") ||
        editable.includes("validUntil")) && (
        <Disclosure quiet summary="More it can be made with">
          <div className="space-y-4">
            {extras.length > 0 && !superuser && (
              <OptionList>
                {extras.map((one) => {
                  const attribute = ATTRIBUTES.find((entry) => entry.field === one)!
                  return (
                    <OptionRow
                      key={one}
                      title={attribute.title}
                      hint={attribute.hint}
                      checked={Boolean(extra[one])}
                      onCheckedChange={(on) => setExtra((held) => ({ ...held, [one]: on }))}
                    />
                  )
                })}
              </OptionList>
            )}
            <FieldRow>
              {editable.includes("connectionLimit") && (
                <Field
                  label="Sessions at once"
                  htmlFor={`${field}-limit`}
                  hint="Empty for no limit."
                  error={limitProblem}
                >
                  <Input
                    id={`${field}-limit`}
                    value={limit}
                    onChange={(event) => setLimit(event.target.value)}
                    inputMode="numeric"
                    autoComplete="off"
                    className="font-id"
                  />
                </Field>
              )}
              {editable.includes("validUntil") && (
                <Field
                  label="Password valid until"
                  htmlFor={`${field}-until`}
                  hint="Empty for no end."
                >
                  <Input
                    id={`${field}-until`}
                    type="date"
                    value={until}
                    onChange={(event) => setUntil(event.target.value)}
                    className="font-id"
                  />
                </Field>
              )}
            </FieldRow>
          </div>
        </Disclosure>
      )}
    </TaskDialog>
  )
}
