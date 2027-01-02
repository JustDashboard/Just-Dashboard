"use client"

import * as React from "react"
import { Check, ChevronDown, ChevronUp } from "@/components/icons"
import { Select as SelectPrimitive } from "radix-ui"

import { cn } from "@/lib/utils"
import { useMediaQuery } from "@/lib/breakpoints"
import { usePhoneOverlay } from "@/hooks/use-phone-overlay"
import { usePhoneScreen } from "@/hooks/use-mobile"
import { useFieldControl } from "@/components/form"
import { Button } from "@/components/ui/button"
import { DestinationHeader } from "@/components/ui/destination-header"
import { fieldSurface } from "@/components/ui/input"
import { MenuItemText } from "@/components/ui/menu-item-text"
import {
  menuFrameClasses,
  menuIndicatorClasses,
  menuItemClasses,
  menuLabelClasses,
  menuSeparatorClasses,
  menuSurfaceClasses,
} from "@/components/ui/menu-styles"
import { useCollisionPadding, usePortalContainer } from "@/lib/portal-container"

type SelectProps = Pick<
  React.ComponentProps<typeof SelectPrimitive.Root>,
  "value" | "onValueChange" | "disabled" | "children"
> &
  Pick<
    React.ComponentProps<typeof SelectTrigger>,
    "id" | "size" | "className" | "autoFocus" | "style"
  > &
  React.AriaAttributes & {
    placeholder?: React.ReactNode
    /** A mark or label that stays beside the current choice. */
    leading?: React.ReactNode
    /** Override the selected item's text, e.g. for an unavailable credential. */
    displayValue?: React.ReactNode
    align?: "start" | "end"
    contentClassName?: string
    /** Only for switching sections of a page. Field choices stay local. */
    phoneTitle?: string
  }

function Select({ phoneTitle, ...props }: SelectProps) {
  return phoneTitle ? (
    <SectionSelect phoneTitle={phoneTitle} {...props} />
  ) : (
    <SelectField {...props} />
  )
}

function SectionSelect({ phoneTitle, ...props }: SelectProps & { phoneTitle: string }) {
  const phone = usePhoneScreen()
  const [open, setOpen] = React.useState(false)
  const back = () => setOpen(false)
  const surface = usePhoneOverlay(phone && open, back)
  const resizing = React.useRef(false)
  React.useEffect(() => {
    if (!open || !phone) return
    // Radix closes a positioned select synchronously on window resize.
    // A section screen can stay mounted through a rotation. Ignore only
    // the close from that resize. A tap or Escape afterwards must work.
    let frame = 0
    const remember = () => {
      resizing.current = true
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        resizing.current = false
      })
    }
    window.addEventListener("resize", remember, true)
    return () => {
      window.removeEventListener("resize", remember, true)
      cancelAnimationFrame(frame)
      resizing.current = false
    }
  }, [open, phone])
  return (
    <SelectField
      {...props}
      open={open}
      onOpenChange={(next) => {
        if (!next && resizing.current) {
          resizing.current = false
          return
        }
        setOpen(next)
      }}
      screen={phone ? { title: phoneTitle, surface, back } : undefined}
    />
  )
}

type SectionScreen = { title: string; surface: React.Ref<HTMLDivElement>; back: () => void }

/** The field owns the control. Its children are the choices in the menu. */
function SelectField({
  value,
  onValueChange,
  disabled,
  children,
  placeholder,
  leading,
  displayValue,
  align,
  contentClassName,
  open,
  onOpenChange,
  screen,
  ...trigger
}: SelectProps & {
  open?: boolean
  onOpenChange?: (next: boolean) => void
  screen?: SectionScreen
}) {
  return (
    <SelectPrimitive.Root
      open={open}
      onOpenChange={onOpenChange}
      data-slot="select"
      value={value}
      disabled={disabled}
      onValueChange={(next) => {
        // Radix's hidden native select reports "" when a saved option is
        // missing. Forwarding it would make a discarded form dirty again.
        if (next !== "") onValueChange?.(next)
      }}
    >
      <SelectTrigger {...trigger} {...(screen && { "aria-haspopup": "dialog" as const })}>
        {leading}
        <SelectPrimitive.Value data-slot="select-value" placeholder={placeholder}>
          {displayValue}
        </SelectPrimitive.Value>
      </SelectTrigger>
      <SelectContent align={align} className={contentClassName} screen={screen}>
        {children}
      </SelectContent>
    </SelectPrimitive.Root>
  )
}

function SelectGroup({ ...props }: React.ComponentProps<typeof SelectPrimitive.Group>) {
  return <SelectPrimitive.Group data-slot="select-group" {...props} />
}

/**
 * The select's text is the field's text: the 14px body, and 16px on a phone
 * or under a finger, where `Input` goes to 16 for iOS's sake. It was one size
 * throughout, so a `FieldRow` of an `Input` and a `Select` read in two sizes
 * side by side (§8). The phone size is the variant rather than the base so
 * that a toolbar's compact select, which passes `text-xs`, keeps it from `sm`
 * up under a mouse.
 *
 * It holds a value, so it looks like the field it stands beside: the field's
 * fill, corner and soft edge, not a button's capsule. It is still a `Button`
 * for its heights and press box, with no variant's face.
 */
function SelectTrigger({
  className,
  size = "default",
  children,
  ...rest
}: React.ComponentProps<typeof SelectPrimitive.Trigger> & {
  size?: "sm" | "default"
}) {
  // Inside a `Field`: its id, its hint and error ids, and whether it is wrong.
  const props = useFieldControl(rest)
  return (
    <SelectPrimitive.Trigger asChild {...props}>
      <Button
        data-slot="select-trigger"
        variant={null}
        size={size === "sm" ? "sm" : "default"}
        className={cn(
          // Radix leaves a hidden 1px native control after the button. Keep it
          // at the start of the form so WebKit's native arrow and option text
          // cannot extend the scrollable area from the button's far edge.
          "[&+select[aria-hidden=true]]:start-0 [&+select[aria-hidden=true]]:appearance-none",
          fieldSurface,
          "w-fit min-w-0 justify-between rounded-lg text-body font-normal active:scale-100! data-[placeholder]:text-faint *:data-[slot=select-value]:flex *:data-[slot=select-value]:min-w-0 *:data-[slot=select-value]:items-center *:data-[slot=select-value]:gap-2 *:data-[slot=select-value]:truncate *:data-[slot=select-value]:text-start *:data-[slot=select-value]:not-has-[*]:block max-sm:h-11 max-sm:text-base pointer-coarse:text-base [&_svg:not([class*='text-'])]:text-muted-foreground",
          size === "sm" && "max-sm:h-10",
          className,
        )}
      >
        {children}
        {/* Turned by its own trigger's state: `in-data-[state=open]` matched any
            open ancestor, so every select in a dialog or a sheet pointed up shut. */}
        <SelectPrimitive.Icon asChild>
          <ChevronDown
            aria-hidden
            className="size-4 transition-transform duration-150 motion-reduce:transition-none [[data-state=open]>&]:rotate-180"
          />
        </SelectPrimitive.Icon>
      </Button>
    </SelectPrimitive.Trigger>
  )
}

function SelectContent({
  className,
  children,
  screen,
  position = "popper",
  align = "start",
  sideOffset = 4,
  collisionPadding = 8,
  ...props
}: React.ComponentProps<typeof SelectPrimitive.Content> & { screen?: SectionScreen }) {
  // Radix scrolls the focused option back into view whenever an edge
  // arrow mounts. On touch that undoes a swipe to the end of a long list.
  const touch = useMediaQuery("(pointer: coarse)")
  return (
    <SelectPrimitive.Portal container={usePortalContainer()}>
      <SelectPrimitive.Content
        data-slot="select-content"
        ref={screen?.surface}
        data-phone-screen={screen && "destinations"}
        {...(screen && { role: "dialog", "aria-modal": true, "aria-label": screen.title })}
        onKeyDown={
          screen
            ? (event) => {
                // Radix keeps Tab inside the select. A screen has one additional
                // stop outside the list, and arrows still move between options.
                if (event.key !== "Tab") return
                event.preventDefault()
                const root = event.currentTarget
                const back = root.querySelector("button")
                if (document.activeElement !== back) {
                  back?.focus()
                  return
                }
                const enabled = '[role="option"]:not([data-disabled])'
                const option =
                  root.querySelector<HTMLElement>(`${enabled}[data-state="checked"]`) ??
                  root.querySelector<HTMLElement>(enabled)
                option?.focus()
              }
            : undefined
        }
        className={cn(
          // As a phone's page it is opaque, like every other page there.
          screen ? `${menuFrameClasses} bg-ground` : menuSurfaceClasses,
          // A shorter list can cap its height without overriding the space
          // left above or below the trigger, just like a dropdown.
          "relative max-h-[min(var(--radix-select-content-available-height),var(--menu-limit,100svh))] max-w-(--radix-select-content-available-width)",
          position === "popper" && "[--menu-min:var(--radix-select-trigger-width)]",
          className,
          screen && "fixed min-w-0 overflow-hidden",
        )}
        position={position}
        align={align}
        sideOffset={sideOffset}
        collisionPadding={useCollisionPadding(collisionPadding)}
        {...props}
      >
        {screen && (
          <DestinationHeader
            title={screen.title}
            back={<Button type="button" variant="ghost" size="icon" onClick={screen.back} />}
          />
        )}
        {!touch && !screen && <SelectScrollUpButton />}
        <SelectPrimitive.Viewport
          {...(screen && { role: "listbox", "aria-label": screen.title })}
          className={cn("w-full scroll-my-1", screen && "min-h-0 overscroll-contain px-3 py-2")}
        >
          {children}
        </SelectPrimitive.Viewport>
        {!touch && !screen && <SelectScrollDownButton />}
      </SelectPrimitive.Content>
    </SelectPrimitive.Portal>
  )
}

/** A group's name in the list, as the eyebrow that names a group everywhere else. */
function SelectLabel({ className, ...props }: React.ComponentProps<typeof SelectPrimitive.Label>) {
  return (
    <SelectPrimitive.Label
      data-slot="select-label"
      className={cn(menuLabelClasses, className)}
      {...props}
    />
  )
}

/** Keep metadata below its name and out of the value copied into the trigger. */
function SelectItem({
  className,
  children,
  hint,
  ...props
}: React.ComponentProps<typeof SelectPrimitive.Item> & { hint?: React.ReactNode }) {
  return (
    <SelectPrimitive.Item
      data-slot="select-item"
      className={cn(
        menuItemClasses,
        "w-full pr-8 [&_[data-slot=select-item-text]]:flex [&_[data-slot=select-item-text]]:min-w-0 [&_[data-slot=select-item-text]]:items-center [&_[data-slot=select-item-text]]:gap-2",
        className,
      )}
      {...props}
    >
      <span data-slot="select-item-indicator" className={menuIndicatorClasses}>
        <SelectPrimitive.ItemIndicator>
          <Check aria-hidden className="size-4" />
        </SelectPrimitive.ItemIndicator>
      </span>
      <MenuItemText hint={hint}>
        <SelectPrimitive.ItemText data-slot="select-item-text">{children}</SelectPrimitive.ItemText>
      </MenuItemText>
    </SelectPrimitive.Item>
  )
}

function SelectSeparator({
  className,
  ...props
}: React.ComponentProps<typeof SelectPrimitive.Separator>) {
  return (
    <SelectPrimitive.Separator
      data-slot="select-separator"
      className={cn(menuSeparatorClasses, className)}
      {...props}
    />
  )
}

function SelectScrollUpButton({
  className,
  ...props
}: React.ComponentProps<typeof SelectPrimitive.ScrollUpButton>) {
  return (
    <SelectPrimitive.ScrollUpButton
      data-slot="select-scroll-up-button"
      className={cn("flex items-center justify-center py-1", className)}
      {...props}
    >
      <ChevronUp className="size-4" />
    </SelectPrimitive.ScrollUpButton>
  )
}

function SelectScrollDownButton({
  className,
  ...props
}: React.ComponentProps<typeof SelectPrimitive.ScrollDownButton>) {
  return (
    <SelectPrimitive.ScrollDownButton
      data-slot="select-scroll-down-button"
      className={cn("flex items-center justify-center py-1", className)}
      {...props}
    >
      <ChevronDown className="size-4" />
    </SelectPrimitive.ScrollDownButton>
  )
}

export { Select, SelectGroup, SelectItem, SelectLabel, SelectSeparator }
