"use client"

import { useEffect } from "react"
import { useRouter } from "next/navigation"
import { useProject } from "@/components/deploy/project-context"
import { LoadingPanel } from "@/components/loading"

export default function SettingsIndex() {
  const { projectId } = useProject()
  const router = useRouter()
  // The server never receives the fragment. Replace this shortcut in the
  // browser so General still knows which setting the link asked for.
  useEffect(() => {
    const { search, hash } = window.location
    router.replace(`/deploy/${projectId}/settings/general${search}${hash}`)
  }, [projectId, router])
  return <LoadingPanel plain />
}
