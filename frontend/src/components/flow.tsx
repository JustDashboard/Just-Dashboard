"use client"

import { Check } from "@/components/icons"
import { cn } from "@/lib/utils"
import { BackLink, type Back } from "@/components/page"
import { GROUP, InGroup } from "@/components/panel"

/**
 * The flow register (§16).
 *
 * The reading register draws a page that *reports*, loud only where a figure
 * is. It is right for the Overview and wrong for a screen that is asking the
 * reader a question and has few figures to be loud with. That is the whole
 * reason this file exists.
 *
 * §15 pass 2 applies here too. Put a count beside the choice it informs
 * and give a measurement its own reading line.
 *
 * What a flow screen has that a reading page does not:
 *
 *   a question rather than a name, at the page's own rank;
 *   a spine saying which of the steps this is;
 *   exactly one group that is the thing being decided right now;
 *   exactly one brand command — the thing that advances;
 *   a choice drawn as something you pick, with its ground answering the pointer.
 *
 * The group is opaque, as all content is. The only glass here is the bar that
 * floats over the choices while they scroll (`StickyFlowFooter`).
 */

/**
 * The head of a flow screen: where you are, what is being asked, and how far
 * through you are.
 *
 * The question is the `h1`, not a sentence under the page's name (§5). The
 * step count lives in the eyebrow, where the reading register already puts
 * "which part of the product is this".
 *
 * `back` is the way out to the list the new thing will join, drawn as every
 * page's back link (`BackLink`) above the question.
 */
export function FlowHeader({
  back,
  eyebrow,
  question,
  actions,
  steps,
  className,
}: {
  back?: Back
  /** Where this sits — "New project", and the step, if there is a sequence. */
  eyebrow?: React.ReactNode
  /** What the screen is asking. A question, not a label for itself. */
  question: React.ReactNode
  actions?: React.ReactNode
  steps?: React.ReactNode
  className?: string
}) {
  return (
    <div data-slot="flow-header" className={cn("flex min-w-0 flex-col gap-4", className)}>
      {/* On a phone the actions stand at the end of the way back's line, as a
          navigation bar's do, rather than on a line of their own under the
          question. */}
      <div
        className={cn(
          "flex min-w-0 flex-wrap items-end justify-between gap-x-6 gap-y-3",
          back && actions && "max-sm:grid max-sm:grid-cols-main-end max-sm:gap-y-0",
        )}
      >
        <div
          className={cn(
            "min-w-0 space-y-1.5",
            back && actions && "max-sm:contents max-sm:[&>:not(:first-child)]:col-span-full",
          )}
        >
          {back && (
            <p className="flex min-w-0 text-body text-muted-foreground">
              <BackLink href={back.href}>{back.label}</BackLink>
            </p>
          )}
          {eyebrow && <p className="eyebrow">{eyebrow}</p>}
          <h1 className="min-w-0 text-page font-bold text-balance wrap-anywhere">{question}</h1>
        </div>
        {actions && (
          <div
            className={cn(
              "flex max-w-full shrink-0 flex-wrap items-center gap-2",
              back && "max-sm:col-start-2 max-sm:row-start-1 max-sm:self-start",
            )}
          >
            {actions}
          </div>
        )}
      </div>
      {steps}
    </div>
  )
}

// Where the names no longer fit beside each other, by how many there are: the
// names step aside and the current one takes a line of its own.
const ASIDE = {
  phone: "@max-sm/steps:sr-only",
  "large-text": "@max-xs/steps:sr-only",
  words: "@max-3xs/steps:sr-only",
} as const
const NAMED = {
  phone: "@max-sm/steps:flex",
  "large-text": "@max-xs/steps:flex",
  words: "@max-3xs/steps:flex",
} as const

/**
 * The spine: which step this is, what is behind it, what is left.
 *
 * Drawn as segments of a rule with their names under them, the way
 * `deploy/run-pipeline.tsx` draws the seven stages of a release — so the
 * screen where a project is planned and the screen where it is built say
 * "where we are" the same way.
 *
 * Deliberately **not** numbered circles. A filled circle under 32px with a
 * character in it is the shape §4 deleted from this product, and
 * `tests/browser/design-system.spec.ts` fails any page that renders one. The
 * count belongs in words in the eyebrow ("Step 2 of 3"), where it can be read
 * rather than decoded.
 */
export function FlowSteps({
  steps,
  current,
  className,
}: {
  steps: { key: string; label: string }[]
  /** Index of the step being worked on. Everything before it is done. */
  current: number
  className?: string
}) {
  // At large text sizes even a short name can be wider than its segment.
  // Keep every step in the list and give the current name the whole line.
  // Five names do not fit a phone's line either, so there they step aside sooner.
  const room = steps.length > 4 ? "phone" : steps.length > 3 ? "large-text" : "words"
  return (
    <div className="@container/steps min-w-0">
      <ol
        data-slot="flow-steps"
        aria-label="Progress"
        className={cn("flex min-w-0 gap-3 @max-xs/steps:gap-1.5", className)}
      >
        {steps.map((step, index) => {
          const done = index < current
          const here = index === current
          // A reading, not navigation. A completed step is not a link back:
          // going back to the source on this flow throws the draft away — that
          // is what Configure's own "Change source" is for, and it says so —
          // and a progress mark that silently discards minutes of work the
          // moment it is mistaken for a breadcrumb is the worst kind of
          // affordance. The spine says where you are and nothing else.
          const label = (
            <>
              <span
                aria-hidden
                className={cn(
                  "block h-0.5 w-full rounded-sm transition-colors",
                  done && "bg-flow-lit forced-colors:bg-[CanvasText]",
                  here && "bg-brand forced-colors:bg-[Highlight]",
                  !done && !here && "bg-meter-track forced-colors:bg-[GrayText]",
                )}
              />
              <span
                className={cn(
                  "flex min-w-0 items-center gap-1 truncate text-hint transition-colors",
                  ASIDE[room],
                  here ? "font-medium text-foreground" : "text-muted-foreground",
                )}
              >
                {/* Not on a phone, where a finished step is a fifth of the
                  width and the check left "Runti…": its lit rule already says
                  it is done, and the word is what names the sequence. */}
                {done && <Check aria-hidden className="size-3 shrink-0 text-brand max-sm:hidden" />}
                <span className="truncate">{step.label}</span>
              </span>
            </>
          )
          return (
            <li
              key={step.key}
              // The current step is the one worth room on a phone; the rest
              // keep their rule and let their name shrink.
              className={cn("flex min-w-0 flex-col gap-1.5", here ? "flex-[1.4]" : "flex-1")}
              aria-current={here ? "step" : undefined}
            >
              {label}
            </li>
          )
        })}
      </ol>
      {steps[current] && (
        <div
          aria-hidden
          className={cn(
            "mt-1.5 hidden items-baseline justify-between gap-2 text-hint",
            NAMED[room],
          )}
        >
          <span className="min-w-0 font-medium wrap-anywhere">{steps[current].label}</span>
          <span className="shrink-0 text-muted-foreground">
            {current + 1} of {steps.length}
          </span>
        </div>
      )}
    </div>
  )
}

/**
 * The group a flow screen is about: the one thing being decided right now.
 *
 * It is a group like any other, on the same ground. What makes it the
 * foreground is that it is the only one, so **one per screen**: a second one
 * is two foregrounds, which is none.
 */
export function FlowPanel({ className, children, ...props }: React.ComponentProps<"section">) {
  return (
    <section
      data-slot="flow-panel"
      className={cn(
        "flex min-w-0 flex-col overflow-hidden",
        GROUP,
        // A sticky footer belongs to the page scroller. Hidden would make the panel its scroller.
        "max-xl:has-data-[slot=sticky-flow-footer]:overflow-clip max-xl:[&_:focus-visible]:scroll-mb-(--flow-footer)",
        // What the floating footer clears at the foot of the screen: the home indicator or the
        // docks. Kept here, so the space it takes is measured in one place.
        "[--flow-edge:max(var(--safe-bottom),var(--bottom-stack,0px))]",
        className,
      )}
      {...props}
    >
      <InGroup>{children}</InGroup>
    </section>
  )
}

// The note can wrap and the Git options can open. Keep the measured space local
// to this panel, including its nested pickers. Page scroll padding alone leaves
// keyboard focus under the footer in WebKit.
function measureFooter(footer: HTMLDivElement | null) {
  const panel = footer?.closest<HTMLElement>('[data-slot="flow-panel"]')
  if (!footer || !panel) return
  const scroller =
    panel.closest<HTMLElement>("[data-workspace-shell-scroll]") ?? document.documentElement
  const viewport = window.visualViewport
  const measure = () => {
    const height = footer.offsetHeight
    const available = Math.min(scroller.clientHeight, viewport?.height ?? window.innerHeight)
    // A wrapping command bar must leave room to read and select the rows.
    // In a narrow column keep it in flow even after a selection hides its note.
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize)
    const inline = panel.clientWidth < 16 * rem || height > 0.4 * available
    footer.toggleAttribute("data-inline", inline)
    panel.style.setProperty(
      "--flow-footer",
      inline ? "0px" : `calc(${height}px + var(--flow-edge) + 1rem)`,
    )
  }
  const observer = new ResizeObserver(measure)
  observer.observe(footer)
  observer.observe(panel)
  observer.observe(scroller)
  viewport?.addEventListener("resize", measure)
  measure()
  return () => {
    viewport?.removeEventListener("resize", measure)
    observer.disconnect()
    panel.style.removeProperty("--flow-footer")
  }
}

/**
 * Keep a flow's commands or options in reach while its choices scroll below xl.
 *
 * There it is a glass bar that floats a little above the foot of the screen,
 * and comes to rest inside the group's own foot once the choices end.
 */
export function StickyFlowFooter({ className, ...props }: React.ComponentPropsWithoutRef<"div">) {
  return (
    <div
      ref={measureFooter}
      data-slot="sticky-flow-footer"
      className={cn(
        "shrink-0 [--flow-footer:0px] max-xl:not-data-inline:glass-bar",
        // The glass keeps its light where the bar is even when a caller takes the bar out of its
        // pinned place: containment stands in for the position the light is placed by.
        "max-xl:not-data-inline:sticky max-xl:not-data-inline:bottom-[calc(var(--flow-edge)+0.5rem)] max-xl:not-data-inline:z-sticky max-xl:not-data-inline:m-2 max-xl:not-data-inline:contain-layout",
        // Its corners follow the panel's: the same curve, less the space between them.
        "max-xl:not-data-inline:rounded-[calc(var(--radius-group)-0.5rem)]",
        // Even above and below what it holds, and no taller than that: it covers the choices.
        "max-xl:not-data-inline:[--foot-y:0.625rem]",
        className,
      )}
      {...props}
    />
  )
}

/** The head of a focused surface: its name, and whatever states it. */
export function FlowPanelHeader({
  title,
  actions,
  className,
}: {
  title: React.ReactNode
  actions?: React.ReactNode
  className?: string
}) {
  return (
    <div
      data-slot="flow-panel-header"
      className={cn(
        "flex min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-2 px-5 pt-4 pb-2",
        className,
      )}
    >
      <h2 className="min-w-0 text-title font-semibold wrap-anywhere">{title}</h2>
      {actions && <div className="flex max-w-full flex-wrap items-center gap-2">{actions}</div>}
    </div>
  )
}

/**
 * The body of a focused surface.
 *
 * Its own part rather than `PanelBody`: that one decides its padding from the
 * panel around it, which a `FlowPanel` is not.
 */
export function FlowPanelBody({
  className,
  flush,
  ...props
}: React.ComponentProps<"div"> & { flush?: boolean }) {
  return (
    <div
      data-slot="flow-panel-body"
      className={cn(
        "min-w-0",
        // From xl it is the scroller, and its choices dissolve before the commands under it.
        flush ? "" : "p-5 xl:scroll-fade [[data-slot=flow-panel-header]+&]:pt-2",
        className,
      )}
      {...props}
    />
  )
}

/**
 * The foot of a flow screen: the one command that advances it, and the ways
 * out beside it.
 *
 * The command is a `Button` with no variant — the brand face — and there is
 * exactly one. A flow screen whose primary action is a grey button has
 * nothing on it that looks like the way forward.
 */
export function FlowActions({
  children,
  secondary,
  note,
  className,
}: {
  /** The one command. */
  children: React.ReactNode
  /** Back, cancel, save-without-deploying: drawn before it, quieter. */
  secondary?: React.ReactNode
  /** What the command is about to do, where that is not obvious from its word. */
  note?: React.ReactNode
  className?: string
}) {
  return (
    <div
      data-slot="flow-actions"
      className={cn(
        "flex min-w-0 flex-wrap items-center justify-end gap-x-6 gap-y-2 px-5 pt-[var(--foot-y,0.5rem)] pb-[var(--foot-y,1rem)]",
        className,
      )}
    >
      {/* The note yields the row, not the command. It was `mr-auto` on a bare
          paragraph in a wrapping row, so a sentence long enough to crowd three
          buttons pushed the *last* of them — the command — onto a line of its
          own, under the two ways out. The note shrinks and wraps; the buttons
          stay together unless their own group is wider than the panel. */}
      {note && <p className="min-w-0 flex-1 basis-48 text-hint text-muted-foreground">{note}</p>}
      {/* On a phone they share the whole line, as a dialog's do (OVERLAY_FOOTER). */}
      <div className="flex max-w-full shrink-0 flex-wrap items-center justify-end gap-x-3 gap-y-2 max-sm:w-full max-sm:gap-x-2 max-sm:[&>[data-slot=button]:not([data-size^=icon])]:flex-auto">
        {secondary}
        {children}
      </div>
    </div>
  )
}
