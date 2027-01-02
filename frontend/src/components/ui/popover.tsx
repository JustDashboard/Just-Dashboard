"use client"

import * as React from "react"
import { Popover as PopoverPrimitive } from "radix-ui"

import { cn } from "@/lib/utils"
import { keepSearchOpen } from "@/lib/keys"
import { usePhoneScreen } from "@/hooks/use-mobile"
import { Modal } from "@/components/modal"
import { popoverSurfaceClasses } from "@/components/ui/menu-styles"
import { useCollisionPadding, usePortalContainer } from "@/lib/portal-container"

/**
 * Whether a closed popover may hand the focus back to its trigger. Radix does
 * that when the content unmounts, which is after its fade, and unconditionally:
 * Escape on one popover and a press on another within the fade, and the first
 * took the focus back out of the second as it left, which closed the second.
 * The focus goes back only when it has nowhere else to be — on the page's body,
 * because it was inside the content that just left. A reader who has moved on
 * keeps the focus where they put it.
 */
export function keepMovedFocus(event: Event) {
  const active = document.activeElement
  if (active && active !== document.body) event.preventDefault()
}

// Radix keeps closing content mounted for its exit animation. Give each new
// opening a fresh focus scope and dismissal layer, even during that exit.
// Count during render so the content gets its key in the render that opens it.
export function useOverlayOpening(open: boolean, screen = false) {
  const [state, setState] = React.useState({ open, opens: open ? 1 : 0, screen })
  // A field being edited must stay mounted as the keyboard or rotation
  // changes the available space. Choose its frame once per opening.
  if (state.open !== open)
    setState({ open, opens: state.opens + (open ? 1 : 0), screen: open ? screen : state.screen })
  return state
}

type PopoverProps = React.ComponentProps<typeof PopoverPrimitive.Root> & {
  /** Give a task a page on a phone. Short lists and hints remain anchored. */
  phoneTitle?: string
  /** Keep a named return path when the phone header replaces the one inside a popover. */
  phoneBackLabel?: string
}

const OpenContext = React.createContext<
  | (ReturnType<typeof useOverlayOpening> & {
      title?: string
      backLabel?: string
      id: string
      change: (open: boolean) => void
    })
  | null
>(null)

function Popover(props: PopoverProps) {
  return props.phoneTitle ? <TaskPopover {...props} /> : <PopoverRoot {...props} />
}

function TaskPopover(props: PopoverProps) {
  const phone = usePhoneScreen()
  return <PopoverRoot {...props} phone={phone} />
}

/**
 * Radix keeps a closed popover's content mounted while it fades out, with its
 * role and its words, so for a moment after Escape the page held two dialogs —
 * the one closing and the one just opened — and anything that asked for "the
 * dialog" found both. The content reads whether it is open from here and
 * leaves the accessibility tree the moment it closes; the fade is only paint.
 */
function PopoverRoot({
  open,
  defaultOpen = false,
  onOpenChange,
  phoneTitle,
  phoneBackLabel,
  phone = false,
  ...props
}: PopoverProps & { phone?: boolean }) {
  const [own, setOwn] = React.useState(defaultOpen)
  const shown = open ?? own
  const id = React.useId()
  const state = useOverlayOpening(shown, phone)
  function change(next: boolean) {
    if (open === undefined) setOwn(next)
    onOpenChange?.(next)
  }
  return (
    <OpenContext.Provider
      value={{ ...state, id, title: phoneTitle, backLabel: phoneBackLabel, change }}
    >
      <PopoverPrimitive.Root data-slot="popover" open={shown} onOpenChange={change} {...props} />
    </OpenContext.Provider>
  )
}

function PopoverTrigger({
  onClick,
  ...props
}: React.ComponentProps<typeof PopoverPrimitive.Trigger>) {
  const state = React.useContext(OpenContext)
  return (
    <PopoverPrimitive.Trigger
      data-slot="popover-trigger"
      {...(state?.screen && state.open && { "aria-controls": state.id })}
      onClick={(event) => {
        onClick?.(event)
        if (state?.title && !state.open && !event.defaultPrevented)
          event.currentTarget.focus({ preventScroll: true })
      }}
      {...props}
    />
  )
}

function PopoverContent({
  ref,
  className,
  align = "center",
  sideOffset = 4,
  collisionPadding = 8,
  onCloseAutoFocus,
  onEscapeKeyDown,
  ...props
}: React.ComponentProps<typeof PopoverPrimitive.Content> & { "data-slot"?: string }) {
  const state = React.useContext(OpenContext)
  const container = usePortalContainer()
  const padding = useCollisionPadding(collisionPadding)
  const returnFocus = (event: Event) => {
    onCloseAutoFocus?.(event)
    if (!event.defaultPrevented) keepMovedFocus(event)
  }
  if (state?.screen && state.title) {
    return (
      <Modal
        key={state.opens}
        id={state.id}
        open={state.open}
        onOpenChange={state.change}
        title={state.title}
        backLabel={state.backLabel}
        onClick={props.onClick}
        onOpenAutoFocus={props.onOpenAutoFocus}
        onCloseAutoFocus={returnFocus}
        onEscapeKeyDown={onEscapeKeyDown}
        bodyClassName="p-0"
      >
        <div
          {...Object.fromEntries(
            Object.entries(props).filter(([name]) => name.startsWith("data-")),
          )}
          ref={ref}
          data-screen-content=""
          data-slot={props["data-slot"] ?? "popover-content"}
          className={cn("min-w-0 p-4", className, "max-h-none w-full max-w-none rounded-none")}
          role="presentation"
          onPointerDown={props.onPointerDown}
          onContextMenu={props.onContextMenu}
          onKeyDown={props.onKeyDown}
        >
          {props.children}
        </div>
      </Modal>
    )
  }
  return (
    <PopoverPrimitive.Portal container={container}>
      <PopoverPrimitive.Content
        ref={ref}
        // A fresh content for every opening. Opened again during its fade-out,
        // Radix kept the closing content and did not move the focus into it, so
        // a reader who reopened quickly typed into nothing and Enter chose the
        // row the last search had left active. A new key mounts a new focus
        // scope, which takes the focus as a first opening does.
        key={state?.opens}
        data-slot="popover-content"
        aria-hidden={state?.open === false ? true : undefined}
        onEscapeKeyDown={(event) => {
          onEscapeKeyDown?.(event)
          keepSearchOpen(event)
        }}
        onCloseAutoFocus={returnFocus}
        align={align}
        sideOffset={sideOffset}
        collisionPadding={padding}
        className={cn(popoverSurfaceClasses, "w-72", className)}
        {...props}
      />
    </PopoverPrimitive.Portal>
  )
}

function PopoverAnchor({ ...props }: React.ComponentProps<typeof PopoverPrimitive.Anchor>) {
  return <PopoverPrimitive.Anchor data-slot="popover-anchor" {...props} />
}

function PopoverHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="popover-header"
      className={cn("flex flex-col gap-1 text-sm", className)}
      {...props}
    />
  )
}

function PopoverTitle({ className, ...props }: React.ComponentProps<"h2">) {
  return <div data-slot="popover-title" className={cn("font-medium", className)} {...props} />
}

function PopoverDescription({ className, ...props }: React.ComponentProps<"p">) {
  return (
    <p
      data-slot="popover-description"
      className={cn("text-muted-foreground", className)}
      {...props}
    />
  )
}

export {
  Popover,
  PopoverTrigger,
  PopoverContent,
  PopoverAnchor,
  PopoverHeader,
  PopoverTitle,
  PopoverDescription,
}
