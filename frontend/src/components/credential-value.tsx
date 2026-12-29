"use client"

import { useState } from "react"
import { CopyButton } from "@/components/copy"
import { Well } from "@/components/panel"
import { Notice } from "@/components/state"
import { Textarea } from "@/components/ui/textarea"

/** Copying leaves the value available for retry or manual selection. */
export function CredentialValue({
  label,
  value,
  multiline,
  children,
}: {
  label: string
  value: string
  multiline?: boolean
  children?: React.ReactNode
}) {
  const [refusal, setRefusal] = useState<string | null>(null)
  return (
    <div data-slot="credential-value" className="min-w-0 space-y-1.5">
      <div className="flex flex-wrap items-center gap-2">
        <span className="mr-auto text-body font-medium">{label}</span>
        <CopyButton
          size="sm"
          label={`Copy ${label.toLowerCase()}`}
          text={value}
          onRefusalChange={setRefusal}
        />
        {children}
      </div>
      {multiline ? (
        <Textarea
          readOnly
          spellCheck={false}
          aria-label={label}
          value={value}
          rows={8}
          className="max-h-52 font-mono text-xs"
        />
      ) : (
        <Well className="max-h-40 overflow-auto wrap-anywhere whitespace-pre-wrap select-all">
          {value}
        </Well>
      )}
      {refusal && (
        <Notice title="Could not copy" tone="warning" live="alert">
          {refusal}
        </Notice>
      )}
    </div>
  )
}
