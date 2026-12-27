"use client"

import { Check } from "@/components/icons"
import { cn } from "@/lib/utils"
import { BackLink, type Back } from "@/components/page"

/**
 * The flow register (§16).
 *
 * The reading register draws a page that *reports*: flat, hairlined, and loud
 * only where a figure is. It is right for the Overview and wrong for a screen
 * that is asking the reader a question, because the compensations it hands
 * back for removing decoration — a 24px figure, a tone on a reading, a Status
 * dot — all require the page to have numbers on it. A chooser has few, and
 * spends them at the wrong rung: /deploy/new rendered four counts at 11px
 * inside panel headers and fired the 24px step exactly once, on its own
 * two-word title. That is the whole reason this file exists.
 *
 * §15 pass 2 applies here too. Put a count beside the choice it informs
 * and give a measurement its own reading line.
 *
 * What a flow screen has that a reading page does not:
 *
 *   a question rather than a name, at the page's own rank;
 *   a spine saying which of the steps this is;
 *   exactly one surface carrying depth — the thing being decided right now;
 *   exactly one brand command — the thing that advances;
 *   a choice drawn as something you pick, with its edge answering the pointer.
 *
 * And what it still does not get: no glass, no glow, no gradient ground, no
 * hover-transform, no shadow on anything that is not the focused surface, no
 * pill, no badge, no icon plate. The bans in §2, §4 and §14 are not relaxed
 * here — §16 buys depth and response, and nothing else.
 */

/**
 * The head of a flow screen: where you are, what is being asked, and how far
 * through you are.
 *
 * The question is the `h1`. It is not a sentence under the page's name —
 * that is the caption §5 removed from every page in the product, and putting
 * one back at a rank invented for it is how the ladder grew thirteen sizes the
 * first time. The step count lives in the eyebrow, where the reading register
 * already puts "which part of the product is this".
 *
 * `back` is the way out to the list the new thing will join, drawn as every
 * page's back link (`BackLink`) above the question. It was a link passed as
 * the eyebrow, so it took the eyebrow's capitals on one flow ("REMOTE
 * DESKTOP") and undid them by hand on the other ("System users").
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
      <div className="flex min-w-0 flex-wrap items-end justify-between gap-x-6 gap-y-3">
        <div className="min-w-0 space-y-1.5">
          {back && (
            <p className="flex min-w-0 text-body text-muted-foreground">
              <BackLink href={back.href}>{back.label}</BackLink>
            </p>
          )}
          {eyebrow && <p className="eyebrow">{eyebrow}</p>}
          <h1 className="min-w-0 text-2xl leading-tight font-semibold tracking-tight text-balance wrap-anywhere">
            {question}
          </h1>
        </div>
        {actions && (
          <div className="flex max-w-full shrink-0 flex-wrap items-center gap-2">{actions}</div>
        )}
      </div>
      {steps}
      {/* One pixel, and the only gradient in the product: it marks the head of
          a sequence on a page where every other separation is also a hairline.
          A spine is already that mark, and more explicitly — drawing both put
          three rules in a hundred pixels, each saying the same thing more
          faintly than the one above it. */}
      {!steps && <div aria-hidden className="h-px w-full flow-rule" />}
    </div>
  )
}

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
  const long = steps.length > 3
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
                  done && "bg-flow-lit",
                  here && "bg-brand",
                  !done && !here && "bg-meter-track",
                )}
              />
              <span
                className={cn(
                  "flex min-w-0 items-center gap-1 truncate text-hint transition-colors",
                  long ? "@max-xs/steps:sr-only" : "@max-3xs/steps:sr-only",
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
              className={cn("flex min-w-0 flex-col gap-1.5", here ? "flex-[2]" : "flex-1")}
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
            long ? "@max-xs/steps:flex" : "@max-3xs/steps:flex",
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
 * The one surface on a flow screen that carries depth.
 *
 * §2 says nothing lifts, and the reason is that forty-nine surfaces all
 * claiming the foreground is a page with no foreground. One does not have that
 * problem: a flow screen has exactly one thing being decided at a time, and
 * this is it. Its ground sits between the page and its choices. It takes
 * the strong edge and `shadow-sm` — the smallest step, and the only place
 * outside a popover, a dropdown and a dialog that takes any.
 *
 * **One per screen.** A second one is two foregrounds, which is none.
 */
export function FlowPanel({ className, children, ...props }: React.ComponentProps<"section">) {
  return (
    <section
      data-slot="flow-panel"
      className={cn(
        "flex min-w-0 flex-col overflow-hidden rounded-xl border border-border-strong bg-flow-surface shadow-sm",
        // A sticky footer belongs to the page scroller. Hidden would make the panel its scroller.
        "max-xl:has-data-[slot=sticky-flow-footer]:overflow-clip max-xl:[&_:focus-visible]:scroll-mb-(--flow-footer)",
        className,
      )}
      {...props}
    >
      {children}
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
    panel.style.setProperty("--flow-footer", inline ? "0px" : `calc(${height}px + 0.5rem)`)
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

/** Keep a flow's commands or options in reach while its choices scroll below xl. */
export function StickyFlowFooter({ className, ...props }: React.ComponentPropsWithoutRef<"div">) {
  return (
    <div
      ref={measureFooter}
      data-slot="sticky-flow-footer"
      className={cn(
        "shrink-0 [--flow-footer:0px] max-xl:bottom-0 max-xl:z-sticky max-xl:bg-flow-surface max-xl:not-data-inline:sticky",
        // Count the home indicator or open docks in the measured height while
        // pinned. Cancel that space at the natural end of the clipped panel.
        "max-xl:-mb-(--flow-edge) max-xl:[--flow-edge:max(var(--safe-bottom),var(--bottom-stack,0px))] max-xl:after:block max-xl:after:h-(--flow-edge)",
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
        "flex min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-3",
        className,
      )}
    >
      <h2 className="min-w-0 text-title font-semibold tracking-tight wrap-anywhere">{title}</h2>
      {actions && <div className="flex max-w-full flex-wrap items-center gap-2">{actions}</div>}
    </div>
  )
}

/**
 * The body of a focused surface.
 *
 * Register B keeps its own body rather than borrowing `PanelBody`: that one
 * decides its padding from `group-data-[plain]/panel`, a group a `FlowPanel`
 * deliberately does not declare, so the coupling would work only by accident
 * and would break the first time either file moved.
 */
export function FlowPanelBody({
  className,
  flush,
  ...props
}: React.ComponentProps<"div"> & { flush?: boolean }) {
  return (
    <div
      data-slot="flow-panel-body"
      className={cn("min-w-0", flush ? "" : "p-4", className)}
      {...props}
    />
  )
}

/**
 * The foot of a flow screen: the one command that advances it, and the ways
 * out beside it.
 *
 * The command is a `Button` with no variant — the brand face — and there is
 * exactly one. A flow screen whose primary action is an outline button is the
 * defect this register was written for: the Git tab shipped with both of its
 * buttons `variant="outline"`, so the page's only blue was a 14px icon on the
 * active tab and nothing on it looked pressable.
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
        "flex min-w-0 flex-wrap items-center justify-end gap-x-6 gap-y-3 border-t border-hairline px-4 py-3",
        className,
      )}
    >
      {/* The note yields the row, not the command. It was `mr-auto` on a bare
          paragraph in a wrapping row, so a sentence long enough to crowd three
          buttons pushed the *last* of them — the command — onto a line of its
          own, under the two ways out. The note shrinks and wraps; the buttons
          stay together unless their own group is wider than the panel. */}
      {note && <p className="min-w-0 flex-1 basis-48 text-hint text-muted-foreground">{note}</p>}
      <div className="flex max-w-full shrink-0 flex-wrap items-center justify-end gap-x-3 gap-y-2">
        {secondary}
        {children}
      </div>
    </div>
  )
}
