"use client"

import { useEffect, useSyncExternalStore } from "react"
import { endAgents, haveAgentsBegun, watchAgentsBegin } from "@/components/assistant/agent/begun"
import { useLatePart } from "@/hooks/use-late-part"

const loadDock = () => import("@/components/assistant/agent/dock").then((dock) => dock.AgentDock)

/**
 * The dock's place in the shell, without the dock. Every page carried the conversation's model,
 * its store and the motion library for a panel that most tabs never show; they come with the
 * first conversation now, and the dock rises in once they are here. While they cannot be had the
 * conversation goes on, its own page is the way back to it, and the next page asks again.
 */
export function AgentDockSlot() {
  const begun = useSyncExternalStore(watchAgentsBegin, haveAgentsBegun, () => false)
  const { part: AgentDock } = useLatePart(loadDock, begun)
  // Signing out, which remounts the shell for the next account, ends them,
  // whether or not the dock itself has arrived.
  useEffect(() => endAgents, [])
  return begun && AgentDock ? <AgentDock /> : null
}
