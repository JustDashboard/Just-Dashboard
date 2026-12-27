"use client"

import { useLayoutEffect, useRef } from "react"
import { Plus, Trash } from "@/components/icons"
import { Disclosure, Field, FieldRow, FormNote, FormSection } from "@/components/form"
import { Explain } from "@/components/explain"
import { Tag } from "@/components/tag"
import { IconAction } from "@/components/icon-action"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@/components/ui/input-group"
import { Textarea } from "@/components/ui/textarea"
import { NOT_A_SIGN_IN, secretValueField } from "@/lib/secret-field"
import type { DbConnection, DeploymentDetectedDatabase } from "@/lib/types"
import { ProjectDatabase } from "@/components/deploy/project-database"
import { ProductGlyph } from "@/components/product-logo"
import { DATABASE_ENGINE_LABELS, HOSTED_DATABASE_LABELS } from "@/components/deploy/vocabulary"
import {
  browserInlined,
  canGenerateSecret,
  generateSecretValue,
  pointsAtLocalhost,
  rowNeedsOperator,
} from "@/components/deploy/deployment-defaults"
import type { EnvironmentRow } from "@/components/deploy/new-project/draft"
import { NAME, platformReason } from "@/components/deploy/settings/dotenv"

/**
 * Key/value rows plus a pasted block, the way `quick-deploy.tsx` handed
 * environment text to the draft: encrypted separately from the plan and
 * committed with the project (§1 rule 15 — secrets never enter the URL or
 * browser storage, so Configure holds this in memory, where it survives a
 * walk to another page and nothing else, until submit).
 */
export function EnvironmentEditor({
  rows,
  onRowsChange,
  dotenv,
  onDotenvChange,
  platformSkipped = [],
  retainedKeys = [],
  suppliedVariables,
  onRemoveRetainedKey,
  onConnectDatabase,
  hostNetwork,
  databases = [],
  planned = {},
  browserPrefixes,
}: {
  rows: EnvironmentRow[]
  onRowsChange: (rows: EnvironmentRow[]) => void
  dotenv: string
  onDotenvChange: (value: string) => void
  /** Names the paste sets that the deployment sets itself, which are left out. */
  platformSkipped?: string[]
  retainedKeys?: string[]
  /** Includes saved keys and the paste after the deployment's own keys are filtered out. */
  suppliedVariables: string[]
  onRemoveRetainedKey?: (key: string) => void
  onConnectDatabase: (
    connection: DbConnection,
    url: string,
    variable: string,
    database?: DeploymentDetectedDatabase,
  ) => void
  hostNetwork?: boolean
  /** The engines detection found the source connecting to, each offered as one button. */
  databases?: DeploymentDetectedDatabase[]
  /** The value each set-up row falls back to: its bound address or its default. */
  planned?: Record<string, string>
  /** The prefixes the framework compiles into browser code; conventions when unknown. */
  browserPrefixes?: string[]
}) {
  const update = (index: number, patch: Partial<EnvironmentRow>) =>
    onRowsChange(rows.map((row, i) => (i === index ? { ...row, ...patch } : row)))

  // Add inserts before the button. Generate and Remove can lose the pressed
  // button altogether. Wait for the changed fields before handing back focus.
  const focusAfterEdit = useRef<string | null>(null)
  const add = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    if (!focusAfterEdit.current) return
    const target = document.getElementById(focusAfterEdit.current) ?? add.current
    focusAfterEdit.current = null
    target?.focus()
  }, [rows, retainedKeys])

  const supplied = new Set(suppliedVariables)
  const unset = rows.filter((row) => rowNeedsOperator(row) && !supplied.has(row.name)).length
  const seen = new Set<string>()
  const duplicates = new Set<string>()
  for (const { name } of rows) {
    if (name && seen.has(name)) duplicates.add(name)
    seen.add(name)
  }

  // A suggestion is spent once its variable holds a value, whether the
  // sheet filled it or the operator typed it — unless the value points at
  // localhost, which inside the container is the app itself, so a pasted
  // development .env does not hide the database the app still needs.
  const pending = databases.filter(
    (database) =>
      !retainedKeys.includes(database.variable) &&
      !rows.some(
        (row) =>
          row.name === database.variable && row.value && !pointsAtLocalhost(row.name, row.value),
      ),
  )

  return (
    <FormSection
      level={2}
      title="Environment variables"
      actions={
        <span className="inline-flex items-center gap-1.5 text-hint text-muted-foreground">
          Encrypted on save
          <Explain label="How variables are used" align="end">
            New values are available during build and runtime by default. The plan can limit which
            steps read each variable.
          </Explain>
        </span>
      }
    >
      <div className="space-y-3">
        {retainedKeys.length > 0 && (
          <div className="space-y-2">
            <FormNote>Reuse a saved key below to replace its value.</FormNote>
            {retainedKeys.map((name, index) => (
              <div key={name} className="flex items-center justify-between gap-2">
                <Tag mono className="min-w-0 shrink wrap-anywhere whitespace-normal">
                  {name}
                </Tag>
                <IconAction
                  id={`env-saved-${index}`}
                  label={`Remove saved variable ${name}`}
                  onClick={() => {
                    focusAfterEdit.current =
                      retainedKeys.length > 1
                        ? `env-saved-${Math.min(index, retainedKeys.length - 2)}`
                        : "env-key-0"
                    onRemoveRetainedKey?.(name)
                  }}
                >
                  <Trash />
                </IconAction>
              </div>
            ))}
          </div>
        )}
        {rows.map((row, index) => {
          const isPublic = row.browser || browserInlined(row.name, browserPrefixes)
          const suppliedElsewhere = row.detected && !row.value && supplied.has(row.name)
          // A whole KEY=value pasted into Key must not become a control's name.
          const keyName = NAME.test(row.name) ? row.name : undefined
          return (
            <FieldRow
              key={index}
              role="group"
              aria-label={`Environment variable ${index + 1}`}
              className="min-w-0 gap-y-2 wrap-anywhere max-sm:not-first:border-t max-sm:not-first:border-hairline max-sm:not-first:pt-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.5fr)]"
            >
              <Field
                label={
                  <span className="inline-flex items-center gap-1.5">
                    Key
                    {isPublic && <Tag tone="warning">public</Tag>}
                    <span className="sr-only"> {index + 1}</span>
                  </span>
                }
                htmlFor={`env-key-${index}`}
                hint={keyHint(row, isPublic)}
                error={keyError(row, duplicates)}
              >
                <Input
                  id={`env-key-${index}`}
                  value={row.name}
                  {...NOT_A_SIGN_IN}
                  autoCapitalize="off"
                  autoCorrect="off"
                  spellCheck={false}
                  placeholder="DATABASE_URL"
                  className="font-mono"
                  onChange={(event) => update(index, { name: event.target.value })}
                />
              </Field>
              {/* Keep the actions inside the field so hints on either side
                cannot move them out of line with the value. */}
              <Field
                label="Value"
                className="@container/input-actions"
                htmlFor={`env-value-${index}`}
                hint={suppliedElsewhere ? undefined : valueHint(row, planned[row.name])}
              >
                <InputGroup>
                  <InputGroupInput
                    id={`env-value-${index}`}
                    aria-label={`Value for ${keyName ?? `variable ${index + 1}`}${isPublic ? ", public" : ""}`}
                    {...secretValueField(true)}
                    value={row.value}
                    placeholder={
                      suppliedElsewhere
                        ? "Value supplied"
                        : valuePlaceholder(row, planned[row.name])
                    }
                    onChange={(event) =>
                      update(index, {
                        value: event.target.value,
                        generated: undefined,
                        note: undefined,
                      })
                    }
                  />
                  <InputGroupAddon align="inline-end" className="gap-0 p-0">
                    {canGenerateSecret(row.name) && !row.value && row.setup !== "generate" && (
                      <InputGroupButton
                        className="text-brand"
                        aria-description={keyName}
                        onClick={() => {
                          focusAfterEdit.current = `env-value-${index}`
                          update(index, { value: generateSecretValue(row.name), generated: true })
                        }}
                      >
                        Generate
                      </InputGroupButton>
                    )}
                    <InputGroupButton
                      aria-label={`Remove variable ${keyName ?? index + 1}`}
                      className="@max-3xs/input-actions:not-only:min-w-[44px]! @max-3xs/input-actions:not-only:flex-none! pointer-coarse:min-w-11"
                      onClick={() => {
                        const next = index < rows.length - 1 ? index : Math.max(0, index - 1)
                        focusAfterEdit.current = `env-key-${next}`
                        onRowsChange(rows.filter((_, i) => i !== index))
                      }}
                    >
                      <Trash className="size-3.5" />
                    </InputGroupButton>
                  </InputGroupAddon>
                </InputGroup>
              </Field>
            </FieldRow>
          )
        })}
        {unset > 0 && (
          <FormNote role="status">
            {unset === 1
              ? "1 detected variable has no value yet and will not be set."
              : `${unset} detected variables have no value yet and will not be set.`}
          </FormNote>
        )}
        {pending.length > 0 && (
          <ul aria-label="Detected databases" className="divide-y divide-hairline">
            {pending.map((database) => {
              const engine = provisionEngine(database)
              const label = DATABASE_ENGINE_LABELS[engine] ?? engine
              return (
                <li
                  key={`${database.engine}-${database.variable}`}
                  className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-2 py-2 text-hint wrap-anywhere text-muted-foreground"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 text-body font-medium text-foreground">
                      <ProductGlyph id={database.engine} />
                      {DATABASE_ENGINE_LABELS[database.engine] ?? database.engine}
                    </div>
                    <span className="font-mono">{database.variable}</span> · {database.evidence}
                  </div>
                  {/* A driver that speaks only its provider's protocol never
                      talks to a database started here, so the one honest
                      offer is the provider's own connection string. */}
                  {database.hosted ? (
                    <span className="basis-full">
                      Paste the {HOSTED_DATABASE_LABELS[database.hosted] ?? database.hosted}{" "}
                      connection string into <span className="font-mono">{database.variable}</span>.
                    </span>
                  ) : (
                    <ProjectDatabase
                      target={hostNetwork ? "host" : "container"}
                      onConnect={(connection, url, variable) =>
                        onConnectDatabase(connection, url, variable, database)
                      }
                      label={`Add ${label}`}
                      initialEngine={engine}
                      initialVariable={database.variable}
                      format={database.format}
                    />
                  )}
                </li>
              )
            })}
          </ul>
        )}
        <div className="flex flex-wrap items-center gap-2 max-sm:*:min-w-0 max-sm:[&_button]:h-auto max-sm:[&_button]:min-h-(--control-h) max-sm:[&_button]:max-w-full max-sm:[&_button]:py-1 max-sm:[&_button]:whitespace-normal">
          <Button
            ref={add}
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              focusAfterEdit.current = `env-key-${rows.length}`
              onRowsChange([...rows, { name: "", value: "" }])
            }}
          >
            <Plus className="size-3.5" /> Add variable
          </Button>
          <ProjectDatabase
            target={hostNetwork ? "host" : "container"}
            onConnect={onConnectDatabase}
          />
        </div>
        <Disclosure quiet summary="Paste .env" facts="KEY=value per line">
          <Textarea
            aria-label="Environment variables"
            aria-describedby="env-paste-hint"
            {...NOT_A_SIGN_IN}
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            value={dotenv}
            onChange={(event) => onDotenvChange(event.target.value)}
            rows={4}
            placeholder={"API_KEY=…\nSITE_URL=https://…"}
            className="font-mono sm:text-xs"
          />
          <FormNote id="env-paste-hint" className="mt-1.5">
            One <code>KEY=value</code> per line, combined with the rows above.
          </FormNote>
          {platformSkipped.length > 0 && (
            <FormNote role="status" tone="warning">
              {platformSkipped.join(" and ")} {platformSkipped.length === 1 ? "is" : "are"} skipped
              because {platformReason(platformSkipped)}.
            </FormNote>
          )}
        </Disclosure>
        <FormNote>
          Values bundled into browser code are public, including <code>NEXT_PUBLIC_*</code> and{" "}
          <code>VITE_*</code>.
        </FormNote>
      </div>
    </FormSection>
  )
}

/** The quick-setup engine for a suggestion: a schema that needs pgvector or PostGIS gets that server. */
function provisionEngine(database: DeploymentDetectedDatabase) {
  if (database.engine !== "postgres") return database.engine
  if (database.extensions?.includes("vector")) return "pgvector"
  if (database.extensions?.includes("postgis")) return "postgis"
  return database.engine
}

function keyError(row: EnvironmentRow, duplicates: Set<string>) {
  if (!row.name && !row.value) return undefined
  if (!NAME.test(row.name))
    return "Use 1–128 letters, digits or underscores. Start with a letter or underscore."
  if (duplicates.has(row.name)) return "This key appears more than once."
}

function keyHint(row: EnvironmentRow, isPublic: boolean) {
  const source = row.detected && row.source ? `from ${row.source}` : undefined
  if (isPublic) return [source, "included in browser code"].filter(Boolean).join(" · ")
  return source
}

/**
 * What a set-up row falls back to reads as its placeholder, so an empty field
 * says what it will hold. The generated secret is the exception: the server
 * mints it at commit and it is never shown here.
 */
function valuePlaceholder(row: EnvironmentRow, planned?: string) {
  if (row.value) return undefined
  switch (row.setup) {
    case "generate":
      return "Generated when the project is created"
    case "domain":
      return planned || "Follows the project's domain"
    case "default":
      return planned || row.example || "Enter a value"
    case "paste":
      return "Paste the value"
  }
  return row.example || "Enter a value"
}

function valueHint(row: EnvironmentRow, planned?: string) {
  if (row.value && pointsAtLocalhost(row.name, row.value))
    return (
      <span className="text-warning">
        Inside the container, localhost points to the app itself.
      </span>
    )
  if (row.generated) return "Generated here"
  if (row.value) return row.note
  if (row.setup === "domain" && !planned)
    return <span className="text-warning">Add a domain, or enter the public address.</span>
  if (row.setup) return row.reason ? capitalize(row.reason) : undefined
  if (row.localhostIn)
    return (
      <span className="text-warning">
        {row.localhostIn} uses localhost. Enter the deployed address.
      </span>
    )
  if (row.required) return "Required at startup. No default."
  return undefined
}

function capitalize(text: string) {
  return text.charAt(0).toUpperCase() + text.slice(1) + (text.endsWith(".") ? "" : ".")
}
