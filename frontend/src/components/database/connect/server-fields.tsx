"use client"

import type { DbDriver } from "@/lib/types"
import { Field, FieldRow } from "@/components/form"
import { Segments } from "@/components/segments"
import { Input } from "@/components/ui/input"
import type { Engine } from "@/components/database/engine"
import { TLS_WORD, tlsModes, type ConnectFields } from "@/components/database/connect/dsn"

/** A remote server has the same address whether saved or used for one
 * import. The caller owns the draft, the URL alternative and its lifetime. */
export function ServerFields({
  id,
  driver,
  engine,
  fields,
  set,
}: {
  id: string
  driver: DbDriver
  engine: Engine
  fields: ConnectFields
  set: (patch: Partial<ConnectFields>) => void
}) {
  const modes = tlsModes(driver)
  return (
    <>
      <FieldRow columns={3}>
        <Field label="Host" htmlFor={`${id}-host`} className="sm:col-span-2">
          <Input
            id={`${id}-host`}
            value={fields.host}
            onChange={(event) => set({ host: event.target.value })}
            placeholder="db.example.com"
            className="font-mono"
            autoComplete="off"
            spellCheck={false}
          />
        </Field>
        <Field label="Port" htmlFor={`${id}-port`}>
          <Input
            id={`${id}-port`}
            value={fields.port}
            onChange={(event) => set({ port: event.target.value.replace(/[^0-9]/g, "") })}
            placeholder={engine.defaultPort}
            className="font-mono"
            inputMode="numeric"
            autoComplete="off"
          />
        </Field>
      </FieldRow>
      <FieldRow>
        <Field label="User" htmlFor={`${id}-user`}>
          <Input
            id={`${id}-user`}
            value={fields.user}
            onChange={(event) => set({ user: event.target.value })}
            className="font-mono"
            autoComplete="off"
            spellCheck={false}
          />
        </Field>
        <Field label="Password" htmlFor={`${id}-password`}>
          <Input
            id={`${id}-password`}
            type="password"
            value={fields.password}
            onChange={(event) => set({ password: event.target.value })}
            className="font-mono"
            autoComplete="new-password"
          />
        </Field>
      </FieldRow>
      <FieldRow>
        <Field label={engine.databaseField} htmlFor={`${id}-database`}>
          <Input
            id={`${id}-database`}
            value={fields.database}
            onChange={(event) => set({ database: event.target.value })}
            className="font-mono"
            autoComplete="off"
            spellCheck={false}
          />
        </Field>
        {engine.kind === "document" && (
          <Field
            label="Account's database"
            htmlFor={`${id}-auth`}
            hint="Where the account was created, when it is not this one."
          >
            <Input
              id={`${id}-auth`}
              value={fields.authSource}
              onChange={(event) => set({ authSource: event.target.value })}
              placeholder="admin"
              className="font-mono"
              autoComplete="off"
              spellCheck={false}
            />
          </Field>
        )}
      </FieldRow>
      {modes.length > 1 && (
        <Field
          label="Encryption"
          info="Required encrypts without checking who answers. Verified also checks the server’s certificate."
        >
          <Segments
            label="Encryption"
            size="field"
            scrollable
            value={modes.includes(fields.tls) ? fields.tls : modes[0]}
            onChange={(tls) => set({ tls })}
            options={modes.map((mode) => ({ value: mode, label: TLS_WORD[mode] }))}
          />
        </Field>
      )}
    </>
  )
}
