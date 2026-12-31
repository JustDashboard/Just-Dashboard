"use client"

import { useImperativeHandle, useRef, useState } from "react"
import { AnimatePresence, motion } from "@/lib/motion-library"
import { IconAction, PlainActions } from "@/components/icon-action"
import { ArrowUp, Cross, Image as ImageGlyph } from "@/components/icons"
import { Spinner } from "@/components/loading"
import { BorderBeam } from "@/components/ui/border-beam"
import { cn } from "@/lib/utils"
import {
  MAX_IMAGES,
  imageFiles,
  imageSource,
  prepareImage,
  takeImages,
  type PastedImage,
} from "@/components/assistant/agent/images"
import { ImageLightbox } from "@/components/image-lightbox"

/**
 * AI Elements' `prompt-input`, reduced to what this product sends: one question,
 * and, where `acceptImages` says, images with it. A screenshot is pasted into the
 * box, dropped on the frame or picked with the toolbar's first button, and waits
 * above the words as a thumbnail with a way to take it out; a press on the
 * thumbnail opens it large, to check it is the right one. An image alone is a
 * question. A frame with the box and a toolbar under it, so what it is asked with
 * — the model, how much it may do — sits beside the press that asks. A beam runs
 * round the frame while it works (§11's `BorderBeam`: work is happening in here),
 * fading in and out rather than switching.
 *
 * Focus draws nothing here. The box is the page's one place to type and the caret
 * blinking in it is the whole answer to "is it ready": a ring or a lit border round
 * a frame that is always there only covered the words. The buttons in the toolbar
 * keep their ring for the keyboard. A press anywhere on the frame's own ground puts
 * the caret in the box.
 *
 * While it works the box still takes a question: Enter, or the arrow that joins
 * Stop beside it, sends it to wait its turn (`onAsk` either way; the chat queues
 * it). Stop keeps its place at the corner the whole time. `ref.put` hands words
 * and images back into the box, after what is already in it.
 */
export interface PromptHandle {
  /** Words and images back into the box, after what it already holds. */
  put: (question: string, images: PastedImage[]) => void
}

export function PromptInput({
  ref,
  busy,
  disabled,
  placeholder,
  label,
  note,
  toolbar,
  onAsk,
  onStop,
  acceptImages = false,
  imagesNote,
  maxLength = 4000,
  rows = 2,
  className,
}: {
  ref?: React.Ref<PromptHandle>
  /** It is answering: the corner is Stop, and what is sent waits its turn. */
  busy: boolean
  /** Nothing can be asked yet; what is typed waits. */
  disabled?: boolean
  placeholder: string
  label: string
  /** The line above the box: something the reader should know before asking. */
  note?: React.ReactNode
  toolbar?: React.ReactNode
  onAsk: (question: string, images: PastedImage[]) => void
  onStop: () => void
  /** Images may be pasted, dropped or picked, and go with the question. */
  acceptImages?: boolean
  /** Said above the box while images wait to be sent. */
  imagesNote?: React.ReactNode
  maxLength?: number
  rows?: number
  className?: string
}) {
  const [question, setQuestion] = useState("")
  const [images, setImages] = useState<PastedImage[]>([])
  // Images still being made small, drawn as tiles that wait.
  const [reading, setReading] = useState(0)
  const lastImage = useRef(Promise.resolve())
  const [problem, setProblem] = useState("")
  const [dragging, setDragging] = useState(false)
  // The image opened large, by its place among those waiting.
  const [viewing, setViewing] = useState<number>()
  const box = useRef<HTMLTextAreaElement>(null)
  const picker = useRef<HTMLInputElement>(null)
  const ready = !disabled && reading === 0 && (question.trim() !== "" || images.length > 0)
  useImperativeHandle(
    ref,
    () => ({
      put: (words, back) => {
        setQuestion((held) => [held.trim(), words].filter(Boolean).join("\n\n"))
        const all = [...images, ...back]
        if (all.length > MAX_IMAGES) setProblem(`A question carries at most ${MAX_IMAGES} images.`)
        setImages(all.slice(0, MAX_IMAGES))
        box.current?.focus()
      },
    }),
    [images],
  )
  const send = () => {
    if (!ready) return
    onAsk(question.trim(), images)
    setQuestion("")
    setImages([])
    setProblem("")
  }
  const add = (files: File[]) => {
    const { taken, left } = takeImages(images.length + reading, files)
    setProblem(left > 0 ? `A question carries at most ${MAX_IMAGES} images.` : "")
    if (taken.length === 0) return
    setReading((n) => n + taken.length)
    for (const file of taken) {
      // Decode in parallel, but number previews in selection order across picks and pastes.
      // A failed read must also wait its turn so the next image cannot jump the queue.
      lastImage.current = Promise.allSettled([lastImage.current, prepareImage(file)]).then(
        ([, result]) => {
          if (result.status === "fulfilled") {
            setImages((held) => (held.length < MAX_IMAGES ? [...held, result.value] : held))
          } else {
            const err: unknown = result.reason
            setProblem(err instanceof Error ? err.message : "That image could not be read.")
          }
          setReading((n) => n - 1)
        },
      )
    }
  }
  return (
    <form
      data-slot="prompt-input"
      className={cn("shrink-0 space-y-2 px-3 pt-1 pb-3", className)}
      onSubmit={(event) => {
        event.preventDefault()
        send()
      }}
    >
      {note}
      {images.length > 0 && imagesNote}
      {problem && (
        <p role="alert" data-slot="prompt-problem" className="px-1 text-hint text-destructive">
          {problem}
        </p>
      )}
      {/* eslint-disable-next-line jsx-a11y/no-static-element-interactions -- a press on the frame's own ground puts the caret in the box; the box is what a keyboard reaches */}
      <div
        data-slot="prompt-frame"
        data-dragging={dragging || undefined}
        className={cn(
          "relative cursor-text rounded-group border border-field-edge bg-field transition-colors",
          dragging && "border-ring",
        )}
        onMouseDown={(event) => {
          // The frame's own ground and the toolbar's gaps are the box's too; a
          // control in the toolbar keeps its press.
          const target = event.target as HTMLElement
          // A press in the opened image's dialog reaches here through React, from
          // outside the frame: it is the dialog's.
          if (
            !event.currentTarget.contains(target) ||
            target === box.current ||
            target.closest("button, a, input, [role='combobox'], [data-slot='prompt-images']")
          )
            return
          event.preventDefault()
          box.current?.focus()
        }}
        onDragOver={(event) => {
          if (!acceptImages || !event.dataTransfer.types.includes("Files")) return
          event.preventDefault()
          setDragging(true)
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(event) => {
          setDragging(false)
          if (!acceptImages) return
          const files = imageFiles(event.dataTransfer.files)
          if (files.length === 0) return
          event.preventDefault()
          add(files)
        }}
      >
        <AnimatePresence>
          {busy && (
            <motion.div
              key="beam"
              aria-hidden
              className="pointer-events-none absolute inset-0 rounded-inherit"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.25 }}
            >
              <BorderBeam size={96} duration={4} />
            </motion.div>
          )}
        </AnimatePresence>
        {(images.length > 0 || reading > 0) && (
          <ul data-slot="prompt-images" className="flex flex-wrap gap-2 px-3 pt-3">
            <AnimatePresence initial={false} mode="popLayout">
              {images.map((image, at) => (
                <motion.li
                  key={image.id}
                  layout
                  data-slot="prompt-image"
                  className="flex items-center gap-1"
                  initial={{ opacity: 0, scale: 0.9 }}
                  animate={{ opacity: 1, scale: 1 }}
                  exit={{ opacity: 0, scale: 0.9 }}
                  transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
                >
                  <button
                    type="button"
                    aria-label={`Open image ${at + 1}`}
                    title="Open it large"
                    data-slot="prompt-image-open"
                    className="block cursor-zoom-in overflow-hidden rounded-md border border-hairline focus-ring"
                    onClick={() => setViewing(at)}
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element -- a data address of a thumbnail made here: nothing for Next to optimise */}
                    <img
                      src={image.src}
                      alt=""
                      className="block size-14 object-cover transition-[filter] duration-150 hover:brightness-90"
                    />
                  </button>
                  <IconAction
                    type="button"
                    size="icon-xs"
                    label={`Remove image ${at + 1}`}
                    className="text-muted-foreground pointer-coarse:size-11"
                    onClick={(event) => {
                      setImages((held) => held.filter((one) => one.id !== image.id))
                      // The focused control is leaving. Return keyboard users to the
                      // draft without summoning a phone keyboard on a tap.
                      if (event.detail === 0) box.current?.focus({ preventScroll: true })
                    }}
                  >
                    <Cross />
                  </IconAction>
                </motion.li>
              ))}
              {Array.from({ length: reading }, (_, at) => (
                <motion.li
                  key={`reading-${at}`}
                  layout
                  aria-label="Reading an image"
                  className="grid size-14 place-items-center rounded-md bg-fill"
                  initial={{ opacity: 0, scale: 0.9 }}
                  animate={{ opacity: 1, scale: 1 }}
                  exit={{ opacity: 0 }}
                  transition={{ duration: 0.16 }}
                >
                  <Spinner className="text-muted-foreground" />
                </motion.li>
              ))}
            </AnimatePresence>
          </ul>
        )}
        <textarea
          ref={box}
          data-slot="prompt-box"
          aria-label={label}
          placeholder={placeholder}
          value={question}
          maxLength={maxLength}
          rows={rows}
          // eslint-disable-next-line design-system/tokens -- the frame is the field and the caret its focus mark; a ring would box the words
          className="block field-sizing-content max-h-48 min-h-14 w-full resize-none border-0 bg-transparent px-3.5 pt-3 pb-1 text-base leading-relaxed caret-foreground outline-none placeholder:text-muted-foreground sm:text-body"
          onChange={(event) => setQuestion(event.target.value)}
          onPaste={(event) => {
            if (!acceptImages) return
            const files = imageFiles(
              Array.from(event.clipboardData.items, (item) =>
                item.kind === "file" ? item.getAsFile() : null,
              ),
            )
            if (files.length === 0) return
            // A screenshot comes alone; an image copied from a page brings its words
            // too, which still paste as words.
            if (!event.clipboardData.getData("text/plain")) event.preventDefault()
            add(files)
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault()
              send()
            }
          }}
        />
        {/* The four tools need four 44px touch targets. If the column cannot
            fit the two send controls as well, keep those together at the end. */}
        <div className="flex min-w-0 flex-wrap items-center justify-end gap-1.5 px-2 pb-2 pointer-coarse:gap-1 pointer-coarse:px-1.5 pointer-coarse:py-1">
          <div className="@container/prompt-tools flex min-w-0 flex-1 items-center gap-1 pointer-coarse:min-w-44">
            {acceptImages && (
              <>
                <IconAction
                  type="button"
                  label="Add an image"
                  tooltip="Add an image, or paste one"
                  data-slot="prompt-add-image"
                  disabled={images.length + reading >= MAX_IMAGES}
                  className="text-muted-foreground"
                  onClick={() => picker.current?.click()}
                >
                  <ImageGlyph aria-hidden />
                </IconAction>
                <input
                  ref={picker}
                  type="file"
                  accept="image/png,image/jpeg,image/gif,image/webp"
                  multiple
                  hidden
                  data-slot="prompt-image-picker"
                  onChange={(event) => {
                    add(imageFiles(event.target.files ?? []))
                    event.target.value = ""
                  }}
                />
              </>
            )}
            {toolbar}
          </div>
          {/* Sent while it answers, a question waits its turn; Stop stays where it is. */}
          <PlainActions className="gap-1.5">
            {busy && ready && (
              <IconAction
                type="submit"
                size="icon-sm"
                variant="default"
                data-slot="prompt-queue"
                label="Ask when it finishes"
                className="shrink-0 animate-rise rounded-full"
              >
                <ArrowUp aria-hidden className="size-4 [&_path]:stroke-[2.5]" />
              </IconAction>
            )}
            <AskButton busy={busy} ready={ready} onStop={onStop} />
          </PlainActions>
        </div>
      </div>
      {acceptImages && (
        <ImageLightbox
          images={images.map((image, at) => ({
            src: imageSource(image),
            placeholder: image.src,
            width: image.width,
            height: image.height,
            alt: images.length > 1 ? `Image ${at + 1} to send` : "The image to send",
          }))}
          at={viewing !== undefined && viewing < images.length ? viewing : undefined}
          onAt={setViewing}
          onClose={() => setViewing(undefined)}
        />
      )}
    </form>
  )
}

/**
 * One round button that is Ask while it is quiet and Stop while it works, as the
 * chat apps people know draw it: an arrow up on the command's blue to send, a
 * square on the text's own colour to stop. The glyph crosses over in place, so the
 * press under the pointer is never a different button that jumped in; the name is
 * the word, since there is none to read.
 */
function AskButton({ busy, ready, onStop }: { busy: boolean; ready: boolean; onStop: () => void }) {
  return (
    <IconAction
      type={busy ? "button" : "submit"}
      size="icon-sm"
      // The command's face is a picture over the ground, so Stop does not start from it.
      variant={busy ? "ghost" : "default"}
      data-slot="prompt-send"
      data-state={busy ? "stop" : "ask"}
      label={busy ? "Stop" : "Ask"}
      className={cn(
        "relative shrink-0 rounded-full transition-[background-color,color,opacity] duration-200 disabled:opacity-40",
        busy &&
          "bg-foreground text-background hover:bg-foreground/85 hover:text-background active:bg-foreground/75",
      )}
      disabled={!busy && !ready}
      onClick={
        busy
          ? (event) => {
              event.preventDefault()
              onStop()
            }
          : undefined
      }
    >
      <AnimatePresence mode="popLayout" initial={false}>
        <motion.span
          key={busy ? "stop" : "ask"}
          aria-hidden
          className="flex items-center justify-center"
          initial={{ opacity: 0, scale: 0.6 }}
          animate={{ opacity: 1, scale: 1 }}
          exit={{ opacity: 0, scale: 0.6 }}
          transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
        >
          {busy ? (
            <span className="block size-2.5 rounded-xs bg-current" />
          ) : (
            <ArrowUp className="size-4 [&_path]:stroke-[2.5]" />
          )}
        </motion.span>
      </AnimatePresence>
    </IconAction>
  )
}
