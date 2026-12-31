"use client"

import { useMemo, useState } from "react"
import { MotionConfig } from "@/lib/motion-library"
import { ChatBubble, Logs, SettingsGear, Sparkles } from "@/components/icons"
import { cn } from "@/lib/utils"
import { PaneBar } from "@/components/phone-panes"
import { ProductGlyph } from "@/components/product-logo"
import { TextShimmer } from "@/components/ui/text-shimmer"
import { AssistantMark } from "@/components/assistant/mark"
import { AgentChatList } from "@/components/assistant/agent/chat-list"
import { stepMark } from "@/components/assistant/agent/marks"
import {
  agentStatus,
  inputTokens,
  shownSteps,
  totalUsage,
  type AgentStep,
  type AgentTranscript,
  type AgentUsage,
} from "@/components/assistant/agent/model"
import { agentWorking, type AgentSession } from "@/components/assistant/agent/sessions"
import { PaneSection } from "@/components/panel"

export type AgentPane = "chat" | "chats" | "activity"

/**
 * A chat as a page: the conversation, and beside it a rail of the person's chats
 * and what this one has read. Nothing is boxed: the
 * conversation is the page's own ground down to the window's foot, and the rail is a
 * column after a hairline. On a phone they are one full-height pane at a time with a
 * bar to switch (`phone-panes.tsx`, the Git workspace's pattern), never stacked.
 */
export function AgentWorkspace({
  session,
  product,
  chat,
  chats,
  onSettings,
  className,
}: {
  session: AgentSession
  product: string
  chat: React.ReactNode
  chats: React.ComponentProps<typeof AgentChatList>
  /**
   * The assistant's own page has a second view, its settings. On a phone
   * that is the bar's last stop rather than a strip of tabs over the chat,
   * so one strip picks what is shown.
   */
  onSettings?: () => void
  className?: string
}) {
  const [picked, setPicked] = useState<AgentPane>("chat")
  // A chat that has read nothing and cost nothing has nothing for the phone's
  // "What it read" stop to open, so the bar leaves it out until it has (a fresh
  // chat's pane was its status line alone); one left on it goes back to the chat.
  const reads = useMemo(() => readsOf(session.transcript), [session.transcript])
  const usage = totalUsage(session.transcript)
  const tokens = inputTokens(usage) + usage.output
  const hasActivity = reads.length > 0 || tokens > 0
  const pane: AgentPane = picked === "activity" && !hasActivity ? "chat" : picked
  return (
    <MotionConfig reducedMotion="user">
      <div
        data-slot="agent-workspace"
        className={cn("flex min-h-0 min-w-0 flex-1 flex-col lg:flex-row", className)}
      >
        <section
          aria-label="Chat"
          className={cn(
            // The pane bar is already in the layout. Reserve only the part
            // above it so another session cannot cover the Send button.
            "min-h-0 min-w-0 flex-1 flex-col pb-[calc(var(--bottom-stack,0px)-var(--bottom-occupied,0px))]",
            pane === "chat" ? "flex" : "hidden lg:flex",
          )}
        >
          {chat}
        </section>
        <aside
          data-slot="agent-rail"
          aria-label="Chats and what it read"
          className={cn(
            "min-h-0 w-full shrink-0 flex-col gap-6 overflow-y-auto overscroll-contain px-4 pt-5 pb-[calc(1rem+var(--bottom-stack,0px)-var(--bottom-occupied,0px))] lg:flex lg:w-72 lg:border-l lg:border-hairline lg:pr-0",
            pane === "chat" ? "hidden" : "flex flex-1 lg:flex-none",
          )}
        >
          <RailHead session={session} product={product} />
          <div data-slot="agent-chats" className={cn(pane === "activity" && "max-lg:hidden")}>
            <AgentChatList
              {...chats}
              onNew={() => {
                chats.onNew()
                setPicked("chat")
              }}
              onOpen={(chat) => {
                chats.onOpen(chat)
                setPicked("chat")
              }}
            />
          </div>
          <Activity
            reads={reads}
            usage={usage}
            className={cn("flex-1", pane === "chats" && "max-lg:hidden")}
          />
        </aside>
        {/* Out to the screen's edges through the page's gutter, as every
            other bar runs: inside it the bar began 20px in. */}
        <PaneBar<AgentPane | "settings">
          label="Assistant panes"
          active={pane}
          onPick={(key) => (key === "settings" ? onSettings?.() : setPicked(key))}
          className="-mx-(--page-inset)"
          stops={[
            { key: "chat", label: "Chat", icon: <Sparkles /> },
            { key: "chats", label: "Chats", icon: <ChatBubble /> },
            ...(hasActivity
              ? [{ key: "activity" as const, label: "What it read", icon: <Logs /> }]
              : []),
            ...(onSettings
              ? [{ key: "settings" as const, label: "Settings", icon: <SettingsGear /> }]
              : []),
          ]}
        />
      </div>
    </MotionConfig>
  )
}

/** Who answers, and what it is doing now, in a few words. */
function RailHead({ session, product }: { session: AgentSession; product: string }) {
  const { transcript } = session
  const working = agentWorking(session)
  const status = session.elsewhere
    ? { tone: "working" as const, text: "Answering in another tab" }
    : agentStatus(transcript)
  return (
    <div data-slot="agent-status" className="flex min-w-0 items-center gap-3">
      <AssistantMark product={product} working={working} size="sm" />
      <div className="min-w-0">
        <p className="truncate text-body font-medium">{transcript.modelLabel ?? "The assistant"}</p>
        <p
          role="status"
          className={cn(
            "truncate text-hint transition-colors duration-300",
            status.tone === "asking"
              ? "text-warning"
              : status.tone === "failed"
                ? "text-destructive"
                : status.tone === "done"
                  ? "text-success"
                  : "text-muted-foreground",
          )}
        >
          {status.tone === "working" ? (
            <TextShimmer className="max-w-full truncate align-bottom">{status.text}</TextShimmer>
          ) : (
            status.text
          )}
        </p>
      </div>
    </div>
  )
}

// The shared pane head, on the rail's own inset: the rail is one column, so its
// groups are spaced rather than ruled.
const ACTIVITY_GROUP = "space-y-2 border-b-0 p-0"

/** What a chat has read, one row a label, newest first. */
function readsOf(transcript: AgentTranscript): AgentStep[] {
  const seen = new Map<string, AgentStep>()
  for (const turn of transcript.turns)
    for (const step of shownSteps(turn))
      if (step.call.kind === "read" && step.state !== "waiting") seen.set(step.call.label, step)
  return [...seen.values()].reverse()
}

/**
 * What this chat has read, and what it cost. Its changes are not listed again
 * here: each one's shortcut stands under its call in the conversation.
 */
function Activity({
  reads,
  usage,
  className,
}: {
  reads: AgentStep[]
  usage: AgentUsage
  className?: string
}) {
  return (
    <div data-slot="agent-activity" className={cn("flex min-h-0 flex-col gap-6", className)}>
      {reads.length > 0 && (
        <PaneSection title="What it read" level={2} className={ACTIVITY_GROUP}>
          <ul className="space-y-1.5">
            {reads.map((step) => {
              const mark = stepMark(step.call)
              const Glyph = mark.icon
              return (
                <li key={step.call.id} className="flex min-w-0 items-center gap-2 text-hint">
                  {mark.product ? (
                    <ProductGlyph id={mark.product} className="size-3.5" />
                  ) : (
                    <Glyph aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
                  )}
                  <span className="min-w-0 truncate text-muted-foreground">{step.call.label}</span>
                </li>
              )
            })}
          </ul>
        </PaneSection>
      )}
      {inputTokens(usage) + usage.output > 0 && (
        <p className="numeric mt-auto text-micro text-muted-foreground">
          {inputTokens(usage).toLocaleString("en-US")} tokens in ·{" "}
          {usage.output.toLocaleString("en-US")} out
        </p>
      )}
    </div>
  )
}
