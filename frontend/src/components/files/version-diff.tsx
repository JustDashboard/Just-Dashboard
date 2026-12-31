"use client"

import dynamic from "next/dynamic"
import {
  EditorLoading,
  loadEditorModule,
  defineEditorTheme,
  EDITOR_THEME,
} from "@/components/monaco-runtime"
import { CODE_FONT } from "@/lib/code-font"
import { cn } from "@/lib/utils"

const DiffEditor = dynamic(() => loadEditorModule().then((mod) => mod.DiffEditor), {
  ssr: false,
  loading: EditorLoading,
})

/**
 * Monaco's own red and olive are not the two colours every other diff here
 * uses. A line takes the wash `DiffView` gives it, and what changed inside it
 * the same colour once more. Monaco writes these on its own elements in a
 * sheet outside every layer, so they are set there, and as important.
 */
const DIFF_COLOURS =
  "[&_:is(.monaco-editor,.monaco-diff-editor)]:[--vscode-diffEditor-insertedLineBackground:color-mix(in_oklab,var(--git-added)_9%,transparent)]! [&_:is(.monaco-editor,.monaco-diff-editor)]:[--vscode-diffEditor-insertedTextBackground:color-mix(in_oklab,var(--git-added)_18%,transparent)]! [&_:is(.monaco-editor,.monaco-diff-editor)]:[--vscode-diffEditor-removedLineBackground:color-mix(in_oklab,var(--git-deleted)_9%,transparent)]! [&_:is(.monaco-editor,.monaco-diff-editor)]:[--vscode-diffEditor-removedTextBackground:color-mix(in_oklab,var(--git-deleted)_18%,transparent)]!"

/**
 * Two contents of one file side by side, the older on the left, read-only.
 * Below the width a side-by-side diff needs, Monaco folds it into one column
 * of its own accord.
 */
export function VersionDiff({
  original,
  modified,
  language,
  className,
}: {
  original: string
  modified: string
  language?: string
  className?: string
}) {
  return (
    <div data-version-diff className={cn("monaco-host min-h-0 flex-1", DIFF_COLOURS, className)}>
      <DiffEditor
        loading={<EditorLoading />}
        height="100%"
        theme={EDITOR_THEME}
        beforeMount={defineEditorTheme}
        language={language}
        original={original}
        modified={modified}
        onMount={(editor) => editor.layout()}
        options={{
          readOnly: true,
          originalEditable: false,
          renderSideBySide: true,
          useInlineViewWhenSpaceIsLimited: true,
          renderSideBySideInlineBreakpoint: 520,
          minimap: { enabled: false },
          scrollBeyondLastLine: false,
          automaticLayout: true,
          fontFamily: CODE_FONT,
          fontSize: 13,
          lineHeight: 20,
          renderLineHighlight: "none",
          renderOverviewRuler: false,
          padding: { top: 12, bottom: 12 },
          scrollbar: { verticalScrollbarSize: 10, horizontalScrollbarSize: 10 },
          hideUnchangedRegions: { enabled: true, contextLineCount: 3, minimumLineCount: 6 },
        }}
      />
    </div>
  )
}
