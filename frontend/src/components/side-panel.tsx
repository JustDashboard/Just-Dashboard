"use client"

import { createContext, useContext, useRef, useState } from "react"
import { createPortal } from "react-dom"
import { cn } from "@/lib/utils"
import { keepSearchOpen } from "@/lib/keys"
import { useFocusReturn } from "@/hooks/use-focus-return"
import { usePhoneOverlay } from "@/hooks/use-phone-overlay"
import { useWorkspaceFocus } from "@/components/workspace/workspace"
import type { OverlaySize } from "@/components/modal"
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet"
import {
  OVERLAY_BODY,
  OVERLAY_FOOTER,
  OVERLAY_FORM,
  OVERLAY_HEADER,
} from "@/components/ui/overlay-styles"

/**
 * The overlay size names (`OverlaySize`, written at `components/modal.tsx`)
 * as a sheet's widths. A sheet is a column the height of the window, so each
 * step is wider than the dialog's of the same name: a sheet's `md` holds what
 * a dialog's `lg` does, with the room a column needs for its labels.
 */
const WIDTHS = {
  sm: "sm:max-w-lg",
  md: "sm:max-w-2xl",
  lg: "sm:max-w-3xl",
  xl: "sm:max-w-5xl",
} as const satisfies Record<OverlaySize, string>

/**
 * The sheet: a small add or edit form that opens over the page it belongs to,
 * such as a credential, a channel, a webhook or a mount.
 *
 * It is not where an item's detail goes. Since 0.8.7 an item's detail is a page
 * of its own, with its views in `?tab=` and a way back to its list
 * (docs/internal/frontend/standard.md, D9), and the address that opened a sheet
 * redirects to that page.
 *
 * Its header is the title and the actions, with no icon plot in front of them —
 * see the note at `PanelHeader`.
 *
 * Eight places opened a Sheet and each laid its own header out — some padded,
 * some not, some with the title in the body. They are one component now, so a
 * sheet opens the same way whichever page you came from, and the title and actions stay put
 * while you read a long form, provided a field still fits between them.
 *
 * **What goes inside one.** The frame being one component was not enough: the
 * deploy sheets each put a different body in it — a Select for a kind, a
 * `<legend>` in eyebrow caps for a group, Cancel on one and not the next — so
 * a sheet was still recognisable by which page opened it. The anatomy, in
 * order, which is `Modal`'s too (they are one idea pointed two ways):
 *
 *   1. A sheet that edits a thing that exists opens on that thing: its
 *      `ProductLogo size="sm"`, its name, and `FormFacts` under them. The
 *      title may carry the same small logo inline — the title node is already
 *      a row.
 *   2. A choice between kinds — a credential kind, a channel kind, a webhook's
 *      provider — is a `ChoiceGrid columns={2}` of `ChoiceCard`s with their
 *      `logo`, never a `Select`: a kind is picked by its mark (§16).
 *   3. Groups of fields are stacked `FormSection`s with a title,
 *      never an eyebrow `<legend>` quieter than the labels it heads (§8).
 *   4. Options are an `OptionList` of `OptionRow`s.
 *   5. The footer is Cancel (outline) and then the one command (brand),
 *      right-aligned the way `Modal`'s is. A line about what the command will
 *      do goes first with `mr-auto`, so it takes the left and pushes the
 *      buttons to the edge — `FormNote` or a hint `<span>`. A body that
 *      brings its own command — a form that opens in two sheets, a step whose
 *      command changes as it goes — puts it there with `SidePanelFooter`,
 *      after the sheet's own Cancel, rather than drawing a second foot in
 *      the body.
 */
export function SidePanel({
  open,
  onOpenChange,
  onBack,
  backLabel,
  title,
  description,
  actions,
  footer,
  size,
  initialFocus = "first",
  onCloseAutoFocus,
  bodyClassName,
  className,
  children,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Phone Back normally dismisses like Escape. A draft can be put aside instead. */
  onBack?: () => void
  /** Preserve a step's specific name when the phone header takes over its Back button. */
  backLabel?: string
  title: React.ReactNode
  /** Read to a screen reader, never drawn. */
  description?: React.ReactNode
  actions?: React.ReactNode
  footer?: React.ReactNode
  /** How much the sheet holds, by the overlays' one vocabulary; `lg` if left out. */
  size?: OverlaySize
  /**
   * Where the keyboard lands when the sheet opens, as `Modal`'s does. A form
   * wants its first field; one whose first field already holds a sensible
   * value wants the body, because landing in it selects that value.
   * A history starts on the heading so its verbs are a separate choice.
   */
  initialFocus?: "first" | "body" | "heading"
  onCloseAutoFocus?: React.ComponentProps<typeof SheetContent>["onCloseAutoFocus"]
  bodyClassName?: string
  className?: string
  children: React.ReactNode
}) {
  const heading = useRef<HTMLHeadingElement>(null)
  const body = useRef<HTMLDivElement>(null)
  const surface = usePhoneOverlay(open, onBack ?? (() => onOpenChange(false)), body)
  const restoreFocus = useWorkspaceFocus()
  const returnFocus = useFocusReturn(open)
  const [slot, setSlot] = useState<HTMLElement | null>(null)
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        ref={surface}
        side="right"
        onBack={onBack}
        backLabel={backLabel}
        onEscapeKeyDown={keepSearchOpen}
        className={cn(
          "top-[calc(var(--overlay-top,0px)+var(--panel-inset))] right-[calc(env(safe-area-inset-right,0px)+var(--panel-inset))] bottom-auto h-[calc(var(--overlay-height,100dvh)-2*var(--panel-inset))] w-[calc(100%-env(safe-area-inset-left,0px)-env(safe-area-inset-right,0px)-2*var(--panel-inset))] gap-0 p-0",
          WIDTHS[size ?? "lg"],
          OVERLAY_FORM,
          className,
        )}
        onCloseAutoFocus={(event) => {
          onCloseAutoFocus?.(event)
          if (!event.defaultPrevented && restoreFocus?.()) event.preventDefault()
          // Opened by state, a panel has no trigger for Radix to hand the
          // keyboard back to: it goes to what opened the panel.
          returnFocus(event)
        }}
        onOpenAutoFocus={
          initialFocus === "first"
            ? undefined
            : (event) => {
                event.preventDefault()
                const target = initialFocus === "heading" ? heading : body
                target.current?.focus({ preventScroll: true })
              }
        }
      >
        <SheetHeader className={OVERLAY_HEADER}>
          <div className="flex min-w-0 items-start">
            <div className="min-w-0 flex-1">
              <SheetTitle
                ref={heading}
                tabIndex={initialFocus === "heading" ? -1 : undefined}
                className="flex min-w-0 flex-wrap items-center gap-2 text-title leading-tight outline-none"
              >
                {title}
              </SheetTitle>
              {/* Not drawn — see the note in components/modal.tsx. Kept as
                  the accessible description Radix asks for. */}
              {description && (
                <SheetDescription className="sr-only">{description}</SheetDescription>
              )}
            </div>
          </div>
          {actions && <div className="flex flex-wrap items-center gap-2 pt-2">{actions}</div>}
        </SheetHeader>

        <div
          ref={body}
          tabIndex={initialFocus === "body" ? -1 : undefined}
          className={cn(OVERLAY_BODY, bodyClassName ?? "p-4")}
        >
          <FooterSlot.Provider value={{ node: slot }}>{children}</FooterSlot.Provider>
        </div>

        <div
          data-overlay-footer=""
          className={cn(
            OVERLAY_FOOTER,
            // No footer of its own and nothing brought into it: no room for one.
            !footer && "has-[>[data-slot=side-panel-footer]:empty]:hidden",
          )}
        >
          {footer}
          <div ref={setSlot} data-slot="side-panel-footer" className="contents" />
        </div>
      </SheetContent>
    </Sheet>
  )
}

const FooterSlot = createContext<{ node: HTMLElement | null } | undefined>(undefined)

/** Whether this is drawn inside a `SidePanel`, whose footer `SidePanelFooter` can reach. */
export function useInSidePanel() {
  return useContext(FooterSlot) !== undefined
}

/**
 * A command the body brings with it, drawn in the sheet's footer after the
 * sheet's own. A form whose submit lands here is outside the form in the
 * document, so the button names it with `form`.
 */
export function SidePanelFooter({ children }: { children: React.ReactNode }) {
  const slot = useContext(FooterSlot)
  return slot?.node ? createPortal(children, slot.node) : null
}
