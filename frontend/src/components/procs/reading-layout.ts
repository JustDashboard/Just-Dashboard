import { cn } from "@/lib/utils"

// Keep the mark and actions together when they would leave no room for the
// process name. Measure the list inside its padding, where the row is drawn.
export const PROCESS_ROW =
  "@max-xs/processes:grid @max-xs/processes:compact-toolbar @max-xs/processes:grid-cols-main-end @max-xs/processes:gap-y-1"
export const PROCESS_SUBJECT =
  "min-w-0 flex-1 @max-xs/processes:order-last @max-xs/processes:col-span-full"
export const PROCESS_NAME =
  "flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0 [&>button]:wrap-anywhere [&>button]:whitespace-normal"
export const PROCESS_FACTS =
  "col-span-2 col-start-2 flex min-w-0 flex-wrap gap-x-3 gap-y-1 text-hint @max-xs/processes:order-last @max-xs/processes:col-span-full"

// The unit suffix and PID are copy controls. Let them take the second line
// before the title's overflow clip can hide the button.
export const COPY_TITLE =
  "inline-flex min-w-0 items-baseline gap-2 @max-3xs/identity:max-w-full @max-3xs/identity:flex-wrap @max-3xs/identity:gap-y-0 @max-3xs/identity:[--spacing:4px]"
export const COPY_ID =
  "text-body font-normal text-muted-foreground @max-3xs/identity:min-h-[44px] @max-3xs/identity:max-w-full @max-3xs/identity:wrap-anywhere @max-3xs/identity:whitespace-normal"

// The widest inspection has 33rem of numbers and state beside a thread's
// name. Keep one set of cells (and the kernel's order) when they move into
// a record. A viewport breakpoint misses a narrow pane and enlarged type.
const inspection = cn(
  "table-fixed @max-3xl/inspection:block @max-3xl/inspection:compact-toolbar",
  "@max-3xl/inspection:[&_tbody]:block @max-3xl/inspection:[&_thead]:sr-only",
  "@max-3xl/inspection:[&_tbody_tr]:items-baseline @max-3xl/inspection:[&_tbody_tr]:gap-x-3",
  "@max-3xl/inspection:[&_tbody_tr]:gap-y-1 @max-3xl/inspection:[&_tbody_tr]:px-5 @max-3xl/inspection:[&_tbody_tr]:py-3",
  "@max-3xl/inspection:[&_td]:min-w-0 @max-3xl/inspection:[&_td]:p-0",
  "[&_td]:wrap-anywhere [&_td]:whitespace-normal",
)

export const INSPECTION_TABLE = cn(
  inspection,
  "@max-3xl/inspection:[&_tbody_tr]:grid @max-3xl/inspection:[&_tbody_tr]:grid-cols-2",
  "@max-3xs/inspection:[&_tbody_tr]:grid-cols-1 @max-3xs/inspection:[&_td]:text-left",
)
export const LISTENER_TABLE = cn(
  inspection,
  "@max-3xl/inspection:[&_tbody_tr]:flex @max-3xl/inspection:[&_tbody_tr]:flex-wrap",
)

// At large type the old height cap left only the sticky heading in view.
// A narrow row is the shape of a service's or an application's: the name with
// its state under it, and the verbs at the right of both. Where that leaves
// the name no room (the smallest phones, enlarged type), the verbs move under
// it beside the state.
export const SCHEDULE_SCROLL = "@container/schedules max-h-[max(12rem,100svh-22rem)]"
export const SCHEDULE_TABLE = cn(
  "table-fixed @max-lg/schedules:block @max-lg/schedules:compact-toolbar",
  "@max-lg/schedules:[&_tbody]:block @max-lg/schedules:[&_thead]:sr-only",
  "@max-lg/schedules:[&_tbody_tr]:grid @max-lg/schedules:[&_tbody_tr]:grid-cols-main-end",
  "@max-lg/schedules:[&_tbody_tr]:items-center @max-lg/schedules:[&_td]:whitespace-normal",
  "@max-lg/schedules:[&_td:first-child]:pb-0 @max-xs/schedules:[&_td:first-child]:col-span-full",
  "@max-lg/schedules:[&_td:last-child]:col-start-2 @max-lg/schedules:[&_td:last-child]:pl-0",
  "@xs/schedules:@max-lg/schedules:[&_td:last-child]:row-span-2 @xs/schedules:@max-lg/schedules:[&_td:last-child]:row-start-1",
)
/** A narrow row's state or next run: on the name's own line of text, under it. */
export const SCHEDULE_STATE =
  "@max-lg/schedules:col-start-1 @max-lg/schedules:pt-1 @max-lg/schedules:pr-0 @max-lg/schedules:pl-16"
/** The package files' table: no head over its one column, and a row across the frame. */
export const SYSTEM_TABLE = cn(
  "table-fixed @max-2xs/schedules:compact-toolbar",
  "@max-2xl/schedules:block @max-2xl/schedules:[&_tbody]:block @max-2xl/schedules:[&_thead]:sr-only",
  "@max-2xl/schedules:[&_tbody_td]:block @max-2xl/schedules:[&_tbody_tr]:block",
  "@max-2xl/schedules:[&_tbody_td:not(:first-child)]:hidden",
)
