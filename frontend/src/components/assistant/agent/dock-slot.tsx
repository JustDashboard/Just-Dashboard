"use client"

import dynamic from "next/dynamic"
import { useEffect, useSyncExternalStore } from "react"
import { endAgents, haveAgentsBegun, watchAgentsBegin } from "@/components/assistant/agent/begun"

const AgentDock = dynamic(
  () => import("@/components/assistant/agent/dock").then((dock) => dock.AgentDock),
  { ssr: false },
)

/**
 * The dock's place in the shell, without the dock. Every page carried the conversation's model,
 * its store and the motion library for a panel that most tabs never show; they come with the
 * first conversation now, and the dock rises in once they are here.
 */
export function AgentDockSlot() {
  const begun = useSyncExternalStore(watchAgentsBegin, haveAgentsBegun, () => false)
  // Signing out, which remounts the shell for the next account, ends them,
  // whether or not the dock itself has arrived.
  useEffect(() => endAgents, [])
  return begun ? <AgentDock /> : null
}
