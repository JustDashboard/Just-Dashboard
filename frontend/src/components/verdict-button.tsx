/**
 * A status in the identity line that opens the rows it counts. The words
 * keep their height and get a larger press box. Underlining the active
 * filter still identifies it when forced colours replace the selected fill.
 */
export function VerdictButton({
  pressed,
  label,
  title,
  onPress,
  children,
}: {
  /** Omit for a one-way command. Only a filter can be pressed again to clear it. */
  pressed?: boolean
  /** When the action needs explaining, start with the visible words. */
  label?: string
  title?: string
  onPress: () => void
  children: React.ReactNode
}) {
  return (
    <button
      type="button"
      data-slot="verdict-button"
      aria-pressed={pressed}
      aria-label={label}
      title={title}
      onClick={onPress}
      className="hit-area -mx-1.5 inline-flex max-w-full min-w-0 items-center gap-2 rounded-md px-1.5 text-left underline-offset-2 focus-ring transition-colors hover:bg-row-hover aria-pressed:bg-accent aria-pressed:underline @max-3xs/identity:mx-0 @max-3xs/identity:px-0"
    >
      {children}
    </button>
  )
}
