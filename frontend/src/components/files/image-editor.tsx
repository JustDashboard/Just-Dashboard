"use client"

import { useCallback, useEffect, useMemo, useRef, useState, useTransition } from "react"
import { useRouter } from "next/navigation"
import ReactCrop, { centerCrop, makeAspectCrop } from "react-image-crop"
import "react-image-crop/dist/ReactCrop.css"
import {
  ArrowLeftRight,
  ArrowUpDown,
  ChevronDown,
  CornerUpLeft,
  Crop,
  FloppyDisk,
  RotateClockwise,
  RotateCounterClockwise,
  SettingsSliders,
  Sparkles,
  CornerUpRight,
  External,
} from "@/components/icons"
import { notify } from "@/lib/toast"
import { ApiError, errorMessage, fetchResponse, postForm } from "@/lib/api"
import { bytes } from "@/lib/format"
import { cn } from "@/lib/utils"
import { useCompactEditor } from "./editor-surface"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { SidePanel } from "@/components/side-panel"
import { useConfirm } from "@/components/confirm-dialog"
import { FileIcon } from "@/components/file-icon"
import { editorHref } from "./search"
import { Notice } from "@/components/state"
import { Spinner } from "@/components/loading"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Slider } from "@/components/ui/slider"
import { Checkbox } from "@/components/ui/checkbox"
import { Select, SelectItem } from "@/components/ui/select"
import { rawUrl } from "@/components/files/preview-panel"
import { PaneFooter, PaneHeader } from "@/components/panel"
import { useEdgeFade } from "@/components/tabs"

/**
 * Crop, rotate, resize and re-encode a picture, in the browser.
 *
 * The argument for this being here at all is the same one behind the rest of
 * the product: the alternative is scp to a laptop, open something, scp back —
 * for a favicon that is 40 pixels too wide, or a screenshot with somebody's
 * address in the corner, on a server whose whole purpose is to serve that
 * file. Nothing here needs ImageMagick installed on the host: the picture is
 * already in the browser to be looked at, and a canvas can do all of it.
 *
 * Every operation is *committed* to a new canvas rather than composed into a
 * live pipeline of parameters. That is what makes undo a stack of bitmaps
 * instead of a stack of transformations to replay in the right order, and it
 * is the difference between "rotate, crop, rotate again" behaving the way it
 * looks and being a source of arithmetic nobody can hold in their head.
 *
 * Save writes through the ordinary upload route, so it lands with the file's
 * existing owner and mode rather than inventing new ones.
 */
export function ImageEditorSheet({
  path,
  modified,
  onOpenChange,
  onSaved,
  root,
}: {
  path: string | null
  /** The file's modification time, so the source is not read from a cache. */
  modified?: string
  onOpenChange: (open: boolean) => void
  onSaved: (savedPath: string) => void
  root?: string
}) {
  const { confirm, dialog } = useConfirm()
  const [edit, setEdit] = useState<{ path: string; dirty: boolean }>()
  const reportDirty = useCallback(
    (dirty: boolean) => {
      if (path) setEdit({ path, dirty })
    },
    [path],
  )
  const dirty = edit?.path === path && edit.dirty
  const requestClose = (open: boolean) => {
    if (open || !dirty) return onOpenChange(open)
    confirm({
      title: "Close without saving?",
      description: <p>Your image has unsaved edits.</p>,
      confirmLabel: "Discard and close",
      sendsNothing: true,
      action: async () => onOpenChange(false),
    })
  }
  return (
    <SidePanel
      open={path !== null}
      onOpenChange={requestClose}
      size="xl"
      title={path?.split("/").pop() ?? "Image"}
      description={path ?? undefined}
      bodyClassName="flex min-h-0 flex-1 flex-col p-0"
    >
      {path && (
        <ImageEditor
          // Keyed on the path so opening another picture starts from that
          // picture rather than from the previous one's edit history.
          key={path}
          path={path}
          modified={modified}
          root={root}
          onDirtyChange={reportDirty}
          onClose={() => onOpenChange(false)}
          onSaved={onSaved}
        />
      )}
      {dialog}
    </SidePanel>
  )
}

type Rect = { x: number; y: number; w: number; h: number }

type ImageDraft = {
  revision: string
  conflict: boolean
  history: HTMLCanvasElement[]
  redo: HTMLCanvasElement[]
  original: HTMLCanvasElement
  savedCanvas: HTMLCanvasElement | null
  format: string
  quality: number
  adjust: { brightness: number; contrast: number; saturate: number }
}
const imageDrafts = new Map<string, ImageDraft>()
if (typeof window !== "undefined") {
  window.addEventListener("jd-working-state-cleared", () => imageDrafts.clear())
}

export function ImageEditor({
  path,
  modified,
  onClose,
  onSaved,
  root,
  destination,
  onDirtyChange,
}: {
  path: string
  modified?: string
  onClose: () => void
  onSaved: (savedPath: string) => void
  root?: string
  destination?: boolean
  onDirtyChange?: (dirty: boolean) => void
}) {
  const router = useRouter()
  const [opening, startOpening] = useTransition()
  const { confirm, dialog } = useConfirm()
  // Only discard a draft once the destination mounts. React may restart a render
  // and must still be able to read the handed-off canvas and revision.
  const [handoff] = useState(() => (destination ? imageDrafts.get(path) : undefined))
  useEffect(() => {
    imageDrafts.delete(path)
  }, [path])
  const [revision, setRevision] = useState(handoff?.revision)
  const [conflict, setConflict] = useState(handoff?.conflict ?? false)
  const [loadVersion, setLoadVersion] = useState(0)
  const [openedModified] = useState(modified)
  const [redo, setRedo] = useState<HTMLCanvasElement[]>(handoff?.redo ?? [])
  const [original, setOriginal] = useState<HTMLCanvasElement | null>(handoff?.original ?? null)
  const [savedCanvas, setSavedCanvas] = useState<HTMLCanvasElement | null>(
    handoff?.savedCanvas ?? null,
  )
  const [compare, setCompare] = useState(false)
  const [zoom, setZoom] = useState("fit")
  const [aspect, setAspect] = useState("free")
  const [history, setHistory] = useState<HTMLCanvasElement[]>(handoff?.history ?? [])
  const [loading, setLoading] = useState(!handoff)
  const [error, setError] = useState<string>()
  const [saving, setSaving] = useState(false)
  const saveFlight = useRef<AbortController | null>(null)
  const lifetime = useRef({ active: true, generation: 0 })
  useEffect(() => {
    lifetime.current.active = true
    const invalidate = () => {
      lifetime.current.active = false
      lifetime.current.generation += 1
      saveFlight.current?.abort()
    }
    window.addEventListener("jd-working-state-cleared", invalidate)
    return () => {
      window.removeEventListener("jd-working-state-cleared", invalidate)
      invalidate()
    }
  }, [])
  const [cropping, setCropping] = useState(false)
  const [crop, setCrop] = useState<Rect | null>(null)
  const [format, setFormat] = useState(handoff?.format ?? defaultFormat(path))
  const [quality, setQuality] = useState(handoff?.quality ?? 90)
  const [adjust, setAdjust] = useState(
    handoff?.adjust ?? { brightness: 100, contrast: 100, saturate: 100 },
  )
  // The size fields default to whatever the canvas currently is, and hold a
  // draft only once somebody types in them. Copying the canvas dimensions into
  // state after every edit would be a render's worth of stale numbers each
  // time, and one more thing to keep in step.
  const [resizeDraft, setResizeDraft] = useState<{ w: string; h: string } | null>(null)
  const [lockRatio, setLockRatio] = useState(true)
  const touch = useCompactEditor()

  const viewRef = useRef<HTMLCanvasElement>(null)
  const current = history[history.length - 1]
  const preview = compare && original ? original : current
  const dirty = !!current && (current !== (savedCanvas ?? original) || filterFor(adjust) !== "none")
  useEffect(() => {
    onDirtyChange?.(dirty)
  }, [dirty, onDirtyChange])

  useEffect(() => {
    if (handoff && loadVersion === 0) return
    const controller = new AbortController()
    const image = new Image()
    let objectUrl: string | undefined
    image.onload = () => {
      if (controller.signal.aborted) return
      const canvas = document.createElement("canvas")
      // SVGs without intrinsic dimensions still need a raster canvas to edit.
      canvas.width = image.naturalWidth || 1024
      canvas.height = image.naturalHeight || 1024
      canvas.getContext("2d")?.drawImage(image, 0, 0, canvas.width, canvas.height)
      setOriginal(canvas)
      setHistory([canvas])
      setSavedCanvas(null)
      setRedo([])
      setAdjust({ brightness: 100, contrast: 100, saturate: 100 })
      setConflict(false)
      setLoading(false)
    }
    image.onerror = () => {
      setError("This image could not be decoded by the browser.")
      setLoading(false)
    }
    void fetchResponse(
      "/files/raw",
      { signal: controller.signal, cache: "no-store" },
      { path, revision: true, v: openedModified },
    )
      .then(async (res) => {
        const openedRevision = res.headers.get("X-JD-Content-Revision")
        if (!openedRevision || !/^[a-f0-9]{64}$/.test(openedRevision)) {
          throw new Error("The server did not return an image revision. Reload before editing.")
        }
        const blob = await res.blob()
        if (controller.signal.aborted) return
        // Decode exactly the bytes named by the revision, never a second URL read.
        setRevision(openedRevision)
        objectUrl = URL.createObjectURL(blob)
        image.src = objectUrl
      })
      .catch((err) => {
        if (controller.signal.aborted) return
        setError(errorMessage(err))
        setLoading(false)
      })
    return () => {
      controller.abort()
      image.onload = null
      image.onerror = null
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [handoff, path, openedModified, loadVersion])

  const reload = () => {
    confirm({
      title: "Discard edits and reload the image?",
      description: <p>Your unsaved edits will be replaced with the current image on the server.</p>,
      confirmLabel: "Discard and reload",
      sendsNothing: true,
      action: async () => {
        setError(undefined)
        setLoading(true)
        setLoadVersion((value) => value + 1)
      },
    })
  }

  // The visible canvas is repainted from the committed one plus the live
  // adjustment sliders, which are deliberately *not* committed until applied:
  // dragging brightness would otherwise push twenty bitmaps onto the undo
  // stack, one per pointer event.
  useEffect(() => {
    const view = viewRef.current
    if (!view || !preview) return
    view.width = preview.width
    view.height = preview.height
    const ctx = view.getContext("2d")
    if (ctx) drawAdjusted(ctx, preview, compare ? undefined : adjust)
  }, [preview, adjust, compare, cropping])

  const push = useCallback((canvas: HTMLCanvasElement) => {
    // Ten steps of undo, which is more than anybody needs for a crop and a
    // rotate and far less memory than an unbounded stack of full bitmaps.
    setHistory((prev) => [...prev, canvas].slice(-10))
    setRedo([])
    setCompare(false)
    setCrop(null)
    setCropping(false)
    setResizeDraft(null)
  }, [])

  const rotate = (degrees: 90 | -90) => {
    if (!current) return
    const out = document.createElement("canvas")
    out.width = current.height
    out.height = current.width
    const ctx = out.getContext("2d")
    if (!ctx) return
    ctx.translate(out.width / 2, out.height / 2)
    ctx.rotate((degrees * Math.PI) / 180)
    ctx.drawImage(current, -current.width / 2, -current.height / 2)
    push(out)
  }

  const flip = (axis: "h" | "v") => {
    if (!current) return
    const out = document.createElement("canvas")
    out.width = current.width
    out.height = current.height
    const ctx = out.getContext("2d")
    if (!ctx) return
    ctx.translate(axis === "h" ? out.width : 0, axis === "v" ? out.height : 0)
    ctx.scale(axis === "h" ? -1 : 1, axis === "v" ? -1 : 1)
    ctx.drawImage(current, 0, 0)
    push(out)
  }

  const applyCrop = () => {
    if (!current || !crop || crop.w < 1 || crop.h < 1) return
    const out = document.createElement("canvas")
    out.width = Math.round(crop.w)
    out.height = Math.round(crop.h)
    out
      .getContext("2d")
      ?.drawImage(
        current,
        Math.round(crop.x),
        Math.round(crop.y),
        out.width,
        out.height,
        0,
        0,
        out.width,
        out.height,
      )
    push(out)
  }

  const applyResize = () => {
    if (!current) return
    const w = Math.round(Number(resizeDraft?.w ?? current.width))
    const h = Math.round(Number(resizeDraft?.h ?? current.height))
    if (!Number.isFinite(w) || !Number.isFinite(h) || w < 1 || h < 1 || w * h > 32_000_000) {
      notify.error("Choose positive dimensions up to 32 megapixels")
      return
    }
    if (w === current.width && h === current.height) return
    const out = document.createElement("canvas")
    out.width = w
    out.height = h
    const ctx = out.getContext("2d")
    if (!ctx) return
    ctx.imageSmoothingQuality = "high"
    ctx.drawImage(current, 0, 0, w, h)
    push(out)
  }

  const applyAdjust = () => {
    if (!current || filterFor(adjust) === "none") return
    const out = document.createElement("canvas")
    out.width = current.width
    out.height = current.height
    const ctx = out.getContext("2d")
    if (!ctx) return
    drawAdjusted(ctx, current, adjust)
    push(out)
    setAdjust({ brightness: 100, contrast: 100, saturate: 100 })
  }

  const save = async (asName?: string) => {
    if (!current || opening || saving || saveFlight.current || !lifetime.current.active) return
    const name = (asName || path.split("/").pop() || "image").trim()
    const finalName = withExtension(name, format)
    if (!finalName || finalName.includes("/") || finalName === "." || finalName === "..") {
      notify.error("Choose a filename without a slash")
      return
    }
    const dir = path.slice(0, path.lastIndexOf("/")) || "/"
    const target = (dir + "/" + finalName).replace(/\/{2,}/g, "/")
    const controller = new AbortController()
    saveFlight.current = controller
    const generation = lifetime.current.generation
    const active = () =>
      lifetime.current.active &&
      lifetime.current.generation === generation &&
      !controller.signal.aborted
    setSaving(true)
    try {
      const output = document.createElement("canvas")
      output.width = current.width
      output.height = current.height
      const ctx = output.getContext("2d")
      if (!ctx) throw new Error("The browser could not create an image canvas")
      drawAdjusted(ctx, current, adjust)
      const blob = await toBlob(output, format, quality / 100)
      // Encoding outlives a component or sign-in; never publish its old canvas
      // with the next account's cookie, or announce a departed editor's save.
      if (!active()) return
      const form = new FormData()
      form.append("file", blob, finalName)
      if (target === path && !revision) throw new Error("Reload the original image before saving")
      const result = await postForm<{ revisions: Record<string, string> }>("/files/upload", form, {
        signal: controller.signal,
        query: {
          path: dir,
          overwrite: target === path,
          expectedRevision: target === path ? revision : undefined,
        },
      })
      if (!active()) return
      const savedRevision = result.revisions?.[finalName]
      if (!savedRevision) throw new Error("The server did not return the saved image revision")
      notify.success(`Saved ${finalName}`, {
        description: `${bytes(blob.size)} · ${current.width}×${current.height}`,
      })
      if (target === path) {
        setRevision(savedRevision)
        setConflict(false)
        setSavedCanvas(output)
        setHistory([output])
        setAdjust({ brightness: 100, contrast: 100, saturate: 100 })
        setRedo([])
      }
      onSaved(target)
      if (!destination) onClose()
    } catch (err) {
      if (!active()) return
      if (err instanceof ApiError && err.code === "content_conflict") setConflict(true)
      else notify.error("Could not save the image", err)
    } finally {
      if (saveFlight.current === controller) saveFlight.current = null
      if (active()) setSaving(false)
    }
  }

  const cropPercent = useMemo(
    () =>
      crop && current
        ? {
            unit: "%" as const,
            x: (crop.x / current.width) * 100,
            y: (crop.y / current.height) * 100,
            width: (crop.w / current.width) * 100,
            height: (crop.h / current.height) * 100,
          }
        : undefined,
    [crop, current],
  )

  const selectCrop = (value: string) => {
    if (!current) return
    const selection = centerCrop(
      makeAspectCrop(
        { unit: "%", width: 80 },
        value === "free" ? current.width / current.height : Number(value),
        current.width,
        current.height,
      ),
      current.width,
      current.height,
    )
    setCrop({
      x: (selection.x / 100) * current.width,
      y: (selection.y / 100) * current.height,
      w: (selection.width / 100) * current.width,
      h: (selection.height / 100) * current.height,
    })
  }

  if (loading) {
    return (
      <div className="flex flex-1 items-center justify-center">
        <Spinner className="size-5 text-muted-foreground" />
      </div>
    )
  }
  if (error || !current) {
    return <p className="p-4 text-body text-destructive">{error}</p>
  }

  const facts = <ImageFacts preview={preview} dirty={dirty} saved={!!savedCanvas} />
  const openFull = !destination && (
    <Button
      size="sm"
      variant="outline"
      pending={opening}
      disabled={saving}
      className="ml-auto max-lg:pointer-coarse:ml-0 max-lg:pointer-coarse:w-10"
      onClick={() => {
        if (saveFlight.current || !original || !revision) return
        // Freeze the sheet during navigation so a later edit or save cannot
        // leave the destination with a stale snapshot.
        imageDrafts.set(path, {
          revision,
          conflict,
          history,
          redo,
          original,
          savedCanvas,
          format,
          quality,
          adjust,
        })
        startOpening(() => router.push(editorHref(path, root)))
      }}
    >
      <External className="size-3.5" />
      <span className="max-lg:pointer-coarse:sr-only">Open full editor</span>
    </Button>
  )
  // On a phone's one line it follows Cancel, where the strip's end cannot cut it.
  const apply = cropping && crop && crop.w >= 1 && crop.h >= 1 && (
    <Button size="sm" onClick={applyCrop}>
      Apply {Math.round(crop.w)}×{Math.round(crop.h)}
    </Button>
  )
  // Every strip starts on the edge its own head does: a sheet's, or a pane's.
  const edge = destination ? "px-3" : "px-4"
  return (
    <div
      inert={opening}
      className="flex min-h-0 min-w-0 flex-1 flex-col max-lg:pointer-coarse:overflow-y-auto"
    >
      {!touch && (
        <PaneHeader className={cn("flex-wrap gap-2 py-2", edge)}>
          <FileIcon
            entry={{ name: path.split("/").pop() ?? "", path, isDir: false, isSymlink: false }}
            className="size-5"
          />
          {facts}
          {openFull}
        </PaneHeader>
      )}
      <ImageTools edge={edge}>
        {touch && !cropping && openFull}
        <div
          className={cn(
            "contents max-lg:pointer-coarse:[&>button]:w-10",
            cropping && "max-lg:pointer-coarse:hidden",
          )}
        >
          <Button size="sm" variant="ghost" onClick={() => rotate(-90)}>
            <RotateCounterClockwise className="size-3" />
            <span className="max-lg:pointer-coarse:sr-only">Left</span>
          </Button>
          <Button size="sm" variant="ghost" onClick={() => rotate(90)}>
            <RotateClockwise className="size-3" />
            <span className="max-lg:pointer-coarse:sr-only">Right</span>
          </Button>
          <Button
            size="sm"
            variant="ghost"
            aria-label="Flip horizontally"
            onClick={() => flip("h")}
          >
            <ArrowLeftRight className="size-3" />
            <span className="max-lg:pointer-coarse:sr-only">Horizontal</span>
          </Button>
          <Button size="sm" variant="ghost" aria-label="Flip vertically" onClick={() => flip("v")}>
            <ArrowUpDown className="size-3" />
            <span className="max-lg:pointer-coarse:sr-only">Vertical</span>
          </Button>
        </div>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            setCropping((v) => !v)
            setCompare(false)
            if (cropping) setCrop(null)
            else selectCrop(aspect)
          }}
        >
          <Crop className="size-3" />
          {cropping ? "Cancel crop" : "Crop"}
        </Button>
        {touch && apply}
        {cropping && (
          <>
            <Select
              value={aspect}
              onValueChange={(value) => {
                setAspect(value)
                selectCrop(value)
              }}
              size="sm"
              aria-label="Crop aspect ratio"
              className="h-8 w-28 max-lg:pointer-coarse:h-(--control-compact)"
            >
              <SelectItem value="free">Free crop</SelectItem>
              <SelectItem value="1">Square</SelectItem>
              <SelectItem value="1.7777777777777777">16:9</SelectItem>
              <SelectItem value="1.3333333333333333">4:3</SelectItem>
            </Select>
          </>
        )}
        {!touch && apply}
        {touch && cropping && openFull}
        <span className="flex-1" />
        <Button
          size="sm"
          variant="ghost"
          disabled={history.length < 2}
          onClick={() => {
            setRedo((prev) => [...prev, current])
            setHistory((prev) => prev.slice(0, -1))
            setCompare(false)
            setCropping(false)
            setCrop(null)
            setResizeDraft(null)
          }}
        >
          <CornerUpLeft className="size-3" />
          Undo
        </Button>
        <Button
          size="sm"
          variant="ghost"
          disabled={redo.length === 0}
          onClick={() => {
            setHistory((prev) => [...prev, redo[redo.length - 1]])
            setRedo((prev) => prev.slice(0, -1))
            setCompare(false)
            setCropping(false)
            setCrop(null)
            setResizeDraft(null)
          }}
        >
          <CornerUpRight className="size-3" />
          Redo
        </Button>
        <Button
          size="sm"
          variant="ghost"
          disabled={!dirty}
          onClick={() => {
            if (original) push(original)
            setAdjust({ brightness: 100, contrast: 100, saturate: 100 })
          }}
        >
          Reset
        </Button>
        <Button
          size="sm"
          variant="ghost"
          aria-pressed={compare}
          onClick={() => {
            setCompare((v) => !v)
            setCropping(false)
          }}
        >
          Original
        </Button>
        <Select
          value={zoom}
          onValueChange={setZoom}
          size="sm"
          aria-label="Image zoom"
          className="h-8 w-20 max-lg:pointer-coarse:h-(--control-compact)"
        >
          {["fit", "50", "100", "200"].map((value) => (
            <SelectItem value={value} key={value}>
              {value === "fit" ? "Fit" : value + "%"}
            </SelectItem>
          ))}
        </Select>
      </ImageTools>

      {/* Fit follows the space left by the tool strip and Save. The settings
           below the picture scroll with it, even while a crop is open. */}
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto max-lg:pointer-coarse:[container-type:size] max-lg:pointer-coarse:min-h-16">
        <div className="relative flex min-h-44 flex-1 items-center justify-center overflow-auto checkerboard p-4 max-lg:pointer-coarse:min-h-[min(100cqh,calc(45svh+1rem))] max-lg:pointer-coarse:p-2">
          <ReactCrop
            disabled={!cropping || compare}
            crop={cropPercent}
            aspect={aspect === "free" ? undefined : Number(aspect)}
            ruleOfThirds
            onChange={(_, percent) =>
              setCrop({
                x: (percent.x / 100) * current.width,
                y: (percent.y / 100) * current.height,
                w: (percent.width / 100) * current.width,
                h: (percent.height / 100) * current.height,
              })
            }
          >
            <canvas
              ref={viewRef}
              aria-label="Image editing canvas"
              className={cn(
                "object-contain",
                zoom === "fit"
                  ? "max-h-[45svh] max-w-full max-lg:pointer-coarse:max-h-[min(45svh,calc(100cqh-1rem))]"
                  : "max-w-none",
              )}
              style={zoom === "fit" ? undefined : { width: (preview.width * Number(zoom)) / 100 }}
            />
          </ReactCrop>
        </div>

        <div className={cn("grid shrink-0 gap-3 py-3 lg:grid-cols-2", edge)}>
          <div className="space-y-2">
            <Label className="text-xs text-muted-foreground">Size</Label>
            <div className="flex flex-wrap items-center gap-2">
              <Input
                value={resizeDraft?.w ?? String(current.width)}
                aria-label="Image width"
                inputMode="numeric"
                className="h-8 w-24 font-id text-xs"
                onChange={(e) => {
                  const w = e.target.value
                  setResizeDraft((prev) => ({
                    w,
                    h:
                      lockRatio && Number(w) > 0
                        ? String(Math.round((Number(w) / current.width) * current.height))
                        : (prev?.h ?? String(current.height)),
                  }))
                }}
              />
              <span className="text-xs text-muted-foreground">×</span>
              <Input
                value={resizeDraft?.h ?? String(current.height)}
                aria-label="Image height"
                inputMode="numeric"
                className="h-8 w-24 font-id text-xs"
                onChange={(e) => {
                  const h = e.target.value
                  setResizeDraft((prev) => ({
                    h,
                    w:
                      lockRatio && Number(h) > 0
                        ? String(Math.round((Number(h) / current.height) * current.width))
                        : (prev?.w ?? String(current.width)),
                  }))
                }}
              />
              <label className="flex items-center gap-1.5 text-hint text-muted-foreground">
                <Checkbox checked={lockRatio} onCheckedChange={(v) => setLockRatio(v === true)} />
                Lock ratio
              </label>
              <Button size="xs" variant="outline" onClick={applyResize}>
                Resize
              </Button>
            </div>
            <p className="text-hint text-muted-foreground">
              Now {current.width}×{current.height}
            </p>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <Label className="text-xs text-muted-foreground">
                <SettingsSliders className="mr-1 inline size-3" />
                Adjust
              </Label>
              <Button
                size="xs"
                variant="outline"
                disabled={filterFor(adjust) === "none"}
                onClick={applyAdjust}
              >
                <Sparkles className="size-3" />
                Apply
              </Button>
            </div>
            {(["brightness", "contrast", "saturate"] as const).map((key) => (
              <div key={key} className="flex items-center gap-2 max-lg:pointer-coarse:min-h-11">
                <span className="w-16 text-hint text-muted-foreground capitalize">{key}</span>
                <Slider
                  aria-label={key}
                  value={[adjust[key]]}
                  min={0}
                  max={200}
                  step={1}
                  className="flex-1"
                  onValueChange={([v]) => setAdjust((prev) => ({ ...prev, [key]: v }))}
                />
                <span className="numeric w-9 text-right text-hint text-muted-foreground">
                  {adjust[key]}%
                </span>
              </div>
            ))}
          </div>
        </div>
      </div>
      {conflict && <ImageConflict path={path} edge={edge} onReload={reload} />}
      <PaneFooter className={cn("flex-wrap gap-2 py-2 max-lg:pointer-coarse:flex-nowrap", edge)}>
        {touch && <div className="flex min-w-0 flex-1 flex-col truncate">{facts}</div>}
        <ImageExport
          touch={touch}
          name={path.split("/").pop() ?? ""}
          format={format}
          setFormat={setFormat}
          quality={quality}
          setQuality={setQuality}
          saving={saving}
          save={save}
        />
        <Button
          size="sm"
          // While a crop is drawn, Apply is the command.
          variant={cropping ? "outline" : "default"}
          onClick={() => save()}
          pending={saving}
          disabled={
            cropping ||
            (conflict &&
              withExtension(path.split("/").pop() ?? "", format) === path.split("/").pop())
          }
        >
          <FloppyDisk className="size-4" />
          {withExtension(path.split("/").pop() ?? "", format) === path.split("/").pop()
            ? "Save over original"
            : "Save converted copy"}
        </Button>
      </PaneFooter>
      {dialog}
    </div>
  )
}

/** Mount the edge observer with the tools, once the image has loaded. */
function ImageTools({ edge, children }: { edge: string; children: React.ReactNode }) {
  const { className, ...strip } = useEdgeFade<HTMLDivElement>()
  return (
    <PaneHeader
      {...strip}
      className={cn(
        "flex-wrap gap-1.5 max-lg:pointer-coarse:[scrollbar-width:none] max-lg:pointer-coarse:flex-nowrap max-lg:pointer-coarse:overflow-x-auto",
        edge,
        className,
      )}
    >
      {children}
    </PaneHeader>
  )
}

/** Someone else saved the picture meanwhile: what is on the server, beside the edits held here. */
function ImageConflict({
  path,
  edge,
  onReload,
}: {
  path: string
  edge: string
  onReload: () => void
}) {
  return (
    <div className={edge}>
      <Notice title="Image changed on the server" tone="warning" live="alert" className="my-2">
        <p>Your edits are kept. Save as a new file to keep both.</p>
        <div className="mt-2 flex flex-wrap gap-2">
          <Button size="sm" variant="outline" asChild>
            <a
              href={rawUrl(path, new Date().toISOString())}
              target="_blank"
              rel="noopener noreferrer"
            >
              Review current image
            </a>
          </Button>
          <Button size="sm" variant="outline" onClick={onReload}>
            Reload current image
          </Button>
        </div>
      </Notice>
    </div>
  )
}

/** Dimensions describe the visible bitmap. Unsaved edits belong to the working copy. */
function ImageFacts({
  preview,
  dirty,
  saved,
}: {
  preview: HTMLCanvasElement
  dirty: boolean
  saved: boolean
}) {
  return (
    <>
      <span className="numeric truncate text-hint text-muted-foreground">
        {preview.width} × {preview.height}
      </span>
      <span className="text-hint text-muted-foreground">
        {dirty ? "Unsaved edits" : saved ? "Saved" : "Original"}
      </span>
    </>
  )
}

/** Keep the copy and encoding fields together without wrapping Save over the canvas. */
function ImageExport({
  touch,
  name,
  format,
  setFormat,
  quality,
  setQuality,
  saving,
  save,
}: {
  touch: boolean
  name: string
  format: string
  setFormat: (value: string) => void
  quality: number
  setQuality: (value: number) => void
  saving: boolean
  save: (name: string) => void
}) {
  const [saveAs, setSaveAs] = useState("")
  const fields = (
    <>
      <Select
        value={format}
        onValueChange={setFormat}
        size="sm"
        aria-label="Image format"
        className="w-24"
      >
        <SelectItem value="image/png">PNG</SelectItem>
        <SelectItem value="image/jpeg">JPEG</SelectItem>
        <SelectItem value="image/webp">WebP</SelectItem>
      </Select>
      {format !== "image/png" && (
        <div className="flex items-center gap-2 max-lg:pointer-coarse:min-h-11">
          <span className="text-hint text-muted-foreground">Quality</span>
          <Slider
            aria-label="Export quality"
            value={[quality]}
            min={30}
            max={100}
            step={1}
            className="w-24"
            onValueChange={([v]) => setQuality(v)}
          />
          <span className="numeric w-8 text-hint text-muted-foreground">{quality}</span>
        </div>
      )}
      <Input
        value={saveAs}
        aria-label="Save image as"
        onChange={(e) => setSaveAs(e.target.value)}
        placeholder={name}
        className="h-8 w-44 font-id text-xs max-lg:pointer-coarse:w-full"
      />
      {!touch && <span className="flex-1" />}
      <Button
        size="sm"
        variant="outline"
        disabled={saving || !saveAs.trim() || saveAs.includes("/")}
        onClick={() => save(saveAs)}
      >
        Save as
      </Button>
    </>
  )
  if (!touch) return fields
  return (
    <Popover phoneTitle="Export image">
      <PopoverTrigger asChild>
        <Button size="sm" variant="outline">
          {format.slice(6).toUpperCase()}
          <span className="sr-only">Image export options</span>
          <ChevronDown />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" aria-label="Export image" className="flex flex-col gap-2">
        {fields}
      </PopoverContent>
    </Popover>
  )
}

function filterFor(adjust: ImageDraft["adjust"]) {
  const parts: string[] = []
  if (adjust.brightness !== 100) parts.push(`brightness(${adjust.brightness}%)`)
  if (adjust.contrast !== 100) parts.push(`contrast(${adjust.contrast}%)`)
  if (adjust.saturate !== 100) parts.push(`saturate(${adjust.saturate}%)`)
  return parts.length ? parts.join(" ") : "none"
}

/** Live preview, Apply and export must all render the same pixels. */
function drawAdjusted(
  ctx: CanvasRenderingContext2D,
  source: HTMLCanvasElement,
  adjust?: ImageDraft["adjust"],
) {
  const filter = adjust ? filterFor(adjust) : "none"
  if (!adjust || filter === "none") return ctx.drawImage(source, 0, 0)
  if (typeof ctx.filter === "string") {
    ctx.filter = filter
    ctx.drawImage(source, 0, 0)
    ctx.filter = "none"
    return
  }

  // Some browsers accept assignments to an unknown filter property without
  // changing the pixels. Match CSS order and clamp between operations.
  const brightness = adjust.brightness / 100
  const contrast = adjust.contrast / 100
  const saturation = adjust.saturate / 100
  const tone = new Float32Array(256)
  for (let i = 0; i < tone.length; i++) {
    const lit = Math.min(255, i * brightness)
    tone[i] = Math.max(0, Math.min(255, (lit - 127.5) * contrast + 127.5))
  }

  // Bound the temporary pixel buffer to about 4 MiB even for a large photo.
  const input = source.getContext("2d")!
  const rows = Math.max(1, Math.floor(1048576 / source.width))
  for (let y = 0; y < source.height; y += rows) {
    const pixels = input.getImageData(0, y, source.width, Math.min(rows, source.height - y))
    const { data } = pixels
    for (let i = 0; i < data.length; i += 4) {
      const r = tone[data[i]]
      const g = tone[data[i + 1]]
      const b = tone[data[i + 2]]
      // CSS saturate mixes each channel with luminance. Leave alpha alone.
      const gray = (1 - saturation) * (0.213 * r + 0.715 * g + 0.072 * b)
      data[i] = gray + saturation * r
      data[i + 1] = gray + saturation * g
      data[i + 2] = gray + saturation * b
    }
    ctx.putImageData(pixels, 0, y)
  }
}

/**
 * The format to save in, defaulting to the one the file already is.
 *
 * Anything the canvas cannot re-encode — an SVG, an ICO, an AVIF the browser
 * decodes but will not write — becomes a PNG, because silently writing a file
 * whose extension no longer matches its bytes is the worse outcome.
 */
function defaultFormat(path: string) {
  const ext = path.split(".").pop()?.toLowerCase()
  if (ext === "jpg" || ext === "jpeg") return "image/jpeg"
  if (ext === "webp") return "image/webp"
  return "image/png"
}

function withExtension(name: string, mime: string) {
  const existing = name.split(".").pop()?.toLowerCase()
  if (
    (mime === "image/jpeg" && (existing === "jpg" || existing === "jpeg")) ||
    (mime === "image/png" && existing === "png") ||
    (mime === "image/webp" && existing === "webp")
  )
    return name
  const ext = mime === "image/jpeg" ? "jpg" : mime === "image/webp" ? "webp" : "png"
  const dot = name.lastIndexOf(".")
  const stem = dot > 0 ? name.slice(0, dot) : name
  return `${stem}.${ext}`
}

function toBlob(canvas: HTMLCanvasElement, mime: string, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) =>
        blob ? resolve(blob) : reject(new Error("the browser could not encode this image")),
      mime,
      quality,
    )
  })
}
