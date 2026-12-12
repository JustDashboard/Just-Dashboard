"use client"

import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react"
import { External } from "@/components/icons"
import { forgeMediaUrl } from "@/hooks/use-github"
import { isForgeMedia } from "@/lib/markdown"
import { cn } from "@/lib/utils"
import { ImageLightbox } from "@/components/image-lightbox"

type Media = { src: string; alt: string }

/** Opening the lightbox on a picture, and saying a picture has loaded as one. */
const Lightbox = createContext<{
  open: (src: string) => void
  loaded: (src: string) => void
} | null>(null)

const VIDEO = /\.(mp4|webm|mov)(\?|$)/i

/**
 * One picture or video from a description, the way GitHub would have drawn it.
 *
 * Only GitHub's media hosts are drawn, through this server (`forgeMediaUrl`),
 * and everything else, or a file GitHub would not hand over, stays the link it
 * was written as: the words are never worse than they were. An upload's address
 * does not say what it is, so it is tried as a picture and then as a video.
 */
export function MediaImage({
  src,
  alt,
  fill,
  sameTab = false,
}: Media & {
  fill?: boolean
  /** A picture left as its link opens in this tab, with no arrow out (`Markdown`'s `sameTab`). */
  sameTab?: boolean
}) {
  const lightbox = useContext(Lightbox)
  const [kind, setKind] = useState<"image" | "video" | "link">(() =>
    !isForgeMedia(src) ? "link" : VIDEO.test(src) ? "video" : "image",
  )
  const [loaded, setLoaded] = useState(false)

  if (kind === "link") {
    return (
      <a
        href={src}
        {...(sameTab
          ? { rel: "noopener noreferrer" }
          : { target: "_blank", rel: "noreferrer noopener" })}
        className="inline-flex max-w-full items-center gap-1 text-foreground underline decoration-muted-foreground/60 underline-offset-2 hover:decoration-foreground"
      >
        {!sameTab && <External aria-hidden className="size-3.5 shrink-0" />}
        <span className="truncate">{alt || "Open the image"}</span>
      </a>
    )
  }
  if (kind === "video") {
    return (
      <video
        controls
        preload="metadata"
        aria-label={alt || "Video"}
        src={forgeMediaUrl(src)}
        onError={() => setKind("link")}
        className="block max-h-[32rem] w-full rounded-lg border border-hairline bg-surface-sunken"
      />
    )
  }
  return (
    <button
      type="button"
      aria-label={alt ? `Enlarge ${alt}` : "Enlarge the image"}
      onClick={() => lightbox?.open(src)}
      className={cn(
        "inline-block max-w-full cursor-zoom-in overflow-hidden rounded-lg border border-hairline align-top focus-ring",
        // The image's own frame is its placeholder until it loads.
        // eslint-disable-next-line design-system/tokens
        !loaded && "min-h-32 w-full animate-pulse bg-surface-sunken",
        fill && "w-full",
      )}
    >
      {/* eslint-disable-next-line @next/next/no-img-element -- our own route, already sized */}
      <img
        src={forgeMediaUrl(src)}
        alt={alt}
        loading="lazy"
        onLoad={() => {
          setLoaded(true)
          lightbox?.loaded(src)
        }}
        onError={() => setKind(VIDEO.test(src) ? "link" : "video")}
        className={cn("block h-auto max-h-[32rem] max-w-full", fill && "w-full object-contain")}
      />
    </button>
  )
}

/** Pictures alone in a paragraph: side by side where there is room, as a before and an after are. */
export function MediaGrid({ children, count }: { children: React.ReactNode; count: number }) {
  return (
    <div className="@container">
      <div className={cn("grid gap-2", count > 1 && "@lg:grid-cols-2")}>{children}</div>
    </div>
  )
}

/**
 * Enlarging a picture, and stepping through the rest of the body from it. A
 * screenshot in a 400px column is a thumbnail of what the author meant to show.
 *
 * It steps only through what has loaded as a picture. A recording is drawn as
 * a video, and an upload's address does not say which it is until the picture
 * fails, so a gallery of every address offered recordings as broken pictures.
 * The one shown is held by its address, so a picture that loads while the
 * lightbox is open joins the walk without moving it.
 *
 * The page loads a picture only as it comes near, and one in a closed fold not
 * at all, so opening the lightbox asks for the rest of the body's pictures
 * itself: each joins the walk once it loads as one, and a recording never does.
 */
export function MediaLightbox({ media, children }: { media: Media[]; children: React.ReactNode }) {
  const [shown, setShown] = useState<string>()
  const [pictures, setPictures] = useState<ReadonlySet<string>>(() => new Set())
  const loaded = useCallback(
    (src: string) => setPictures((known) => (known.has(src) ? known : new Set(known).add(src))),
    [],
  )
  const value = useMemo(() => ({ open: setShown, loaded }), [loaded])
  const opened = shown !== undefined
  useEffect(() => {
    if (!opened) return
    const probes = media
      .filter((item) => isForgeMedia(item.src) && !VIDEO.test(item.src))
      .map((item) => {
        const probe = new Image()
        probe.onload = () => loaded(item.src)
        probe.src = forgeMediaUrl(item.src)
        return probe
      })
    return () => {
      for (const probe of probes) {
        probe.onload = null
        probe.removeAttribute("src")
      }
    }
  }, [opened, media, loaded])
  const gallery = media.filter((item) => pictures.has(item.src) || item.src === shown)
  const at = gallery.findIndex((item) => item.src === shown)
  return (
    <Lightbox.Provider value={value}>
      {children}
      <ImageLightbox
        images={gallery.map((item) => ({
          src: forgeMediaUrl(item.src),
          alt: item.alt,
          original: item.src,
        }))}
        at={at < 0 ? undefined : at}
        onAt={(index) => setShown(gallery[index]?.src)}
        onClose={() => setShown(undefined)}
      />
    </Lightbox.Provider>
  )
}
