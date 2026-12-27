"use client"

import * as React from "react"
import { Check, ChevronRight } from "@/components/icons"
import { DropdownMenu as DropdownMenuPrimitive } from "radix-ui"

import { cn } from "@/lib/utils"
import {
  menuDangerClasses,
  menuIndicatorClasses,
  menuItemClasses,
  menuLabelClasses,
  menuSeparatorClasses,
  menuShortcutClasses,
  menuSurfaceClasses,
} from "@/components/ui/menu-styles"
import { keepMovedFocus, useOverlayOpening } from "@/components/ui/popover"
import { useCollisionPadding, usePortalContainer } from "@/lib/portal-container"

const MenuContext = React.createContext<{ toggle: () => void; opens: number } | null>(null)

function DropdownMenu({
  open,
  defaultOpen = false,
  onOpenChange,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Root>) {
  const [localOpen, setLocalOpen] = React.useState(defaultOpen)
  const shown = open ?? localOpen
  const { opens } = useOverlayOpening(shown)
  function change(next: boolean) {
    if (open === undefined) setLocalOpen(next)
    onOpenChange?.(next)
  }
  return (
    <MenuContext.Provider value={{ toggle: () => change(!shown), opens }}>
      <DropdownMenuPrimitive.Root
        data-slot="dropdown-menu"
        open={shown}
        onOpenChange={change}
        {...props}
      />
    </MenuContext.Provider>
  )
}

function DropdownMenuPortal({
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Portal>) {
  return (
    <DropdownMenuPrimitive.Portal
      data-slot="dropdown-menu-portal"
      container={usePortalContainer()}
      {...props}
    />
  )
}

function DropdownMenuTrigger({
  onPointerDownCapture,
  onPointerCancel,
  onClick,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Trigger>) {
  // A menu in a short viewport can cover its trigger. Opening on touch-down
  // lets the release pick the item under the finger. Wait for a completed
  // tap instead. A scroll cancels it and mouse/keyboard keep Radix's handling.
  const menu = React.useContext(MenuContext)
  const tap = React.useRef(false)
  return (
    <DropdownMenuPrimitive.Trigger
      data-slot="dropdown-menu-trigger"
      {...props}
      onPointerDownCapture={(event) => {
        onPointerDownCapture?.(event)
        if (event.pointerType !== "touch") {
          tap.current = false
          return
        }
        tap.current =
          event.isPrimary && event.button === 0 && !event.ctrlKey && !event.defaultPrevented
        // Skip the primitive's press handler, but keep the native click.
        // WebKit drops it if pointerdown is cancelled.
        event.stopPropagation()
      }}
      onPointerCancel={(event) => {
        tap.current = false
        onPointerCancel?.(event)
      }}
      onClick={(event) => {
        const tapped = tap.current
        tap.current = false
        onClick?.(event)
        if (tapped && !event.defaultPrevented && !props.disabled) menu?.toggle()
      }}
    />
  )
}

function DropdownMenuContent({
  className,
  sideOffset = 4,
  collisionPadding = 8,
  // An optional handler forwarded as undefined must keep the focus handoff.
  onCloseAutoFocus = keepMovedFocus,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Content>) {
  const menu = React.useContext(MenuContext)
  return (
    <DropdownMenuPrimitive.Portal container={usePortalContainer()}>
      <DropdownMenuPrimitive.Content
        // Otherwise the fading menu treats the press that reopened it as an
        // outside press and immediately dismisses its replacement.
        key={menu?.opens}
        data-slot="dropdown-menu-content"
        // Radix names the menu after its trigger, including any hidden label for
        // another width. An explicit menu name should take precedence.
        {...(props["aria-label"] ? { "aria-labelledby": undefined } : {})}
        onCloseAutoFocus={onCloseAutoFocus}
        sideOffset={sideOffset}
        collisionPadding={useCollisionPadding(collisionPadding)}
        className={cn(
          menuSurfaceClasses,
          "max-h-[min(var(--radix-dropdown-menu-content-available-height),var(--menu-limit,100svh))] max-w-(--radix-dropdown-menu-content-available-width) origin-(--radix-dropdown-menu-content-transform-origin)",
          className,
        )}
        {...props}
      />
    </DropdownMenuPrimitive.Portal>
  )
}

function DropdownMenuGroup({ ...props }: React.ComponentProps<typeof DropdownMenuPrimitive.Group>) {
  return <DropdownMenuPrimitive.Group data-slot="dropdown-menu-group" {...props} />
}

/**
 * An item is body text, 13px, the size of the rows and fields around the menu
 * it opened from (§8). The 14px the generated menu shipped with was the rank
 * of an option's title inside a form, and `VerbMenu` had been overriding it
 * back down on every item it drew.
 */
function DropdownMenuItem({
  className,
  inset,
  variant = "default",
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Item> & {
  inset?: boolean
  variant?: "default" | "destructive"
}) {
  return (
    <DropdownMenuPrimitive.Item
      data-slot="dropdown-menu-item"
      data-inset={inset}
      data-variant={variant}
      className={cn(menuItemClasses, menuDangerClasses, "data-[inset]:pl-8", className)}
      {...props}
    />
  )
}

function DropdownMenuCheckboxItem({
  className,
  children,
  checked,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.CheckboxItem>) {
  return (
    <DropdownMenuPrimitive.CheckboxItem
      data-slot="dropdown-menu-checkbox-item"
      className={cn(menuItemClasses, "pr-8", className)}
      checked={checked}
      {...props}
    >
      <span className={menuIndicatorClasses}>
        <DropdownMenuPrimitive.ItemIndicator>
          <Check aria-hidden className="size-4" />
        </DropdownMenuPrimitive.ItemIndicator>
      </span>
      {children}
    </DropdownMenuPrimitive.CheckboxItem>
  )
}

function DropdownMenuRadioGroup({
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.RadioGroup>) {
  return <DropdownMenuPrimitive.RadioGroup data-slot="dropdown-menu-radio-group" {...props} />
}

function DropdownMenuRadioItem({
  className,
  children,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.RadioItem>) {
  return (
    <DropdownMenuPrimitive.RadioItem
      data-slot="dropdown-menu-radio-item"
      className={cn(menuItemClasses, "pr-8", className)}
      {...props}
    >
      <span className={menuIndicatorClasses}>
        <DropdownMenuPrimitive.ItemIndicator>
          <Check aria-hidden className="size-4" />
        </DropdownMenuPrimitive.ItemIndicator>
      </span>
      {children}
    </DropdownMenuPrimitive.RadioItem>
  )
}

/**
 * Menu groups use the same eyebrow as panel sections and sidebar
 * groups. At 14px medium, the heading competed with its 13px items
 * and looked like another row.
 *
 * A label set in mono is a literal — the table a context menu is about — and
 * small caps would corrupt it (§4 on the mono `Tag`), so it keeps its case.
 */
function DropdownMenuLabel({
  className,
  inset,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Label> & {
  inset?: boolean
}) {
  return (
    <DropdownMenuPrimitive.Label
      data-slot="dropdown-menu-label"
      data-inset={inset}
      className={cn(menuLabelClasses, className)}
      {...props}
    />
  )
}

function DropdownMenuSeparator({
  className,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Separator>) {
  return (
    <DropdownMenuPrimitive.Separator
      data-slot="dropdown-menu-separator"
      className={cn(menuSeparatorClasses, className)}
      {...props}
    />
  )
}

function DropdownMenuShortcut({ className, ...props }: React.ComponentProps<"span">) {
  return (
    <span
      data-slot="dropdown-menu-shortcut"
      className={cn(menuShortcutClasses, className)}
      {...props}
    />
  )
}

function DropdownMenuSub({ ...props }: React.ComponentProps<typeof DropdownMenuPrimitive.Sub>) {
  return <DropdownMenuPrimitive.Sub data-slot="dropdown-menu-sub" {...props} />
}

function DropdownMenuSubTrigger({
  className,
  inset,
  children,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.SubTrigger> & {
  inset?: boolean
}) {
  return (
    <DropdownMenuPrimitive.SubTrigger
      data-slot="dropdown-menu-sub-trigger"
      data-inset={inset}
      className={cn(
        menuItemClasses,
        "data-[inset]:pl-8 data-[state=open]:bg-menu-hover data-[state=open]:text-foreground",
        className,
      )}
      {...props}
    >
      {children}
      <ChevronRight className="ml-auto size-4" />
    </DropdownMenuPrimitive.SubTrigger>
  )
}

function DropdownMenuSubContent({
  className,
  collisionPadding = 8,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.SubContent>) {
  return (
    <DropdownMenuPrimitive.SubContent
      data-slot="dropdown-menu-sub-content"
      collisionPadding={useCollisionPadding(collisionPadding)}
      className={cn(
        menuSurfaceClasses,
        "max-h-(--radix-dropdown-menu-content-available-height) max-w-(--radix-dropdown-menu-content-available-width) origin-(--radix-dropdown-menu-content-transform-origin)",
        className,
      )}
      {...props}
    />
  )
}

export {
  DropdownMenu,
  DropdownMenuPortal,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuItem,
  DropdownMenuCheckboxItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubTrigger,
  DropdownMenuSubContent,
}
