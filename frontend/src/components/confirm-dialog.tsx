"use client"

import { useCallback, useRef, useState } from "react"
import { Check } from "@/components/icons"
import { usePicture, type RestsOn } from "@/lib/remembered"
import { notify } from "@/lib/toast"
import { AskAgain } from "@/components/ask-again"
import { Button } from "@/components/ui/button"
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group"

import { Field } from "@/components/form"
import { DialogSubject, Modal, ModalDescription } from "@/components/modal"
import type { OperationReading } from "@/components/operation-progress"

export type ConfirmRequest = {
  /** Short title, e.g. "Remove container". */
  title: string
  /** What will happen, in plain language. */
  description: React.ReactNode
  /**
   * The thing this acts on, drawn as itself above the sentence: its mark (a
   * `ProductLogo` or `ProjectMark` at `size="sm"`), its name, and the facts
   * that tell it from its neighbours in `FormFact`s. "Remove credential" over
   * GitHub's logo and "GitHub PAT · github.com" is recognised before it is
   * read, which is the moment a wrong one gets caught (§14).
   */
  subject?: {
    mark: React.ReactNode
    name: React.ReactNode
    facts?: React.ReactNode
  }
  /**
   * The exact phrase the server expects echoed in X-Confirm.
   *
   * Optional. Only permanent deployment project deletion, deleting an entire
   * database, Docker stack removal, deleting a Git checkout from the server and
   * deleting a host account's home with no archive use it. The server checks
   * these phrases.
   *
   * Whatever is set here, the server re-decides. This is a guard against a
   * slip, never the enforcement point.
   */
  phrase?: string
  confirmLabel?: string
  /**
   * `command` for an act that takes nothing away: an upgrade, a merge,
   * switching something on. The button is then the blue command, because red
   * is for what is lost. Left out, it is red.
   */
  tone?: "command"
  workingLabel?: string
  /**
   * Runs the action; the typed phrase is passed through to the API call. An
   * action whose outcome is not simply "done" — deleted, but not reloaded —
   * announces it itself and resolves to "reported", and the dialog then adds
   * no "completed" of its own.
   */
  action: (
    confirm: string,
    report: (reading: Partial<OperationReading>) => void,
  ) => Promise<void | "reported">
  onDone?: () => void
  /**
   * The polls the reader decided this on. A page opened again is drawn with what it said the last
   * time, and nothing is carried out on that until the server has answered: for these reads, or,
   * where none are named, for every read of the page. So name them where the page has others: one
   * of those that cannot be read would otherwise hold up what has nothing to do with it.
   * `useConfirm(restsOn)` says it once for a component.
   */
  restsOn?: RestsOn
  /**
   * What the question comes to, in a word, where what is read may make another question of it while
   * it is open: a link that points at nothing, or at a file that is served. Somebody about to press
   * has read the old one, so the button then waits until they say that they have read the new one.
   */
  comesTo?: string
  /** Nothing is left to confirm by now. The description says why, and the button waits for good. */
  held?: boolean
  /**
   * Nothing on the server changes ("Discard your changes", "Leave without saving?"), so there is
   * nothing to wait for.
   */
  sendsNothing?: true
}

/**
 * A question, or how it is put. One whose words state what was read ("Two sites use it", "every
 * 300 seconds") is given as a function of that reading and is put anew whenever it is drawn: it may
 * have been opened on what the page remembered, and its button opens on what the server says now.
 */
export type Question<N = unknown> = ConfirmRequest | ((now: N) => ConfirmRequest)
export type Confirm<N = unknown> = (question: Question<N>) => void

/**
 * The confirmation dialog, in its two forms: a plain "are you sure" for the
 * ordinary destructive act, and the same dialog with a phrase to type for the
 * resource kinds named in ConfirmRequest.phrase.
 *
 * It is an alert dialog (`Modal variant="alert"`): announced as one, with its
 * sentence as the description a screen reader reads after the title, and a
 * press outside it is not an answer — only Cancel, the cross or Escape put it
 * away. The keyboard lands on Cancel, the answer that loses nothing, unless
 * there is a phrase to type, when it lands in the phrase.
 *
 * Either way the server re-decides, so this is a usability guard against a
 * mis-click rather than the enforcement point.
 */
export function ConfirmDialog({
  request,
  onOpenChange,
  role = "dialog",
  question,
}: {
  request: ConfirmRequest | null
  /** Tells one question from the next where the title of one that is open may change. */
  question?: number
  onOpenChange: (open: boolean) => void
  role?: "dialog" | "alertdialog"
}) {
  if (!request) return null
  // Keyed on the phrase so a second dialog never opens pre-filled with what
  // was typed into the previous one — which would defeat the whole point.
  return (
    <ConfirmBody
      key={question ?? request.phrase ?? request.title}
      request={request}
      role={role}
      onOpenChange={onOpenChange}
    />
  )
}

function ConfirmBody({
  request: put,
  onOpenChange,
  role,
}: {
  request: ConfirmRequest
  onOpenChange: (open: boolean) => void
  role: "dialog" | "alertdialog"
}) {
  const [typed, setTyped] = useState("")
  // What was answered stays as it was while it is carried out: its own doing changes the reading.
  const [answered, setAnswered] = useState<ConfirmRequest>()
  const busy = answered !== undefined
  const request = answered ?? put
  const [startedAt, setStartedAt] = useState(0)
  const [progress, setProgress] = useState<OperationReading>({ label: "" })
  const cancel = useRef<HTMLButtonElement>(null)
  const matches = !request.phrase || typed === request.phrase
  // Not on what the page remembered from the last time it was open: whether
  // the thing is still there, and still the reader's to remove, is on its way.
  const { settled, unanswered } = usePicture(request.sendsNothing ? "nothing" : request.restsOn)
  // What it came to when it was read last.
  const [read, setRead] = useState(request.comesTo)
  const turned = !busy && request.comesTo !== read
  const ready = matches && settled && !turned && !request.held

  const run = async () => {
    if (!ready || busy) return
    setAnswered(request)
    setStartedAt(Date.now())
    setProgress({ label: request.workingLabel ?? `${request.title}…` })
    try {
      const result = await request.action(typed, (reading) =>
        setProgress((held) => ({ ...held, ...reading })),
      )
      if (result !== "reported") notify.success(`${request.title} completed`)
      onOpenChange(false)
      request.onDone?.()
    } catch (err) {
      confirmFailed(request.title, err)
    } finally {
      setAnswered(undefined)
    }
  }

  return (
    <Modal
      open
      onOpenChange={(open) => !busy && onOpenChange(open)}
      title={request.title}
      variant="alert"
      // Existing confirmations are named dialogs. An interrupt such as a
      // terminal file deletion keeps its alert announcement on the same frame.
      role={role}
      initialFocus={request.phrase ? "first" : cancel}
      progress={busy && { ...progress, startedAt }}
      footer={
        <>
          <Button
            ref={cancel}
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={busy}
          >
            Cancel
          </Button>
          {/*
            Destructive unless the request says otherwise, not only when a phrase is typed for. This
            dialog exists at all because the action behind it changes state in
            a way that is awkward to undo — most of them delete something — and
            once most deletions stopped asking for a phrase, keying the red
            button to the phrase meant "Delete row" and "Stop container" came
            up wearing the same blue as a Save. The typed ones stay louder by
            the phrase the reader has to type above, which is the difference
            that should carry.
          */}
          <Button
            variant={request.tone === "command" ? "default" : "destructive"}
            onClick={run}
            disabled={!ready || busy}
            pending={busy}
          >
            {request.confirmLabel ?? request.title}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {request.subject && <DialogSubject {...request.subject} />}

        <ModalDescription>{request.description}</ModalDescription>

        {unanswered && !busy && (
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
            <p role="status" className="min-w-0 flex-1 basis-60 text-hint text-warning">
              The server has not answered since this page was opened. You can confirm once it does.
            </p>
            <AskAgain size="sm" />
          </div>
        )}

        {turned && (
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
            <p role="status" className="min-w-0 flex-1 basis-60 text-hint text-warning">
              This is not what was asked at first: it changed on the server. Read it again before
              you confirm.
            </p>
            <Button size="sm" variant="outline" onClick={() => setRead(request.comesTo)}>
              I have read it
            </Button>
          </div>
        )}

        {request.phrase && (
          // A field like every other in the product (§7), where it had been the
          // last form still built from a bare label at a fourth size. The mark
          // at its end answers the typing — the phrase is right, the button
          // below is live — before the reader looks down to find out.
          <Field
            htmlFor="confirm-phrase"
            label={
              <>
                Type <code className="font-mono text-foreground">{request.phrase}</code> to confirm
              </>
            }
          >
            <InputGroup>
              <InputGroupInput
                id="confirm-phrase"
                autoFocus
                autoComplete="off"
                spellCheck={false}
                value={typed}
                onChange={(e) => setTyped(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && run()}
                className="font-id"
                placeholder="Type the phrase above"
              />
              {matches && (
                <InputGroupAddon align="inline-end">
                  <Check aria-hidden className="text-success" />
                </InputGroupAddon>
              )}
            </InputGroup>
          </Field>
        )}
      </div>
    </Modal>
  )
}

/**
 * The toast a confirmed action that failed raises: what failed, and the
 * error's own words under it. `notify.error` unwraps the error, so one an
 * action throws itself reads as its message, as an `ApiError` always did,
 * rather than as `String(err)`'s "Error: …".
 */
export function confirmFailed(title: string, err: unknown) {
  return notify.error(`${title} failed`, err)
}

/**
 * Drives a single ConfirmDialog from anywhere in a page. `restsOn` is what its confirmations are
 * decided on, unless one says so itself (`ConfirmRequest.restsOn`).
 * A part of a page that is handed its list's `refresh` names the list with it:
 * `useConfirm({ refresh: onChanged })`. `now` is the reading as it is drawn at present, for the
 * questions whose words come from it: `confirm((now) => ({ … }))`.
 */
export function useConfirm<N = undefined>(restsOn?: RestsOn, now?: N) {
  const [asked, setAsked] = useState<{ question: Question<N>; nth: number } | null>(null)
  const confirm = useCallback<Confirm<N>>(
    (question) => setAsked((last) => ({ question, nth: (last?.nth ?? 0) + 1 })),
    [],
  )
  const put = (question: Question<N>) =>
    typeof question === "function" ? question(now as N) : question
  const dialog = (
    <ConfirmDialog
      question={asked?.nth}
      request={asked && { restsOn, ...put(asked.question) }}
      onOpenChange={(o) => !o && setAsked(null)}
    />
  )
  return { confirm, dialog }
}
