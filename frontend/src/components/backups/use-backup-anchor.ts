import { useEffect, useRef } from "react"

// Recovery can link here before the panel mounts or while Hold still hides
// it behind a slower request. A later poll must never move the reader back.
export function useBackupAnchor(id: "coverage" | "backup-key", ready: boolean) {
  const followed = useRef(false)
  useEffect(() => {
    if (!ready || followed.current || location.hash !== "#" + id) return
    const panel = document.getElementById(id)
    if (!panel) return
    const observer = new ResizeObserver(() => {
      if (!panel.getClientRects().length) return
      observer.disconnect()
      if (location.hash !== "#" + id) return
      followed.current = true
      panel.scrollIntoView({ block: "start" })
    })
    observer.observe(panel)
    return () => observer.disconnect()
  }, [id, ready])
}
