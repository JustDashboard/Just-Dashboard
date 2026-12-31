"use client"

import { useEffect } from "react"
import { usePathname } from "next/navigation"
import { AnimatePresence, motion } from "@/lib/motion-library"
import { useReducedMotion } from "@/components/shell/motion-pause"
import { Dock, DockRow } from "@/components/dock"
import { Sparkles } from "@/components/icons"
import { TextShimmer } from "@/components/ui/text-shimmer"
import { useAuth } from "@/hooks/use-auth"
import { cn } from "@/lib/utils"
import { AssistantMark } from "@/components/assistant/mark"
import { assistantProduct, useAssistantSettings } from "@/components/assistant/settings"
import { agentStatus, changesOf } from "@/components/assistant/agent/model"
import {
  agentBusy,
  agentHref,
  agentPagesOf,
  agentWorking,
  dismissAgent,
  endAgentSessions,
  isCurrentAgent,
  useAgentSessions,
} from "@/components/assistant/agent/sessions"

const EASE = [0.16, 1, 0.3, 1] as const

/**
 * The way back to a conversation from anywhere: the assistant's floating answer to
 * a shortcut, as Remote Desktop's dock is to a session left running. It says who it
 * is about and what it is doing, lights while it works and turns amber while it
 * waits on you, and one press goes back to the chat. It is in the shell, so the
 * conversation it stands for goes on behind any page. It rises in when there is a
 * chat to go back to and sinks away when there is not; a row joining or leaving it
 * eases rather than jumping the rows beside it. Its frame and its place are the
 * bottom stack's (`components/dock.tsx`): above Remote Desktop's dock, which has
 * the corner first, and above an open save bar.
 */
export function AgentDock() {
  const { can } = useAuth()
  const sessions = useAgentSessions()
  const pathname = usePathname()
  const reduced = useReducedMotion()
  const settings = useAssistantSettings(can("service.control"))
  const shown = sessions.filter(
    (session) =>
      session.transcript.turns.length > 0 &&
      !session.dismissed &&
      // A chat read back from the history and put aside is not going on anywhere;
      // the one in front for its subject is, and so is one still answering.
      (isCurrentAgent(session) || agentBusy(session)) &&
      // On its own page the chat is the page, and a setup's has the same one; a
      // database's is also the column beside its SQL editor.
      !agentPagesOf(session.scope).some((page) => pathname === page.split("?")[0]),
  )
  // Signing out, which remounts the shell for the next account, ends them.
  useEffect(() => endAgentSessions, [])
  const product = assistantProduct(settings.data)
  return (
    <Dock
      open={shown.length > 0}
      label="Assistant conversations"
      icon={<Sparkles className="size-4" />}
      slot="agent-dock"
      order={1}
    >
      <AnimatePresence initial={false}>
        {shown.map((session) => {
          const status = agentStatus(session.transcript)
          const busy = agentBusy(session)
          const changes = changesOf(session.transcript).length
          return (
            <motion.div
              key={session.key}
              layout="position"
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: "auto" }}
              exit={{ opacity: 0, height: 0 }}
              transition={{ duration: reduced ? 0 : 0.2, ease: EASE }}
              data-slot="agent-dock-row"
              data-tone={status.tone}
              className="overflow-hidden"
            >
              <DockRow
                href={agentHref(session)}
                name={session.scope.name}
                label={`Back to chat about ${session.scope.name}`}
                mark={<AssistantMark product={product} working={agentWorking(session)} size="sm" />}
                status={
                  <span
                    className={cn(
                      "line-clamp-2 transition-colors duration-300",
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
                      <TextShimmer className="max-w-full truncate align-bottom">
                        {status.text}
                      </TextShimmer>
                    ) : (
                      status.text
                    )}
                    {changes > 0 && status.tone === "working" && ` · ${changes} changed`}
                  </span>
                }
                close={
                  busy
                    ? undefined
                    : {
                        label: `Hide the conversation about ${session.scope.name}`,
                        run: () => dismissAgent(session),
                      }
                }
              />
            </motion.div>
          )
        })}
      </AnimatePresence>
    </Dock>
  )
}
