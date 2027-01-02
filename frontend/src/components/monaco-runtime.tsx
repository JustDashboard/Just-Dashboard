"use client"

import type { DiffEditorProps, EditorProps } from "@monaco-editor/react"
import { Spinner } from "@/components/loading"
import { codeFont } from "@/lib/code-font"
import { MONACO_VS } from "@/lib/vendored"

// Monaco defaults to a CDN. Editors, diffs, SQL completions and Markdown fences
// all have to work over a private tunnel, even on a workstation without egress.
// Configure the same-origin runtime before the first consumer can call init().
export async function loadEditorModule() {
  const [{ loader, Editor, DiffEditor }, fontFamily] = await Promise.all([
    import("@monaco-editor/react"),
    codeFont(),
  ])
  loader.config({ paths: { vs: `${window.location.origin}${MONACO_VS}` } })
  // The caller's options can be drawn before the font settles. Give both
  // editors the chosen face here, before Monaco measures its first column.
  return {
    loader,
    default: (props: EditorProps) => (
      <Editor {...props} options={{ ...props.options, fontFamily }} />
    ),
    DiffEditor: (props: DiffEditorProps) => (
      <DiffEditor {...props} options={{ ...props.options, fontFamily }} />
    ),
  }
}

type Monaco = typeof import("monaco-editor")

export const EDITOR_THEME = "just-dashboard"

/**
 * Monaco's dark theme, with SQL's text and functions in the colours its other
 * languages use. Its own two are pure red and magenta, which read as errors.
 */
export function defineEditorTheme(monaco: Pick<Monaco, "editor">) {
  monaco.editor.defineTheme(EDITOR_THEME, {
    base: "vs-dark",
    inherit: true,
    rules: [
      { token: "string.sql", foreground: "CE9178" },
      { token: "predefined.sql", foreground: "DCDCAA" },
    ],
    colors: {},
  })
}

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
