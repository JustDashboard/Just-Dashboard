"use client"

import * as React from "react"
import { usePathname } from "next/navigation"
import { cva, type VariantProps } from "class-variance-authority"
import { ArrowLeft, SidebarLeftClose, SidebarLeftOpen } from "@/components/icons"
import { Slot } from "radix-ui"

import { useColumnWidth } from "@/hooks/use-column-width"
import { useFocusReturn } from "@/hooks/use-focus-return"
import { useIsMobile } from "@/hooks/use-mobile"
import { usePhoneOverlay } from "@/hooks/use-phone-overlay"
import { NAVIGATION_HELD } from "@/lib/link-guard"
import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { keepMovedFocus } from "@/components/ui/popover"
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet"
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip"

const SIDEBAR_COOKIE_NAME = "sidebar_state"
const SIDEBAR_COOKIE_MAX_AGE = 60 * 60 * 24 * 7
const SIDEBAR_WIDTH = "16rem"
const SIDEBAR_WIDTH_MOBILE = "18rem"
const SIDEBAR_WIDTH_ICON = "3rem"
const SIDEBAR_KEYBOARD_SHORTCUT = "b"

type SidebarContextProps = {
  state: "expanded" | "collapsed"
  open: boolean
  setOpen: (open: boolean) => void
  openMobile: boolean
  setOpenMobile: (open: boolean) => void
  isMobile: boolean
  toggleSidebar: () => void
}

const SidebarContext = React.createContext<SidebarContextProps | null>(null)

function useSidebar() {
  const context = React.useContext(SidebarContext)
  if (!context) {
    throw new Error("useSidebar must be used within a SidebarProvider.")
  }

  return context
}

function SidebarProvider({
  defaultOpen = true,
  desktopCollapsible = true,
  open: openProp,
  onOpenChange: setOpenProp,
  className,
  style,
  children,
  ...props
}: React.ComponentProps<"div"> & {
  desktopCollapsible?: boolean
  defaultOpen?: boolean
  open?: boolean
  onOpenChange?: (open: boolean) => void
}) {
  const [shell, shellRem] = useColumnWidth("rem")
  const isMobile = useIsMobile(shellRem)
  const [openMobile, setOpenMobile] = React.useState(false)

  // The drawer is how a phone gets to a page, so arriving on one puts it
  // away: a link in it changed the address and the sheet stayed open over the
  // page it had just opened. Any navigation counts, whichever control in the
  // drawer started it. A row that only drills into a panel changes no address
  // and leaves the drawer where it is. Crossing into the permanent rail
  // also ends this opening, so narrowing the window cannot bring it back.
  const pathname = usePathname()
  const [seenPath, setSeenPath] = React.useState(pathname)
  if (pathname !== seenPath || (!isMobile && openMobile)) {
    setSeenPath(pathname)
    setOpenMobile(false)
  }

  // This is the internal state of the sidebar.
  // We use openProp and setOpenProp for control from outside the component.
  const [_open, _setOpen] = React.useState(defaultOpen)
  const open = desktopCollapsible ? (openProp ?? _open) : true
  const setOpen = React.useCallback(
    (value: boolean | ((value: boolean) => boolean)) => {
      if (!desktopCollapsible) return
      const openState = typeof value === "function" ? value(open) : value
      if (setOpenProp) {
        setOpenProp(openState)
      } else {
        _setOpen(openState)
      }

      // This sets the cookie to keep the sidebar state.
      document.cookie = `${SIDEBAR_COOKIE_NAME}=${openState}; path=/; max-age=${SIDEBAR_COOKIE_MAX_AGE}`
    },
    [setOpenProp, open, desktopCollapsible],
  )

  // Helper to toggle the sidebar.
  const toggleSidebar = React.useCallback(() => {
    return isMobile ? setOpenMobile((open) => !open) : setOpen((open) => !open)
  }, [isMobile, setOpen, setOpenMobile])

  // Adds a keyboard shortcut to toggle the sidebar.
  React.useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (
        (isMobile || desktopCollapsible) &&
        event.key === SIDEBAR_KEYBOARD_SHORTCUT &&
        (event.metaKey || event.ctrlKey)
      ) {
        event.preventDefault()
        toggleSidebar()
      }
    }

    window.addEventListener("keydown", handleKeyDown)
    return () => window.removeEventListener("keydown", handleKeyDown)
  }, [toggleSidebar, isMobile, desktopCollapsible])

  // We add a state so that we can do data-state="expanded" or "collapsed".
  // This makes it easier to style the sidebar with Tailwind classes.
  const state = open ? "expanded" : "collapsed"

  const contextValue = React.useMemo<SidebarContextProps>(
    () => ({
      state,
      open,
      setOpen,
      isMobile,
      openMobile,
      setOpenMobile,
      toggleSidebar,
    }),
    [state, open, setOpen, isMobile, openMobile, setOpenMobile, toggleSidebar],
  )

  return (
    <SidebarContext.Provider value={contextValue}>
      <TooltipProvider delayDuration={0}>
        <div
          ref={shell}
          data-slot="sidebar-wrapper"
          data-drawer={isMobile || undefined}
          style={
            {
              "--sidebar-width": SIDEBAR_WIDTH,
              "--sidebar-width-icon": SIDEBAR_WIDTH_ICON,
              ...style,
            } as React.CSSProperties
          }
          className={cn("group/sidebar-wrapper flex min-h-svh w-full", className)}
          {...props}
        >
          {children}
        </div>
      </TooltipProvider>
    </SidebarContext.Provider>
  )
}

function Sidebar({
  side = "left",
  collapsible = "offcanvas",
  onPhoneBack,
  className,
  children,
  ...props
}: React.ComponentProps<"div"> & {
  side?: "left" | "right"
  collapsible?: "offcanvas" | "icon"
  /** A panel opened inside navigation gets the first Back. */
  onPhoneBack?: () => void
}) {
  const { isMobile, state, openMobile, setOpenMobile } = useSidebar()
  const drawerOpen = isMobile && openMobile
  const returnFocus = useFocusReturn(drawerOpen)
  const surface = usePhoneOverlay(drawerOpen, onPhoneBack ?? (() => setOpenMobile(false)))
  React.useEffect(() => {
    if (!drawerOpen) return
    const close = () => setOpenMobile(false)
    window.addEventListener(NAVIGATION_HELD, close)
    return () => window.removeEventListener(NAVIGATION_HELD, close)
  }, [drawerOpen, setOpenMobile])

  if (isMobile) {
    return (
      <Sheet open={openMobile} onOpenChange={setOpenMobile} {...props}>
        <SheetContent
          ref={surface}
          data-sidebar="sidebar"
          data-slot="sidebar"
          data-mobile="true"
          data-phone-screen="navigation"
          showCloseButton={false}
          className={cn(
            // The rail's own place and shape, clear of the cutouts.
            "top-[calc(var(--overlay-top,env(safe-area-inset-top,0px))+var(--shell-inset))] h-[calc(var(--overlay-height,calc(100dvh-env(safe-area-inset-top,0px)-env(safe-area-inset-bottom,0px)))-2*var(--shell-inset))] max-w-[calc(100vw-2rem)] rounded-panel border-0 p-0 text-sidebar-foreground phone-screen:[background:var(--ground)]",
            // On wider screens the drawer still fits a full rail beside a cutout.
            side === "left"
              ? "left-(--shell-inset) w-[calc(var(--sidebar-width)+env(safe-area-inset-left,0px))] pl-safe"
              : "right-(--shell-inset) w-[calc(var(--sidebar-width)+env(safe-area-inset-right,0px))] pr-safe",
          )}
          onCloseAutoFocus={(event) => {
            // The button that opened it lives outside the sheet. A destination
            // that took focus during the slide keeps it.
            keepMovedFocus(event)
            returnFocus(event)
          }}
          style={
            {
              "--sidebar-width": SIDEBAR_WIDTH_MOBILE,
            } as React.CSSProperties
          }
          side={side}
        >
          <SheetHeader className="sr-only">
            <SheetTitle>Sidebar</SheetTitle>
            <SheetDescription>Displays the mobile sidebar.</SheetDescription>
          </SheetHeader>
          {/* The overlay already excludes the status bar and home indicator.
              Give a focused item room inside those edges, including when
              wrapped notice text puts its border on a fractional pixel. */}
          <div className="flex min-h-0 flex-1 scroll-py-1 flex-col overflow-x-hidden overflow-y-auto overscroll-contain">
            {children}
          </div>
        </SheetContent>
      </Sheet>
    )
  }

  return (
    <div
      className="group peer hidden text-sidebar-foreground xl:block"
      data-state={state}
      data-collapsible={state === "collapsed" ? collapsible : ""}
      data-side={side}
      data-slot="sidebar"
    >
      {/* The column the page keeps clear of. */}
      <div
        data-slot="sidebar-gap"
        className={cn(
          "relative w-(--sidebar-width) bg-transparent transition-[width] duration-200 ease-linear",
          "group-data-[collapsible=offcanvas]:w-0",
          "group-data-[side=right]:rotate-180",
          "group-data-[collapsible=icon]:w-(--sidebar-width-icon)",
        )}
      />
      {/* The clip is the column itself where the panel stands at the window's
          edge, so its lift is not drawn over the page, and far outside it
          where the panel floats. */}
      <div
        data-slot="sidebar-container"
        className={cn(
          "fixed inset-y-0 z-raised hidden h-svh w-(--sidebar-width) transition-[left,right,width] duration-200 ease-linear [clip-path:inset(calc(var(--shell-inset)*-99))] xl:block",
          side === "left"
            ? "left-0 group-data-[collapsible=offcanvas]:left-[calc(var(--sidebar-width)*-1)]"
            : "right-0 group-data-[collapsible=offcanvas]:right-[calc(var(--sidebar-width)*-1)]",
          "group-data-[collapsible=icon]:w-(--sidebar-width-icon)",
          className,
        )}
        {...props}
      >
        <div
          data-sidebar="sidebar"
          data-slot="sidebar-inner"
          className={cn(
            "absolute inset-y-(--panel-inset) glass-panel flex flex-col",
            side === "left" ? "right-0 left-(--panel-inset)" : "right-(--panel-inset) left-0",
          )}
          style={PANEL}
        >
          {children}
        </div>
      </div>
    </div>
  )
}

/**
 * `--shell-inset` alone draws the panel either way: standing off the window
 * with its own corners, or at zero run to the window's edges. There it is
 * square, and one pixel further out, so three of its light edges are past the
 * window and only the one beside the page is left.
 */
const PANEL = {
  "--panel-inset": "min(var(--shell-inset), calc(var(--shell-inset) * 99 - 1px))",
  "--surface-radius": "min(var(--radius-panel), calc(var(--shell-inset) * 99))",
} as React.CSSProperties

function SidebarTrigger({
  backTo,
  className,
  onClick,
  ...props
}: React.ComponentProps<typeof Button> & {
  /** Inside phone navigation the trigger goes back one level or closes the sheet. */
  backTo?: string
}) {
  const { toggleSidebar, isMobile, open, openMobile } = useSidebar()
  const showing = isMobile ? openMobile : open

  const trigger = (
    <Button
      data-sidebar="trigger"
      data-slot="sidebar-trigger"
      variant="ghost"
      size="icon"
      aria-label={backTo ? `Back to ${backTo}` : "Toggle the sidebar"}
      aria-expanded={backTo ? undefined : showing}
      className={cn("size-7", className)}
      onClick={(event) => {
        onClick?.(event)
        if (backTo || event.defaultPrevented) return
        // Tapping a button does not give it focus in every browser.
        if (isMobile && !openMobile) event.currentTarget.focus({ preventScroll: true })
        toggleSidebar()
      }}
      {...props}
    >
      {backTo ? (
        <ArrowLeft aria-hidden className="size-5" />
      ) : showing ? (
        <SidebarLeftClose />
      ) : (
        <SidebarLeftOpen />
      )}
    </Button>
  )
  // The phone's Back button receives focus on entry. A tooltip would consume
  // the first Escape. SheetClose lets a nested group handle Back first.
  return backTo ? <SheetClose asChild>{trigger}</SheetClose> : trigger
}

function SidebarInset({ className, ...props }: React.ComponentProps<"main">) {
  return (
    <main
      data-slot="sidebar-inset"
      className={cn(
        // min-w-0 is load-bearing: as a flex child this defaults to
        // min-width:auto, so a wide table's intrinsic width pushed the whole
        // page sideways instead of scrolling inside its own container.
        "relative flex w-full min-w-0 flex-1 flex-col",
        className,
      )}
      {...props}
    />
  )
}

function SidebarHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="sidebar-header"
      data-sidebar="header"
      className={cn("flex flex-col gap-2 p-2", className)}
      {...props}
    />
  )
}

function SidebarFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="sidebar-footer"
      data-sidebar="footer"
      className={cn("flex flex-col gap-2 p-2", className)}
      {...props}
    />
  )
}

function SidebarContent({ className, ...props }: React.ComponentProps<"div">) {
  const { isMobile } = useSidebar()
  return (
    <div
      data-slot="sidebar-content"
      data-sidebar="content"
      className={cn(
        "flex min-h-0 flex-1 flex-col gap-2 overflow-auto group-data-[collapsible=icon]:overflow-hidden",
        // In the drawer the list takes its natural height and grows to
        // anchor the account at the foot when there is room to spare.
        isMobile && "flex-[1_0_auto] overflow-visible",
        className,
      )}
      {...props}
    />
  )
}

function SidebarGroup({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="sidebar-group"
      data-sidebar="group"
      className={cn("relative flex w-full min-w-0 flex-col p-2", className)}
      {...props}
    />
  )
}

function SidebarGroupLabel({
  className,
  asChild = false,
  ...props
}: React.ComponentProps<"div"> & { asChild?: boolean }) {
  const Comp = asChild ? Slot.Root : "div"

  // Sentence case in the quiet ink, 6px over the first row: it names the rows
  // under it and steps back from them.
  return (
    <Comp
      data-slot="sidebar-group-label"
      data-sidebar="group-label"
      className={cn(
        "eyebrow flex h-5 shrink-0 items-start truncate px-2 transition-[margin,opacity] duration-200 ease-linear select-none",
        "group-data-[collapsible=icon]:-mt-8 group-data-[collapsible=icon]:opacity-0",
        className,
      )}
      {...props}
    />
  )
}

function SidebarGroupContent({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="sidebar-group-content"
      data-sidebar="group-content"
      className={cn("w-full text-sm", className)}
      {...props}
    />
  )
}

function SidebarMenu({ className, ...props }: React.ComponentProps<"ul">) {
  return (
    <ul
      data-slot="sidebar-menu"
      data-sidebar="menu"
      className={cn("flex w-full min-w-0 flex-col gap-2", className)}
      {...props}
    />
  )
}

function SidebarMenuItem({ className, ...props }: React.ComponentProps<"li">) {
  return (
    <li
      data-slot="sidebar-menu-item"
      data-sidebar="menu-item"
      className={cn("group/menu-item relative", className)}
      {...props}
    />
  )
}

const sidebarMenuButtonVariants = cva(
  // Every row has the same weight and ink; its glyph is quieter than its
  // name. Where you are is the one lighter fill on the glass, with the glyph
  // in blue and the name in semibold, and nothing at the row's edge (No colour
  // bars). Only the first glyph takes the blue: a chevron or a dot after the
  // label keeps its own.
  //
  // The pointer gets a thinner wash than the current row's fill: with one fill
  // for both, the page you are on and the row under the pointer looked the
  // same. A current row keeps its fill under the pointer.
  //
  // Only the ink and the fill ease. `transition-colors` would ease the focus
  // ring's colour too, so the ring faded in after a Tab rather than being
  // there at once (states.md), and a read straight after focus saw it halfway.
  "group/menu-button peer/menu-button relative flex w-full min-w-0 items-center gap-2.5 overflow-hidden rounded-lg px-2 text-left text-body font-medium text-foreground focus-ring transition-[color,background-color] duration-fast select-none group-data-[collapsible=icon]:size-8! group-data-[collapsible=icon]:p-2! hover:bg-fill active:bg-fill-active disabled:pointer-events-none disabled:opacity-50 aria-disabled:pointer-events-none aria-disabled:opacity-50 data-[active=true]:font-semibold data-[active=true]:glass-chosen [&>span:last-child]:truncate [&>svg]:size-4 [&>svg]:shrink-0 [&>svg:first-child]:text-muted-foreground [&>svg:first-child]:transition-colors data-[active=true]:[&>svg:first-child]:text-brand forced-colors:data-[active=true]:[&>svg:first-child]:text-inherit",
  {
    variants: {
      // A landscape phone can be wider than md and still needs a full
      // touch target for every row, as the account menu does.
      size: {
        default: "h-11 md:pointer-fine:h-8",
        sm: "h-11 text-hint md:pointer-fine:h-7",
        lg: "h-12 group-data-[collapsible=icon]:p-0!",
      },
    },
    defaultVariants: {
      size: "default",
    },
  },
)

function SidebarMenuButton({
  asChild = false,
  isActive = false,
  size = "default",
  tooltip,
  className,
  ...props
}: React.ComponentProps<"button"> & {
  asChild?: boolean
  isActive?: boolean
  tooltip?: string | React.ComponentProps<typeof TooltipContent>
} & VariantProps<typeof sidebarMenuButtonVariants>) {
  const Comp = asChild ? Slot.Root : "button"
  const { isMobile, state } = useSidebar()

  const button = (
    <Comp
      data-slot="sidebar-menu-button"
      data-sidebar="menu-button"
      data-size={size}
      data-active={isActive}
      // The fill says which row is lit to the eye only. A link that is lit is
      // the page you are on, and says so; a row that is not a link (a group
      // that opens a panel) names what it is the current one of itself.
      aria-current={isActive && asChild ? "page" : undefined}
      className={cn(sidebarMenuButtonVariants({ size }), className)}
      {...props}
    />
  )

  if (!tooltip) {
    return button
  }

  if (typeof tooltip === "string") {
    tooltip = {
      children: tooltip,
    }
  }

  return (
    <Tooltip>
      <TooltipTrigger asChild>{button}</TooltipTrigger>
      <TooltipContent
        side="right"
        align="center"
        hidden={state !== "collapsed" || isMobile}
        {...tooltip}
      />
    </Tooltip>
  )
}

export {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarInset,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  SidebarTrigger,
  useSidebar,
}
