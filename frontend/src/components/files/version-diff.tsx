"use client"

import dynamic from "next/dynamic"
import { EditorLoading, loadEditorModule } from "@/components/monaco-runtime"
import { CODE_FONT } from "@/lib/code-font"
import { cn } from "@/lib/utils"

const DiffEditor = dynamic(() => loadEditorModule().then((mod) => mod.DiffEditor), {
  ssr: false,
  loading: EditorLoading,
})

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
    <div data-version-diff className={cn("monaco-host min-h-0 flex-1", className)}>
      <DiffEditor
        loading={<EditorLoading />}
        height="100%"
        theme="vs-dark"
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
