import { cn } from "@/lib/utils"

/**
 * The acts of a danger zone, a hairline between each. The section they stand
 * in is the group and its red title says "careful" once, so the acts draw no
 * second frame and no red of their own.
 */
export function DangerRows({ children }: { children: React.ReactNode }) {
  return <div className="min-w-0 divide-y divide-hairline">{children}</div>
}

/**
 * One act of a danger zone: what it is done to (`mark`), its name, what it
 * costs in a sentence, what exactly it touches as data, and its one button
 * beside them — so the button is never a page's width from the sentence that
 * explains it.
 *
 * With no `action` the act cannot be taken here, or not yet: the row stays,
 * its title goes quiet, and its sentence says why or what comes first. An act
 * the reader's role cannot take is not drawn at all; that is the caller's.
 *
 * The consequence is a step above the data it touches: it is the line a
 * reader most needs before pressing.
 *
 * The title is an h3: the zone's own "Danger zone" is the section's h2.
 *
 * The act's own block is keyed on its name and on whether it can be taken,
 * so Stop turning into Start, or a held act getting its button, arrives
 * (§11) rather than being repainted. Only that block: `children` carries
 * what must outlive it, such as the confirmation the button opens.
 */
export function DangerRow({
  mark,
  title,
  sentence,
  facts,
  action,
  children,
}: {
  /** What the act is done to, drawn as itself: a product's logo, an engine's mark. */
  mark?: React.ReactNode
  title: string
  /** The consequence, in one sentence; or why the act cannot be taken. */
  sentence?: React.ReactNode
  /** What the act touches, as data under the sentence. */
  facts?: React.ReactNode
  /** The one button; none when the act cannot be taken. */
  action?: React.ReactNode
  children?: React.ReactNode
}) {
  return (
    <div data-slot="danger-row" className="min-w-0 py-4 first:pt-0 last:pb-0">
      <div
        key={`${title}-${action ? "open" : "held"}`}
        className={cn(
          "grid min-w-0 animate-rise gap-x-4 gap-y-3 sm:items-center",
          mark ? "grid-cols-start-main sm:grid-cols-start-main-end" : "sm:grid-cols-main-end",
        )}
      >
        {mark}
        <div className="min-w-0 space-y-1">
          <h3 className={cn("text-sm font-medium", !action && "text-muted-foreground")}>{title}</h3>
          {sentence && (
            <p className="max-w-prose text-body leading-relaxed text-muted-foreground">
              {sentence}
            </p>
          )}
          {facts && (
            <div className="space-y-0.5 pt-1 text-hint leading-relaxed text-muted-foreground">
              {facts}
            </div>
          )}
        </div>
        {action && (
          <div className={cn("flex max-sm:[&>*]:w-full", mark && "col-span-2 sm:col-span-1")}>
            {action}
          </div>
        )}
      </div>
      {children}
    </div>
  )
}
