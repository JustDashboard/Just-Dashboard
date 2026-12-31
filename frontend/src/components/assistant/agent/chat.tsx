"use client"

import { useEffect, useMemo, useRef, useState } from "react"
import Link from "@/components/link"
import { AnimatePresence, MotionConfig, motion, useIsPresent } from "@/lib/motion-library"
import { useReducedMotion } from "@/components/shell/motion-pause"
import { ChevronRight, CornerUpLeft, Plus, Sparkles } from "@/components/icons"
import {
  assistantDestination,
  assistantProduct,
  type AssistantMode,
  type AssistantSettings,
} from "@/components/assistant/settings"
import { AssistantMark } from "@/components/assistant/mark"
import { ModelPicker } from "@/components/assistant/model-picker"
import { Conversation } from "@/components/assistant/elements/conversation"
import { PromptInput, type PromptHandle } from "@/components/assistant/elements/prompt"
import { Suggestion } from "@/components/assistant/elements/suggestion"
import { ModeMenu } from "@/components/assistant/agent/mode-menu"
import {
  AgentTerminalContext,
  ApprovalCard,
  LinkCard,
  StepRow,
} from "@/components/assistant/agent/step"
import {
  answering,
  latestTerminal,
  pendingSteps,
  usageLine,
  type AgentAbout,
  type AgentAttachment,
  type AgentImage,
  type AgentPart,
  type AgentStep,
  type AgentTurn,
} from "@/components/assistant/agent/model"
import {
  agentBusy,
  agentChatId,
  agentModelChanged,
  agentPasswordTyped,
  agentQueueHeld,
  agentWorking,
  askAgent,
  decideAgent,
  editQueued,
  newAgentChat,
  openAgentChat,
  removeQueued,
  setAgentMode,
  stopAgent,
  takeOverAgent,
  takeReturned,
  type AgentQueued,
  type AgentSession,
} from "@/components/assistant/agent/sessions"
import { FormNote } from "@/components/form"
import { ImageLightbox, type LightboxImage } from "@/components/image-lightbox"
import type { PastedImage } from "@/components/assistant/agent/images"
import { Markdown } from "@/components/markdown"
import { Well } from "@/components/panel"
import { Notice } from "@/components/state"
import { Tag } from "@/components/tag"
import { Button } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { Skeleton } from "@/components/ui/skeleton"
import { TextShimmer } from "@/components/ui/text-shimmer"
import { Toggle } from "@/components/ui/toggle"
import { post } from "@/lib/api"
import { cn } from "@/lib/utils"
import type { Icon } from "@/components/icons"

/**
 * The images a question was asked with, each a thumbnail that opens large: the
 * image whole when this tab sent it or the server keeps it, else the thumbnail.
 */
function QuestionImages({ images }: { images: AgentImage[] }) {
  const [open, setOpen] = useState<number>()
  const shown = useMemo(
    () =>
      images.map((image, at): LightboxImage => ({
        src: image.full ?? image.thumb,
        placeholder: image.thumb,
        width: image.width,
        height: image.height,
        alt: images.length > 1 ? `Image ${at + 1} of the question` : "The question's image",
        download: `pasted-image-${at + 1}${extensionOf(image.full ?? image.thumb)}`,
      })),
    [images],
  )
  return (
    <>
      <ul data-slot="agent-question-images" className="flex flex-wrap justify-end gap-2">
        {images.map((image, at) => (
          <li key={at}>
            <button
              type="button"
              aria-label={`Open image ${at + 1} of the question`}
              data-slot="agent-question-image"
              className="block cursor-zoom-in overflow-hidden rounded-md border border-hairline focus-ring"
              onClick={() => setOpen(at)}
            >
              {/* eslint-disable-next-line @next/next/no-img-element -- a thumbnail as a data address: nothing for Next to optimise */}
              <img
                src={image.thumb}
                alt=""
                className="block max-h-40 max-w-56 object-contain transition-[filter] duration-150 hover:brightness-90"
              />
            </button>
          </li>
        ))}
      </ul>
      <ImageLightbox images={shown} at={open} onAt={setOpen} onClose={() => setOpen(undefined)} />
    </>
  )
}

/** The file extension an image's address says it is, for saving it. */
function extensionOf(src: string) {
  const type = /^data:image\/(png|jpeg|gif|webp);/.exec(src)?.[1]
  return type ? `.${type === "jpeg" ? "jpg" : type}` : ""
}

export interface AgentSuggestion {
  label: string
  question: string
  product?: string
  icon?: Icon
  /** What goes with the question, as the box's own attachments would send it. */
  attached?: AgentAttachment[]
}

/**
 * Something on the page a question can carry, offered beside the box as a toggle
 * the person presses: the statement in the editor, its last result. Nothing goes
 * unless it is pressed, and `rows` marks what holds somebody's data, which the
 * line under the box then says in amber.
 */
export interface AgentAttachable extends AgentAttachment {
  id: string
  /** A result: how many of its rows go. */
  rows?: number
  /** The toggle's own name, for a reader that cannot see its word. */
  description: string
}

/**
 * A fenced block of an answer drawn as something to act on — a statement the SQL
 * editor opens in a tab — or `null` for the plain well. `finished` is the answer
 * having ended: a block still arriving may not be whole, so its verbs wait.
 */
export type AgentCodeBlock = (
  block: { lang: string; v: string },
  answer: { finished: boolean; question: string },
) => React.ReactNode | null | undefined

const EASE = [0.16, 1, 0.3, 1] as const

/**
 * The conversation: what was asked, what it did as it did it, what it is waiting on,
 * and the box to ask in. The same for a deployment's page, the server's and a new
 * deployment's setup; only what it is about differs, and every place that adds the
 * assistant later draws this.
 *
 * Only the column of messages scrolls; the box sits under it. Everything that moves
 * here moves for a reason a person can name — an answer arriving, a step ending, a
 * call waiting on them — and fast, and not at all for a reader who asked for less
 * motion (`MotionConfig` hands that to every motion below it; CSS has its own rule).
 */
export function AgentChat({
  session,
  settings,
  title,
  description,
  placeholder,
  suggestions = [],
  compact,
  sends,
  onNew,
  attachable = [],
  codeBlock,
}: {
  session: AgentSession
  settings: AssistantSettings | undefined
  /** Said on an empty conversation. */
  title: string
  /**
   * A line under the title, where the suggestions do not already say what it
   * can do. The server-wide chat passes none: its chips are the answer.
   */
  description?: string
  placeholder: string
  suggestions?: AgentSuggestion[]
  /** A narrow column beside a form, rather than a page. */
  compact?: boolean
  /** What goes with a question, in the line under the box. */
  sends: string
  /** A new chat, where the page has more to do for one than the store. */
  onNew?: () => void
  /** What of the page a question may carry, each by the person's press. */
  attachable?: AgentAttachable[]
  codeBlock?: AgentCodeBlock
}) {
  const { transcript } = session
  const busy = agentBusy(session)
  const product = assistantProduct(settings)
  const mode: AssistantMode = session.mode ?? settings?.defaultMode ?? "changes"
  const last = transcript.turns.at(-1)
  const waiting = pendingSteps(transcript)
  // The attachments pressed, by id; one the page no longer offers is not sent.
  const [chosen, setChosen] = useState<string[]>([])
  const carried = attachable.filter((one) => chosen.includes(one.id))
  const rows = carried.reduce((sum, one) => sum + (one.rows ?? 0), 0)
  const ask = (question: string, images: PastedImage[] = []) => {
    askAgent(
      session,
      question,
      images,
      carried.map(({ label, text }) => ({ label, text })),
      carried.map((one) => one.id),
    )
    // Rows go with the one question they were pressed for; the statement stays on.
    setChosen((held) => held.filter((id) => !attachable.find((one) => one.id === id)?.rows))
  }
  const suggest = (suggestion: AgentSuggestion) =>
    askAgent(session, suggestion.question, [], suggestion.attached)
  // What a command in the chat's terminal asks the person: the newest call that
  // left it waiting, and the way to type into it. A password typed while the
  // assistant has stopped working is the person's go-ahead, so it carries on.
  const terminalStep = latestTerminal(transcript)?.call.id
  const terminal = useMemo(
    () => ({
      latest: terminalStep,
      type: async (text: string) => {
        await post(`/assistant/chats/${encodeURIComponent(agentChatId(session))}/terminal`, {
          text,
        })
        agentPasswordTyped(session)
      },
    }),
    [terminalStep, session],
  )
  // A waiting question taken back, or every one an answer that stopped handed
  // back, goes into the box with what was pressed for it.
  const prompt = useRef<PromptHandle>(null)
  const { returned } = session
  useEffect(() => {
    if (returned.length === 0 || !prompt.current) return
    const back = takeReturned(session)
    prompt.current.put(
      back
        .map((one) => one.question)
        .filter(Boolean)
        .join("\n\n"),
      back.flatMap((one) => one.images),
    )
    // What was pressed for it, and what the page sent with it that it still offers
    // (the error a failed statement's Ask carried), so it goes again as it was.
    const pressed = back.flatMap((one) => one.pressed)
    const carried = back.flatMap((one) => one.attached.map((attachment) => attachment.label))
    setChosen((held) => [
      ...held,
      ...attachable
        .filter(
          (one) =>
            (pressed.includes(one.id) || carried.includes(one.label)) && !held.includes(one.id),
        )
        .map((one) => one.id),
    ])
  }, [returned, session, attachable])
  const queueHeld = session.queue.length > 0 ? agentQueueHeld(session) : undefined
  const column = cn(!compact && "mx-auto w-full max-w-3xl")
  return (
    <MotionConfig reducedMotion="user">
      <AgentTerminalContext.Provider value={terminal}>
        <div data-slot="agent-chat" className="flex min-h-0 flex-1 flex-col">
          {session.loading ? (
            <ChatLoading className={column} />
          ) : session.loadError ? (
            <div className={cn("flex-1 p-4", column)}>
              <Notice tone="danger" title="This chat could not be read">
                <p>{session.loadError}</p>
                <Button
                  size="xs"
                  variant="outline"
                  className="mt-2"
                  onClick={() => void openAgentChat(session.scope, agentChatId(session))}
                >
                  Try again
                </Button>
              </Notice>
            </div>
          ) : (
            <Conversation
              label="Conversation with the assistant"
              busy={agentWorking(session)}
              contentClassName={cn(compact ? "gap-5 p-3" : "px-4 pt-6 pb-6", column)}
            >
              {transcript.about && <AboutChip about={transcript.about} />}
              {transcript.turns.length === 0 && (
                <Empty
                  product={product}
                  title={title}
                  description={description}
                  suggestions={suggestions}
                  compact={compact}
                  onAsk={suggest}
                />
              )}
              {transcript.turns.map((turn) => (
                <TurnView
                  key={turn.id}
                  turn={turn}
                  product={product}
                  current={turn === last}
                  elsewhere={session.elsewhere && turn === last}
                  codeBlock={codeBlock}
                  onDecide={(id, allow) => decideAgent(session, id, allow)}
                />
              ))}
              {session.queue.length > 0 && (
                <QueuedList
                  queue={session.queue}
                  onEdit={(id) => editQueued(session, id)}
                  onRemove={(id) => removeQueued(session, id)}
                />
              )}
            </Conversation>
          )}
          <div className={cn("@container/composer shrink-0", column)}>
            <AnimatePresence initial={false}>
              {transcript.tools === false && (
                <Reveal key="tools">
                  <div className="px-3 pb-2">
                    <FormNote tone="warning">
                      This model is set up without tools, so it can only answer from what the page
                      shows. Turn tools on in its settings, or switch to a provider that has them.
                    </FormNote>
                  </div>
                </Reveal>
              )}
              {!session.flight && (session.elsewhere || session.held) && (
                <Reveal key="elsewhere">
                  <ChatBar
                    slot="agent-elsewhere"
                    live
                    text={
                      session.owed === "takeOver"
                        ? "Taking it over once the page has saved your changes."
                        : "This chat is running in another tab."
                    }
                    action="Take over"
                    onAction={() => takeOverAgent(session)}
                  />
                </Reveal>
              )}
              {!session.flight && !session.elsewhere && session.moved && (
                <Reveal key="moved">
                  <ChatBar
                    slot="agent-moved"
                    text="Continued somewhere else."
                    action="Open it here"
                    onAction={() => void openAgentChat(session.scope, agentChatId(session))}
                  />
                </Reveal>
              )}
            </AnimatePresence>
            {attachable.length > 0 && (
              <div
                data-slot="agent-attach"
                role="group"
                aria-label="What goes with the question"
                className="flex min-w-0 flex-wrap items-center gap-1.5 px-3 pb-1.5"
              >
                {attachable.map((one) => (
                  <Toggle
                    key={one.id}
                    size="sm"
                    variant="outline"
                    pressed={chosen.includes(one.id)}
                    onPressedChange={(on) =>
                      setChosen((held) =>
                        on ? [...held, one.id] : held.filter((id) => id !== one.id),
                      )
                    }
                    aria-label={one.description}
                    className="px-2 text-xs data-[state=off]:text-muted-foreground pointer-fine:h-7"
                  >
                    {one.label.charAt(0).toUpperCase() + one.label.slice(1)}
                  </Toggle>
                ))}
              </div>
            )}
            <PromptInput
              ref={prompt}
              busy={busy}
              // A chat still being read back has no conversation to carry on yet.
              disabled={session.loading}
              label="Ask the assistant"
              placeholder={placeholder}
              acceptImages
              imagesNote={
                <FormNote>
                  Images are sent as they are: masking reads text, so a secret in a screenshot
                  reaches the model.
                </FormNote>
              }
              rows={compact ? 1 : 2}
              note={
                queueHeld === "page" ? (
                  <FormNote>What waits is asked once the page has saved your changes.</FormNote>
                ) : queueHeld === "allow" ? (
                  <FormNote>What waits is asked once you answer what it is waiting on.</FormNote>
                ) : queueHeld === "password" ? (
                  <FormNote>What waits is asked once you type the password it asks for.</FormNote>
                ) : (
                  waiting.length > 0 &&
                  !session.held && (
                    <FormNote>Asking something else declines what it is waiting on.</FormNote>
                  )
                )
              }
              toolbar={
                <>
                  <ModelPicker settings={settings} onChanged={agentModelChanged} />
                  <ModeMenu mode={mode} onChange={(next) => setAgentMode(session, next)} />
                  {transcript.turns.length > 0 && (
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      aria-label="New chat"
                      onClick={onNew ?? (() => newAgentChat(session.scope))}
                      className="text-muted-foreground pointer-coarse:min-w-10"
                    >
                      <Plus />
                      <span className="@max-sm/prompt-tools:hidden">New</span>
                    </Button>
                  )}
                </>
              }
              onAsk={ask}
              onStop={() => stopAgent(session)}
              className="pb-2 @max-sm/composer:px-0"
            />
            <p
              data-slot="agent-sends"
              className={cn(
                "px-4 pb-2 text-micro text-pretty transition-colors duration-300",
                rows > 0 ? "text-warning" : "text-muted-foreground",
              )}
            >
              {rows > 0
                ? `Sends ${assistantDestination(settings)} your question with ${rows.toLocaleString("en-US")} ${rows === 1 ? "row" : "rows"} of the result, ${sends}, with secret values masked.`
                : `Sends ${assistantDestination(settings)} your question, ${sends}, with secret values masked.`}
            </p>
          </div>
        </div>
      </AgentTerminalContext.Provider>
    </MotionConfig>
  )
}

/**
 * The questions sent while it answered, under the answer, each waiting its turn on
 * one line of one height: the word, the question cut to the line, what goes with
 * it in words, and Edit (back into the box) or Remove. Nothing opens under a row.
 */
function QueuedList({
  queue,
  onEdit,
  onRemove,
}: {
  queue: AgentQueued[]
  onEdit: (id: string) => void
  onRemove: (id: string) => void
}) {
  return (
    <ol
      data-slot="agent-queue"
      aria-label="Waiting to be asked"
      className="ml-auto flex w-full max-w-[85%] min-w-0 flex-col gap-1.5"
    >
      {queue.map((one) => {
        const withIt = [
          one.images.length > 0 &&
            (one.images.length === 1 ? "an image" : `${one.images.length} images`),
          ...one.attached.map((attachment) => attachment.label),
        ].filter(Boolean)
        return (
          <li
            key={one.id}
            data-slot="agent-queued"
            className="flex h-9 min-w-0 animate-rise items-center gap-2 rounded-xl border border-dashed border-hairline pr-1 pl-3"
          >
            <span className="shrink-0 text-hint text-muted-foreground">Waiting</span>
            <span className="min-w-0 flex-1 truncate text-body">
              {one.question || "An image"}
              {withIt.length > 0 && (
                <span className="text-hint text-muted-foreground"> · with {withIt.join(", ")}</span>
              )}
            </span>
            <Button
              type="button"
              size="xs"
              variant="ghost"
              aria-label={`Edit the waiting question: ${one.question || "an image"}`}
              onClick={() => onEdit(one.id)}
            >
              Edit
            </Button>
            <Button
              type="button"
              size="xs"
              variant="ghost"
              className="text-muted-foreground"
              aria-label={`Remove the waiting question: ${one.question || "an image"}`}
              onClick={() => onRemove(one.id)}
            >
              Remove
            </Button>
          </li>
        )
      })}
    </ol>
  )
}

/** Height and opacity together, for a line that joins the foot of the column. */
function Reveal({ children }: { children: React.ReactNode }) {
  // `MotionConfig` stills transforms, not heights; a reader who asked for less motion
  // gets the line at once.
  const reduced = useReducedMotion()
  return (
    <motion.div
      initial={{ opacity: 0, height: 0 }}
      animate={{ opacity: 1, height: "auto" }}
      exit={{ opacity: 0, height: 0 }}
      transition={{ duration: reduced ? 0 : 0.2, ease: EASE }}
      className="overflow-hidden"
    >
      {children}
    </motion.div>
  )
}

/**
 * A calm line over the box about the chat itself — answering in another tab, or
 * carried on in one — with the one thing to do about it.
 */
function ChatBar({
  slot,
  text,
  action,
  live,
  onAction,
}: {
  slot: string
  text: string
  action: string
  live?: boolean
  onAction: () => void
}) {
  return (
    <div className="px-3 pb-2">
      <div
        data-slot={slot}
        role="status"
        className="flex min-w-0 items-center gap-2.5 rounded-lg border border-hairline bg-surface-header py-1.5 pr-1.5 pl-3"
      >
        {live ? (
          <span aria-hidden className="relative flex size-2 shrink-0">
            <span className="absolute inset-0 animate-breathe rounded-full bg-signal" />
            <span className="relative size-2 rounded-full bg-signal" />
          </span>
        ) : (
          <span aria-hidden className="size-2 shrink-0 rounded-full bg-muted-foreground" />
        )}
        <p className="min-w-0 flex-1 truncate text-body">{text}</p>
        <Button size="xs" variant="outline" onClick={onAction}>
          {action}
        </Button>
      </div>
    </div>
  )
}

/**
 * The page a chat was begun from, at the head of the conversation: what the person
 * was looking at when they pressed Ask, and the way back to it.
 */
function AboutChip({ about }: { about: AgentAbout }) {
  return (
    <Link
      href={about.path}
      data-slot="agent-about"
      className="mx-auto flex w-fit max-w-full min-w-0 shrink-0 items-center gap-1.5 rounded-md border border-hairline bg-surface-header px-2.5 py-1 text-hint text-muted-foreground focus-ring transition-colors hover:text-foreground"
    >
      <CornerUpLeft aria-hidden className="size-3.5 shrink-0" />
      <span className="min-w-0 truncate">
        About <span className="font-medium text-foreground">{about.title}</span>
      </span>
    </Link>
  )
}

/** The empty chat: who answers, what it can do, and questions one press from asked. */
function Empty({
  product,
  title,
  description,
  suggestions,
  compact,
  onAsk,
}: {
  product: string
  title: string
  description?: string
  suggestions: AgentSuggestion[]
  compact?: boolean
  onAsk: (suggestion: AgentSuggestion) => void
}) {
  return (
    <motion.div
      data-slot="agent-empty"
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.22, ease: EASE }}
      className={cn(
        "my-auto flex flex-col items-center gap-3 text-center",
        compact ? "py-4" : "py-6",
      )}
    >
      <AssistantMark product={product} size="md" />
      <div className="space-y-1">
        <h2 className="text-lg font-semibold tracking-tight">{title}</h2>
        {description && (
          <p className="mx-auto max-w-md text-body leading-relaxed text-muted-foreground">
            {description}
          </p>
        )}
      </div>
      {suggestions.length > 0 && (
        <div className="flex max-w-2xl flex-wrap justify-center gap-2 pt-2">
          {suggestions.map((suggestion, index) => (
            <Suggestion
              key={suggestion.label}
              label={suggestion.label}
              question={suggestion.question}
              product={suggestion.product}
              icon={suggestion.icon}
              index={index}
              onAsk={() => onAsk(suggestion)}
            />
          ))}
        </div>
      )}
    </motion.div>
  )
}

/** A chat being read back: the shape of a question and an answer, where they will be. */
function ChatLoading({ className }: { className?: string }) {
  return (
    <div
      aria-busy
      aria-label="Reading the chat"
      data-slot="agent-chat-loading"
      className={cn("min-h-0 flex-1 space-y-6 overflow-hidden px-4 pt-6", className)}
    >
      {[0, 1].map((at) => (
        <div key={at} className="space-y-3">
          <Skeleton className="ml-auto h-9 w-2/5 rounded-xl" />
          <div className="flex gap-3">
            <Skeleton className="size-7 shrink-0 rounded-lg" />
            <div className="flex-1 space-y-2 pt-1">
              <Skeleton className="h-3 w-4/5" />
              <Skeleton className="h-3 w-3/5" />
              <Skeleton className="h-3 w-2/3" />
            </div>
          </div>
        </div>
      ))}
    </div>
  )
}

/** The parts of an answer, with the steps next to each other drawn as one list. */
type Group =
  | { kind: "text"; text: string; last: boolean }
  | { kind: "steps"; steps: AgentStep[] }
  | { kind: "waiting"; steps: AgentStep[] }
  | { kind: "link"; part: Extract<AgentPart, { kind: "link" }> }

/** Looking a route up is said in a word; describing one is not worth a row at all. */
const drawn = (step: AgentStep) =>
  step.call.kind !== "free" || step.call.tool === "find_routes" || step.state === "failed"

function groupsOf(parts: AgentPart[]): Group[] {
  const out: Group[] = []
  for (const [at, part] of parts.entries()) {
    if (part.kind === "text") {
      out.push({ kind: "text", text: part.text, last: at === parts.length - 1 })
    } else if (part.kind === "link") {
      out.push({ kind: "link", part })
    } else if (drawn(part)) {
      const kind = part.state === "waiting" ? "waiting" : "steps"
      const held = out.at(-1)
      if (held?.kind === kind) held.steps.push(part)
      else out.push({ kind, steps: [part] })
    }
  }
  return out
}

function TurnView({
  turn,
  product,
  current,
  elsewhere,
  codeBlock,
  onDecide,
}: {
  turn: AgentTurn
  product?: string
  current: boolean
  /** Being answered in another tab, and followed here. */
  elsewhere: boolean
  codeBlock?: AgentCodeBlock
  onDecide: (id: string | "all", allow: boolean) => void
}) {
  const working = answering(turn)
  const groups = useMemo(() => groupsOf(turn.parts), [turn.parts])
  const usage = working ? undefined : usageLine(turn)
  // A call under way says so on its own row, so the line below is for between them.
  const running = turn.parts.some((part) => part.kind === "step" && part.state === "running")
  return (
    <motion.div
      className="space-y-3"
      data-turn={turn.phase}
      initial={turn.replayed ? false : { opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.22, ease: EASE }}
    >
      {turn.fresh && (
        <p className="border-y border-hairline py-1.5 text-center text-hint text-muted-foreground">
          {turn.fresh}
        </p>
      )}
      <div
        data-slot="agent-question"
        className="ml-auto w-fit max-w-[85%] space-y-2 rounded-xl bg-surface-header px-3.5 py-2.5"
      >
        {turn.images && turn.images.length > 0 && <QuestionImages images={turn.images} />}
        {turn.question && (
          <p className="text-body break-words whitespace-pre-wrap">{turn.question}</p>
        )}
        {turn.attached && turn.attached.length > 0 && (
          <p
            data-slot="agent-question-attached"
            aria-label="Attached"
            className="flex flex-wrap justify-end gap-x-2 gap-y-0.5"
          >
            {turn.attached.map((label) => (
              <Tag key={label}>{label}</Tag>
            ))}
          </p>
        )}
      </div>
      <div className="flex min-w-0 gap-3">
        <AssistantMark
          product={product}
          working={working}
          size="sm"
          className="mt-0.5 self-start max-sm:hidden"
        />
        <div className="min-w-0 flex-1 space-y-3">
          {groups.map((group, at) => {
            switch (group.kind) {
              case "text":
                return (
                  <Markdown
                    key={at}
                    className={cn(working && group.last && "agent-streaming")}
                    source={group.text}
                    code={(block) =>
                      codeBlock?.(block, { finished: !working, question: turn.question }) ?? (
                        <Well
                          className="max-h-96 p-2.5 text-hint whitespace-pre"
                          aria-label={block.lang}
                        >
                          {block.v}
                        </Well>
                      )
                    }
                  />
                )
              case "steps":
                return (
                  <StepGroup
                    key={at}
                    steps={group.steps}
                    working={working}
                    replayed={turn.replayed}
                  />
                )
              case "waiting":
                return (
                  <ApprovalCard
                    key={at}
                    steps={group.steps}
                    active={current && turn.phase === "asking"}
                    paused={turn.paused}
                    onDecide={onDecide}
                  />
                )
              case "link":
                return <LinkCard key={at} link={group.part.link} />
            }
          })}
          <AnimatePresence initial={false}>
            {working && turn.phase !== "writing" && !running && (
              <Thinking
                key="thinking"
                label={elsewhere ? "Answering in another tab…" : undefined}
              />
            )}
          </AnimatePresence>
          {turn.phase === "stopped" && (
            <p className="text-hint text-muted-foreground">
              Stopped. What it had already done stays done.
            </p>
          )}
          {turn.phase === "held" && (
            <p className="text-hint text-muted-foreground">
              Not sent: this chat is answering in another tab.
            </p>
          )}
          {turn.phase === "moved" && (
            <p className="text-hint text-muted-foreground">
              Continued somewhere else. What it had already done stays done.
            </p>
          )}
          {turn.phase === "failed" && (
            <Notice tone="danger" title="No answer">
              {turn.error ?? "The assistant did not answer."}
            </Notice>
          )}
          {turn.phase === "asking" && turn.error && (
            <Notice tone="danger" title="That answer did not go through">
              {turn.error} Nothing above has run, so you can answer again.
            </Notice>
          )}
          {turn.phase === "refused" && (
            <Notice tone="warning" title="The model declined to answer this">
              Put the question another way. Nothing of this turn is kept.
            </Notice>
          )}
          {turn.phase === "cut" && (
            <p className="text-hint text-muted-foreground">
              The answer reached its length limit and was cut off.
            </p>
          )}
          {usage && (
            <motion.p
              initial={turn.replayed ? false : { opacity: 0 }}
              animate={{ opacity: 1 }}
              transition={{ duration: 0.3 }}
              className="numeric text-micro text-muted-foreground"
            >
              {usage}
            </motion.p>
          )}
        </div>
      </div>
    </motion.div>
  )
}

/** A run of steps longer than this folds to one line once the answer is over. */
const FOLD_AT = 4

/**
 * Steps next to each other, as one list. A long run read back from a finished
 * answer folds to a line that says how many, opened to its height on a press; a
 * run arriving stays open, so nothing it is doing is hidden while it does it.
 */
function StepGroup({
  steps,
  working,
  replayed,
}: {
  steps: AgentStep[]
  working: boolean
  replayed?: boolean
}) {
  const foldable = steps.length > FOLD_AT
  const [open, setOpen] = useState(working || !foldable)
  const list = (
    <ol data-slot="agent-steps" className="space-y-0.5 p-1">
      {steps.map((step) => (
        <StepRow key={step.call.id} step={step} replayed={replayed} />
      ))}
    </ol>
  )
  if (!foldable) {
    return <div className="rounded-xl border border-hairline bg-card">{list}</div>
  }
  const changed = steps.filter((step) => step.change).length
  return (
    <Collapsible
      open={open}
      onOpenChange={setOpen}
      className="rounded-xl border border-hairline bg-card"
    >
      <CollapsibleTrigger
        data-slot="agent-steps-fold"
        className="group flex h-9 w-full min-w-0 items-center gap-2 rounded-xl px-3 text-left text-hint text-muted-foreground focus-ring transition-colors hover:bg-row-hover"
      >
        <ChevronRight
          aria-hidden
          className="size-3.5 shrink-0 transition-transform duration-200 group-data-[state=open]:rotate-90"
        />
        <span className="numeric">
          {steps.length} steps{changed > 0 ? ` · ${changed} changed` : ""}
        </span>
      </CollapsibleTrigger>
      <CollapsibleContent className="overflow-hidden data-[state=closed]:animate-collapsible-up data-[state=open]:animate-collapsible-down">
        <div className="border-t border-hairline">{list}</div>
      </CollapsibleContent>
    </Collapsible>
  )
}

/**
 * AI Elements' `reasoning`, for a model that does not stream its thinking: the word
 * lit while it thinks, and how long it has been at it, counted from the first second.
 */
function Thinking({ label = "Thinking…" }: { label?: string }) {
  // While it fades out it is no longer the chat's status: a line leaving after an
  // answer ended is neither announced nor found as the one that is thinking now.
  const present = useIsPresent()
  const [seconds, setSeconds] = useState(0)
  useEffect(() => {
    const started = Date.now()
    const timer = window.setInterval(
      () => setSeconds(Math.floor((Date.now() - started) / 1000)),
      1000,
    )
    return () => window.clearInterval(timer)
  }, [])
  return (
    <motion.p
      role={present ? "status" : undefined}
      data-slot={present ? "agent-thinking" : undefined}
      aria-hidden={present ? undefined : true}
      className="flex items-center gap-2 text-body"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.18 }}
    >
      <Sparkles aria-hidden className="size-3.5 text-signal" />
      <TextShimmer>{label}</TextShimmer>
      {seconds >= 1 && (
        <span className="numeric text-hint text-muted-foreground tabular-nums">{seconds}s</span>
      )}
    </motion.p>
  )
}
