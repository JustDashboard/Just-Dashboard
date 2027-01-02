"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { notify } from "@/lib/toast"
import { get, put } from "@/lib/api"
import type { SitePage, SitePageName } from "@/lib/types"
import { CodeEditor } from "@/components/code-editor"
import { Modal } from "@/components/modal"
import { Pane } from "@/components/panel"
import { DiscardDialog } from "@/components/discard-guard"
import { ErrorState, Notice } from "@/components/state"
import { LoadingPanel } from "@/components/loading"
import { Button } from "@/components/ui/button"

/** What each page is called where the form lists it. */
export const PAGE_LABEL: Record<SitePageName, string> = {
  maintenance: "Maintenance page",
  "404": "404 Not found",
  "502": "502 Bad gateway",
  "503": "503 Unavailable",
  "504": "504 Timed out",
  security: "security.txt",
  robots: "robots.txt",
}

/** The pages served as plain text rather than HTML, which have nothing to preview. */
const TEXT_PAGES: SitePageName[] = ["security", "robots"]

type PageDraft = { original: string; content: string }

/** Owned by one site or deployment environment, never by browser storage. */
export function usePageDrafts() {
  const buffer = useRef(new Map<string, PageDraft>())
  const [dirty, setDirty] = useState(false)
  // Only the first edit and the last save or reset change the owner's guard.
  const remember = useCallback((path: string, draft?: PageDraft) => {
    if (draft) buffer.current.set(path, draft)
    else buffer.current.delete(path)
    setDirty(buffer.current.size > 0)
  }, [])
  return { buffer, remember, dirty }
}

type EditorProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  site: string
  page: SitePageName
  path?: string
  server?: string
  drafts?: ReturnType<typeof usePageDrafts>
}

/**
 * Keep a separate buffer per response while the subject is mounted. The
 * explicit path includes the deployment and environment where applicable.
 * A new read on each visit can reveal a change underneath a retained edit.
 */
export function PageEditor(props: EditorProps) {
  const local = usePageDrafts()
  const path = props.path ?? `/proxy/sites/${encodeURIComponent(props.site)}/pages/${props.page}`
  return (
    <ResponseEditor
      key={props.open ? path : ""}
      {...props}
      path={path}
      drafts={props.drafts ?? local}
    />
  )
}

function ResponseEditor({
  open,
  onOpenChange,
  site,
  page,
  path,
  drafts: { buffer, remember },
  server = "nginx",
}: EditorProps & { path: string; drafts: ReturnType<typeof usePageDrafts> }) {
  const [read, setRead] = useState<SitePage | null>(null)
  const [error, setError] = useState<Error | null>(null)
  const [content, setContent] = useState("")
  const [previewRevision, setPreviewRevision] = useState(0)
  const [changed, setChanged] = useState(false)
  const [saving, setSaving] = useState(false)
  const [resetting, setResetting] = useState(false)
  const [reads, setReads] = useState(0)
  const text = TEXT_PAGES.includes(page)
  const [wrap, setWrap] = useState(text)
  const dirty = !!read && content !== read.content
  const subject = `${PAGE_LABEL[page]} · ${site}`

  useEffect(() => {
    if (!open) return
    const controller = new AbortController()
    get<SitePage>(path, undefined, controller.signal)
      .then((response) => {
        if (controller.signal.aborted) return
        const draft = buffer.current.get(path)
        if (draft?.content === response.content) remember(path)
        setRead(response)
        setContent(draft?.content ?? response.content)
        setChanged(!!draft && draft.original !== response.content)
        setError(null)
      })
      .catch((err: Error) => {
        if (!controller.signal.aborted) setError(err)
      })
    return () => controller.abort()
  }, [open, path, reads, buffer, remember])

  const edit = (value: string) => {
    if (!read || saving) return
    if (value === read.content) {
      remember(path)
      setChanged(false)
    } else {
      const original = buffer.current.get(path)?.original ?? read.content
      remember(path, { original, content: value })
    }
    setContent(value)
    if (!text && value !== content) setPreviewRevision((version) => version + 1)
  }

  const save = async () => {
    if (saving || !dirty) return
    setSaving(true)
    try {
      await put<SitePage>(path, { content })
      remember(path)
      notify.success(`${PAGE_LABEL[page]} saved`)
      onOpenChange(false)
    } catch (err) {
      notify.error("Could not save the page", err)
    } finally {
      setSaving(false)
    }
  }

  return (
    <>
      <Modal
        open={open}
        onOpenChange={(next) => {
          if (!saving) onOpenChange(next)
        }}
        size="xl"
        title={<span className="min-w-0 wrap-anywhere">{subject}</span>}
        description={
          text
            ? `Edit the text ${server} serves at this address.`
            : `Edit the HTML ${server} answers with, beside a preview of it.`
        }
        initialFocus="body"
        footer={
          <>
            {dirty && (
              <Button
                className="mr-auto"
                variant="ghost"
                disabled={saving}
                onClick={() => setResetting(true)}
              >
                Reset draft
              </Button>
            )}
            <Button variant="outline" disabled={saving} onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button onClick={save} pending={saving} disabled={saving || !dirty}>
              Save page
            </Button>
          </>
        }
      >
        {error ? (
          <ErrorState error={error} onRetry={() => setReads((n) => n + 1)} />
        ) : !read ? (
          <LoadingPanel />
        ) : (
          <div className="@container/response flex min-w-0 flex-col gap-3">
            <div className="flex flex-wrap items-start gap-2">
              <p className="min-w-0 flex-[1_1_14rem] text-hint text-muted-foreground">
                {dirty
                  ? "Unsaved draft. Reopen this response before leaving these settings to continue editing."
                  : read.custom
                    ? "The site’s own page."
                    : "The page the dashboard ships. Saving keeps a copy of it for this site."}
              </p>
              {text && (
                <Button
                  size="sm"
                  variant="outline"
                  aria-pressed={wrap}
                  onClick={() => setWrap(!wrap)}
                >
                  Wrap lines
                </Button>
              )}
            </div>
            {dirty && changed && (
              <Notice tone="warning" title="The saved page has changed">
                Save page replaces the newer version. Reset draft loads that version.
              </Notice>
            )}
            <div className={text ? "min-w-0" : "grid min-w-0 gap-3 @2xl/response:grid-cols-2"}>
              <Pane className="h-[clamp(12rem,45dvh,28rem)] rounded-lg">
                <CodeEditor
                  className="h-full"
                  language={text ? "plaintext" : "html"}
                  readOnly={saving}
                  value={content}
                  wordWrap={wrap}
                  onChange={edit}
                />
              </Pane>
              {!text && (
                <Pane className="h-[clamp(12rem,45dvh,28rem)] rounded-lg">
                  {/* Replacing srcdoc on a live frame adds an entry to the
                      tab's history for each edit. Each untrusted revision
                      gets a fresh frame with no sandbox grants. */}
                  <iframe
                    key={previewRevision}
                    title={`Preview of ${PAGE_LABEL[page]}`}
                    sandbox=""
                    srcDoc={content}
                    className="size-full bg-background"
                  />
                </Pane>
              )}
            </div>
          </div>
        )}
      </Modal>
      <DiscardDialog
        open={resetting}
        onStay={() => setResetting(false)}
        onDiscard={() => {
          if (read) edit(read.content)
          setResetting(false)
        }}
      >
        Resetting <span className="wrap-anywhere">{subject}</span> discards this draft and restores
        the saved response.
      </DiscardDialog>
    </>
  )
}
