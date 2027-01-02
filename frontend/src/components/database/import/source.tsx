"use client"

import { useId } from "react"
import { Router } from "@/components/icons"
import type { DbDriver } from "@/lib/types"
import { Segments } from "@/components/segments"
import { FlowActions, FlowPanel, FlowPanelBody, FlowPanelHeader } from "@/components/flow"
import { Field, FormNote } from "@/components/form"
import { ServerFields } from "@/components/database/connect/server-fields"
import { ConnectionRefusal } from "@/components/database/connect/connection-refusal"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import type { Engine } from "@/components/database/engine"
import { maskPasted, maskedDsn, type ConnectFields } from "@/components/database/connect/dsn"
import { sourceDsn, type SourceDraft } from "@/components/database/import/model"
import { EngineMark } from "@/components/database/kit"

/**
 * The first step: where the database is now. The address is written as the
 * fields an operator knows, or pasted whole for one with an option the fields
 * do not offer — the same two shapes the connect form takes, and the same
 * strings, because this is a connection string to somebody else's server and
 * not a new kind of thing.
 *
 * Nothing typed here is saved. It stays in this tab's memory until the import
 * starts, and the server seals it only for as long as a replication needs it.
 */
export function SourceStep({
  engine,
  driver,
  draft,
  checking,
  refusal,
  onDraft,
  onCheck,
}: {
  engine: Engine
  driver: DbDriver
  draft: SourceDraft
  checking: boolean
  /** Why the source could not be read, in the server's words. */
  refusal?: string
  onDraft: (draft: SourceDraft) => void
  onCheck: () => void
}) {
  const id = useId()
  const dsn = sourceDsn(driver, draft)
  const set = (patch: Partial<ConnectFields>) =>
    onDraft({ ...draft, fields: { ...draft.fields, ...patch } })

  return (
    <FlowPanel aria-label="Source" aria-busy={checking} className="min-w-0">
      <FlowPanelHeader
        title={
          <span className="flex min-w-0 items-center gap-2.5">
            <EngineMark engine={engine} size="sm" />
            <span className="truncate">The server it is on now</span>
          </span>
        }
        actions={
          <Segments
            label="How the address is given"
            value={draft.shape}
            disabled={checking}
            onChange={(shape) => onDraft({ ...draft, shape })}
            options={[
              { value: "fields", label: "Fields" },
              { value: "url", label: "URL" },
            ]}
          />
        }
      />
      <FlowPanelBody className="space-y-4">
        {refusal && <ConnectionRefusal title="The source could not be read" reason={refusal} />}
        <fieldset className="min-w-0 space-y-4" disabled={checking}>
          {draft.shape === "url" ? (
            <Field
              label="Connection string"
              htmlFor={`${id}-url`}
              hint="Pasted whole, as the application that uses it would write it."
            >
              <Input
                id={`${id}-url`}
                // A connection string is a password with an address round it.
                type="password"
                value={draft.pasted}
                onChange={(event) => onDraft({ ...draft, pasted: event.target.value })}
                placeholder={engine.dsnExample}
                className="font-mono"
                autoComplete="off"
                spellCheck={false}
              />
            </Field>
          ) : (
            <ServerFields id={id} driver={driver} engine={engine} fields={draft.fields} set={set} />
          )}
        </fieldset>
        {dsn && (
          <FormNote className="font-mono wrap-anywhere" data-slot="connection-preview">
            {draft.shape === "url" ? maskPasted(dsn) : maskedDsn(driver, draft.fields)}
          </FormNote>
        )}
      </FlowPanelBody>
      <FlowActions note="The password is sealed on the server, kept only while a replication needs it, and never sent back to a browser.">
        <Button disabled={!dsn} pending={checking} onClick={onCheck}>
          <Router />
          Check the source
        </Button>
      </FlowActions>
    </FlowPanel>
  )
}
