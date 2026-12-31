"use client"

import { Spinner } from "@/components/loading"
import { codeFontReady } from "@/lib/code-font"
import { MONACO_VS } from "@/lib/vendored"

// Monaco defaults to a CDN. Editors, diffs, SQL completions and Markdown fences
// all have to work over a private tunnel, even on a workstation without egress.
// Configure the same-origin runtime before the first consumer can call init().
export async function loadEditorModule() {
  // Monaco measures its columns when an editor opens.
  const [mod] = await Promise.all([import("@monaco-editor/react"), codeFontReady()])
  mod.loader.config({ paths: { vs: `${window.location.origin}${MONACO_VS}` } })
  return mod
}

type Monaco = typeof import("monaco-editor")
let ready: Promise<Monaco> | undefined

export function loadMonaco(): Promise<Monaco> {
  ready ??= loadEditorModule().then(({ loader }) => loader.init())
  return ready
}

// The React chunk and the versioned editor runtime load separately. Keep the
// same status in place until Monaco is ready to show the buffer.
export function EditorLoading() {
  return (
    <div className="flex h-full items-center justify-center">
      <Spinner className="size-5 text-muted-foreground" label="Loading editor" />
    </div>
  )
}
