"use client"

import { Activity, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { useRouter } from "next/navigation"
import { ArrowLeft, ArrowRight, Cross, Sparkles } from "@/components/icons"
import { inertOthers } from "@/hooks/use-fullscreen"
import { usePhoneOverlay } from "@/hooks/use-phone-overlay"
import { IconAction } from "@/components/icon-action"
import { Button } from "@/components/ui/button"
import { TextShimmer } from "@/components/ui/text-shimmer"
import { AssistantMark } from "@/components/assistant/mark"
import { AssistantOff } from "@/components/assistant/off"
import { AgentChat } from "@/components/assistant/agent/chat"
import { SETUP_QUESTION, agentStatus } from "@/components/assistant/agent/model"
import {
  agentBusy,
  askAgentFirst,
  holdAgentTurns,
  useAgentSession,
  type AgentScope,
} from "@/components/assistant/agent/sessions"
import { assistantProduct, useAssistantSettings } from "@/components/assistant/settings"
import type { ConfigureFlow } from "@/components/deploy/new-project/draft"

/**
 * Why the chat's first turn waits: the page saving the plan it starts from. The
 * page keeps what the person types meanwhile as it does while the assistant works.
 */
export const PREPARE = "draft-prepare"

/** The conversation about a draft, which the page holds Deploy back for while it works. */
export function draftScope(flow: ConfigureFlow): AgentScope {
  return { kind: "draft", draftId: flow.draft.id, name: flow.name || flow.sourceLabel }
}

type SetupProps = {
  flow: ConfigureFlow
  takeover: boolean
  onClose: () => void
  /** Saves what the page holds, so the assistant starts from what the person sees. */
  onPrepare: () => Promise<void>
  onReview: () => void
}

/** Keep an unsent question with its draft when the person checks the form.
 * Until they choose the assistant, do not create a conversation at all. */
export function SetupAssistant({ open, ...props }: SetupProps & { open: boolean }) {
  const [started, setStarted] = useState(open)
  if (!started && open) setStarted(true)
  if (!started) return null
  return (
    <Activity mode={open ? "visible" : "hidden"}>
      <SetupConversation {...props} />
    </Activity>
  )
}

/** The same conversation lives beside the form on a wide window and
 * takes its place on a phone. The assistant can edit the draft, but
 * only the form can deploy it. */
function SetupConversation({ flow, takeover, onClose, onPrepare, onReview }: SetupProps) {
  const root = useRef<HTMLElement | null>(null)
  const back = useRef<HTMLButtonElement>(null)
  const surface = usePhoneOverlay(takeover, onClose)
  const bind = useCallback(
    (el: HTMLElement | null) => {
      root.current = el
      surface(el)
    },
    [surface],
  )
  useLayoutEffect(() => {
    const screen = root.current
    if (!takeover || !screen) return
    const opener = document.activeElement
    const restore = inertOthers(screen)
    if (!screen.contains(opener)) back.current?.focus({ preventScroll: true })
    return () => {
      restore()
      if (opener instanceof HTMLElement && opener.isConnected && !screen.contains(opener))
        opener.focus({ preventScroll: true })
    }
  }, [takeover])
  const router = useRouter()
  const settings = useAssistantSettings(true)
  const view = settings.data
  const scope = useMemo(() => draftScope(flow), [flow])
  const session = useAgentSession(scope)
  const busy = agentBusy(session)
  const status = agentStatus(session.transcript)
  const product = assistantProduct(view)

  // It begins on being handed the job, from the plan as it stands. The page's save
  // of that plan holds the chat's turn, so a question the person sends meanwhile
  // waits, and goes after the job's own question.
  // A panel closed and opened again before that question went has begun already:
  // its save is still out, or its question waits in the queue.
  const begun = useRef(false)
  useEffect(() => {
    if (begun.current || !view?.configured || session.transcript.turns.length > 0) return
    if (session.holds.includes(PREPARE)) return
    if (session.queue.some((one) => one.question === SETUP_QUESTION)) return
    begun.current = true
    holdAgentTurns(session, PREPARE, true)
    void onPrepare().finally(() => {
      askAgentFirst(session, SETUP_QUESTION)
      holdAgentTurns(session, PREPARE, false)
    })
  }, [view?.configured, session, onPrepare])

  return (
    <aside
      ref={bind}
      role={takeover ? "dialog" : undefined}
      aria-modal={takeover || undefined}
      aria-label="The assistant setting this up"
      data-slot="setup-assistant"
      data-phone-screen={takeover ? "task" : undefined}
      data-state={takeover ? "open" : undefined}
      onKeyDown={(event) => {
        if (
          !takeover ||
          event.key !== "Escape" ||
          event.defaultPrevented ||
          !event.currentTarget.contains(event.target as Node)
        )
          return
        event.preventDefault()
        onClose()
      }}
      className="flex min-h-0 min-w-0 flex-col overflow-hidden bg-background max-xl:fixed max-xl:inset-0 max-xl:z-overlay xl:col-start-1 xl:row-start-1 xl:rounded-xl xl:border xl:border-hairline"
    >
      <div className="flex shrink-0 items-center gap-2.5 border-b border-hairline bg-surface-header p-2.5 max-xl:py-1 max-xl:pl-1">
        <AssistantMark product={product} working={busy} size="sm" />
        <div className="min-w-0 flex-1">
          <p className="truncate text-body font-medium">Setting up {scope.name}</p>
          <p className="truncate text-hint text-muted-foreground">
            {status.tone === "working" ? (
              <TextShimmer className="max-w-full truncate align-bottom">{status.text}</TextShimmer>
            ) : (
              status.text
            )}
          </p>
        </div>
        <IconAction
          ref={back}
          data-screen-close={takeover ? "" : undefined}
          className="max-xl:order-first max-xl:size-11"
          label="Back to the form"
          onClick={onClose}
        >
          {takeover ? <ArrowLeft className="size-5" /> : <Cross />}
        </IconAction>
      </div>
      {view && !view.configured ? (
        <AssistantOff
          className="m-auto"
          settings={view}
          onSetUp={() => router.push("/assistant")}
          what="it can choose the settings for you."
        />
      ) : (
        <AgentChat
          key={session.key}
          compact
          session={session}
          settings={view}
          title={`Set up ${scope.name}`}
          description="It reads what the dashboard found in the source and chooses the settings. Nothing runs until you press Deploy."
          placeholder="Tell it what you want…"
          sends="what the dashboard read of the source"
        />
      )}
      {!busy && status.tone === "done" && (
        <div className="shrink-0 border-t border-hairline p-2.5">
          <Button
            className="w-full animate-rise"
            onClick={() => {
              if (takeover) onClose()
              onReview()
            }}
          >
            Review and deploy
            <ArrowRight />
          </Button>
        </div>
      )}
    </aside>
  )
}

/** The way to hand it over: at the head of the plan, and on the screen that chooses a source. */
export function SetupAssistantOffer({ onClick }: { onClick: () => void }) {
  const settings = useAssistantSettings(true)
  const view = settings.data
  if (!view?.configured || !view.tools) return null
  return (
    <button
      type="button"
      data-slot="setup-assistant-offer"
      onClick={onClick}
      className="mb-3 flex w-full min-w-0 items-center gap-2.5 rounded-lg px-2 py-1.5 text-left focus-ring-inset transition-colors hover:bg-row-hover"
    >
      <AssistantMark product={assistantProduct(view)} size="sm" />
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-1.5 text-body font-medium">
          <Sparkles aria-hidden className="size-3.5 text-signal" />
          Let the assistant set this up
        </span>
      </span>
    </button>
  )
}
