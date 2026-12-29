import { test } from "@playwright/test"

// Monaco picks its shortcuts from the emulated browser. Playwright resolves
// ControlOrMeta on the host, which can be Linux even for Desktop Safari.
export function editorKey(key: "Enter" | "Shift+Enter" | "Home" | "End" | "Shift+End" | "S" | "Z") {
  const mac = test.info().project.use.userAgent?.includes("Macintosh")
  if (key === "Home") return mac ? "Meta+ArrowUp" : "Control+Home"
  if (key === "End") return mac ? "Meta+ArrowDown" : "Control+End"
  if (key === "Shift+End") return mac ? "Meta+Shift+ArrowRight" : "Shift+End"
  return `${mac ? "Meta" : "Control"}+${key}`
}
