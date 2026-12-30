"use client"

import { useEffect, useId, useRef, useState } from "react"
import { Field } from "@/components/form"
import { SearchInput } from "@/components/search-input"
import { SecretField } from "@/components/secret-field"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Select, SelectItem } from "@/components/ui/select"
import { Textarea } from "@/components/ui/textarea"
import type { VMCloudField } from "@/lib/types"

type Control = {
  field: VMCloudField
  value: string
  change: (value: string) => void
}

export function CloudFields({
  fields,
  values,
  onChange,
}: {
  fields: VMCloudField[]
  values: Record<string, string>
  onChange: (key: string, value: string) => void
}) {
  return (
    <div className="flex min-w-0 flex-col gap-4">
      {fields.map((field) => (
        <CloudControl
          key={field.key}
          field={field}
          value={values[field.key] ?? ""}
          change={(value) => onChange(field.key, value)}
        />
      ))}
    </div>
  )
}

function CloudControl({ field, value, change }: Control) {
  const id = useId()
  const label = field.optional ? `${field.label} (optional)` : field.label
  if (field.secret && field.multiline) {
    return <SecretDocument label={label} hint={field.help} value={value} change={change} />
  }
  if (field.secret) {
    return (
      <SecretField
        id={id}
        label={label}
        value={value}
        onChange={change}
        hint={field.help}
        shown={false}
        generate={false}
        copy={false}
      />
    )
  }
  if (field.options?.length) {
    return <CloudChoice field={field} value={value} change={change} />
  }
  const Control = field.multiline ? Textarea : Input
  return (
    <Field label={label} hint={field.help}>
      <Control
        placeholder={field.placeholder}
        autoComplete="off"
        spellCheck={false}
        autoCapitalize="none"
        value={value}
        required={!field.optional}
        onChange={(event) => change(event.target.value)}
      />
    </Field>
  )
}

const resultLimit = 60

function CloudChoice({ field, value, change }: Control) {
  const [query, setQuery] = useState("")
  const items = field.options ?? []
  const search = query.trim().toLowerCase()
  const matches = search
    ? items.filter((item) => `${item.value} ${item.label}`.toLowerCase().includes(search))
    : items
  const shown = matches.slice(0, resultLimit)
  const current = items.find((item) => item.value === value)
  // Filtering the list should never clear a previously reviewed choice.
  if (current && !shown.includes(current)) shown.unshift(current)
  const none = useId()
  return (
    <Field
      group
      label={field.label}
      hint={field.help}
      trailing={field.optional ? "Optional" : undefined}
    >
      {items.length > resultLimit && (
        <SearchInput
          aria-label={`Filter ${field.label}`}
          value={query}
          placeholder={`Filter ${items.length} choices`}
          onChange={(event) => setQuery(event.target.value)}
          clearable
        />
      )}
      <Select
        aria-label={field.label}
        className="w-full min-w-0"
        value={value}
        placeholder={field.placeholder ?? `Choose ${field.label}`}
        onValueChange={(next) => {
          change(next === none ? "" : next)
          setQuery("")
        }}
      >
        {field.optional && <SelectItem value={none}>None</SelectItem>}
        {shown.map((item) => (
          <SelectItem key={item.value} value={item.value}>
            {item.label}
          </SelectItem>
        ))}
      </Select>
      {matches.length === 0 ? (
        <p role="status" className="text-hint text-muted-foreground">
          No matching choices
        </p>
      ) : matches.length > resultLimit ? (
        <p role="status" className="text-hint text-muted-foreground">
          Showing the first {resultLimit} matches. Filter to narrow the list.
        </p>
      ) : null}
    </Field>
  )
}

// A single-line password input silently strips the line breaks in a PEM
// key. Accept the original file or the exact clipboard text, without
// rendering the key in the form, its label or a password manager.
export function SecretDocument({
  label,
  hint,
  value,
  change,
  limit = 128 * 1024,
}: {
  label: string
  hint?: string
  value: string
  change: (value: string) => void
  limit?: number
}) {
  const [error, setError] = useState("")
  // File reads can finish after a replacement paste or a change of VM.
  const generation = useRef(0)
  useEffect(
    () => () => {
      generation.current++
    },
    [],
  )
  const update = (text: string) => {
    generation.current++
    if (!text.trim() || new TextEncoder().encode(text).length > limit) {
      setError(`Choose a non-empty file up to ${limit / 1024} KiB.`)
      change("")
      return
    }
    setError("")
    change(text)
  }
  return (
    <Field group label={label} hint={hint} error={error}>
      <Input
        type="password"
        aria-label={label}
        autoComplete="new-password"
        placeholder="Paste here or choose a file"
        value={value ? "••••••••" : ""}
        onPaste={(event) => {
          event.preventDefault()
          update(event.clipboardData.getData("text/plain"))
        }}
        onChange={(event) => {
          generation.current++
          // Typing or editing the mask invalidates the earlier document.
          // Only a complete paste or file read may supply the next one.
          setError(event.target.value ? "Paste the complete document or choose a file." : "")
          change("")
        }}
      />
      {value ? (
        <div className="flex flex-wrap items-center gap-2">
          <span role="status" className="text-hint text-muted-foreground">
            Document ready
          </span>
          <Button
            size="sm"
            type="button"
            variant="ghost"
            onClick={() => {
              generation.current++
              setError("")
              change("")
            }}
          >
            Clear
          </Button>
        </div>
      ) : (
        <input
          type="file"
          aria-label={`Choose ${label} file`}
          className="max-w-full min-w-0 text-hint text-muted-foreground file:mr-2 file:rounded-md file:border file:border-hairline file:bg-transparent file:px-2 file:py-1 file:text-foreground"
          onChange={(event) => {
            const file = event.target.files?.[0]
            event.target.value = ""
            if (!file) return
            if (file.size > limit) {
              update("")
              return
            }
            const read = ++generation.current
            void file.text().then(
              (text) => {
                if (read === generation.current) update(text)
              },
              () => {
                if (read === generation.current) setError("Could not read this file.")
              },
            )
          }}
        />
      )}
    </Field>
  )
}
