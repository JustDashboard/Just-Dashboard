"use client"

import { useEffect, useId, useRef } from "react"
import { DIALOG_ACTION, useDiscardGuard } from "@/components/discard-guard"
import { FormNote } from "@/components/form"
import { DialogSubject, Modal } from "@/components/modal"
import { Button } from "@/components/ui/button"
import type { DbConnection } from "@/lib/types"
import type { Engine } from "@/components/database/engine"
import { EngineMark } from "@/components/database/kit"

export type TaskSubject = {
  /** The thing drawn as itself: an engine tile, an account's initials. */
  mark: React.ReactNode
  name: React.ReactNode
  /** What tells it from its neighbours, as `FormFact`s. */
  facts?: React.ReactNode
}

/**
 * One task of the Access, Backups and Settings pages as a dialog: the thing
 * it acts on, the form, why the server turned it down when it did, and the
 * one command.
 *
 * Typed work is not lost to a slip. Escape and a press outside the dialog ask
 * before they discard anything that was typed, in the dialog's own footer,
 * and neither closes it while the request is in flight; Cancel is the reader
 * saying so and closes at once. A refusal leaves the form as it was, with the
 * server's words under it.
 *
 * Enter in a field is the command: the body is a form and the command is its
 * submit.
 */
export function TaskDialog({
  title,
  description,
  size = "md",
  stableHeight,
  initialFocus,
  subject,
  dirty,
  busy,
  refusal,
  note,
  secondary,
  command,
  commandIcon: CommandIcon,
  destructive,
  disabled,
  cancelLabel = "Cancel",
  oneTimePending,
  oneTime,
  onRun,
  onClose,
  children,
}: {
  title: string
  /** Read to a screen reader, never drawn. */
  description: string
  size?: "sm" | "md" | "lg" | "xl"
  /** Keep the fields still when a server preview changes the length of a long form. */
  stableHeight?: boolean
  initialFocus?: "cancel" | "body" | React.RefObject<HTMLElement | null>
  subject?: TaskSubject
  /** Something was typed or chosen that closing would lose. */
  dirty: boolean
  busy: boolean
  /** Why the last attempt was turned down, in the server's words. */
  refusal?: React.ReactNode
  /** One line about what the command does, at the footer's left. */
  note?: React.ReactNode
  /** A second control beside the command: a Test, a Reset. */
  secondary?: React.ReactNode
  /** The command's own words. Left out for a dialog that only shows something. */
  command?: string
  commandIcon?: React.ComponentType<{ className?: string }>
  /** The command destroys or replaces something. */
  destructive?: boolean
  disabled?: boolean
  /**
   * `null` draws no second button: a step that shows something once has one
   * way out, and every other way of closing it asks first.
   */
  cancelLabel?: string | null
  oneTimePending?: boolean
  oneTime?: "password"
  onRun?: () => void
  onClose: () => void
  children: React.ReactNode
}) {
  const form = useId()
  const cancel = useRef<HTMLButtonElement>(null)
  const problem = useRef<HTMLParagraphElement>(null)
  const refused = Boolean(refusal)
  useEffect(() => {
    if (refused) problem.current?.focus()
  }, [refused])
  const { asking, dismiss, footer } = useDiscardGuard({
    dirty,
    busy,
    onClose,
    oneTimePending,
    oneTime,
  })

  return (
    <Modal
      open
      onOpenChange={dismiss}
      title={title}
      description={description}
      size={size}
      className={stableHeight ? "h-240" : undefined}
      initialFocus={initialFocus === "cancel" ? cancel : initialFocus}
      footer={
        footer ?? (
          <>
            {note && <FormNote className="min-w-0 basis-full wrap-anywhere">{note}</FormNote>}
            {cancelLabel !== null && (
              <Button
                ref={cancel}
                variant="outline"
                className={DIALOG_ACTION}
                onClick={onClose}
                disabled={busy}
              >
                {cancelLabel}
              </Button>
            )}
            {secondary}
            {command && (
              <Button
                type="submit"
                className={DIALOG_ACTION}
                form={form}
                variant={destructive ? "destructive" : "default"}
                disabled={disabled}
                pending={busy}
              >
                {CommandIcon && <CommandIcon />}
                {command}
              </Button>
            )}
          </>
        )
      }
    >
      {/* The password shown on success must be the one that was submitted. */}
      <form
        id={form}
        inert={oneTimePending}
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault()
          if (!asking && !busy && !disabled) onRun?.()
        }}
      >
        {subject && (
          <DialogSubject
            {...subject}
            className="[&_.inline-flex]:max-w-full [&_.truncate]:wrap-anywhere [&_.truncate]:whitespace-normal"
          />
        )}
        {children}
        {refusal && (
          <FormNote
            ref={problem}
            tabIndex={-1}
            role="alert"
            tone="danger"
            className="rounded-sm wrap-anywhere whitespace-pre-wrap focus-ring"
          >
            {refusal}
          </FormNote>
        )}
      </form>
    </Modal>
  )
}

/** The database itself as a dialog's subject: its engine, its name, and the facts given. */
export function databaseSubject(
  conn: Pick<DbConnection, "name">,
  engine: Engine,
  facts?: React.ReactNode,
): TaskSubject {
  return { mark: <EngineMark engine={engine} size="sm" />, name: conn.name, facts }
}
