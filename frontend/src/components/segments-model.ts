type Option = { value: string; disabled?: boolean }

/** A custom value can leave no segment selected. Keep one way into the group. */
export function segmentTabStop(options: readonly Option[], value: string) {
  const selected = options.findIndex((option) => option.value === value && !option.disabled)
  return selected >= 0 ? selected : options.findIndex((option) => !option.disabled)
}

/** Move in the displayed order, wrapping at the ends and skipping unavailable choices. */
export function segmentDestination(
  options: readonly Option[],
  current: number,
  key: string,
  rtl: boolean,
) {
  let direction: number
  switch (key) {
    case "Home":
    case "PageUp":
      return options.findIndex((option) => !option.disabled)
    case "End":
    case "PageDown":
      return options.findLastIndex((option) => !option.disabled)
    case "ArrowLeft":
      direction = rtl ? 1 : -1
      break
    case "ArrowRight":
      direction = rtl ? -1 : 1
      break
    case "ArrowUp":
      direction = -1
      break
    case "ArrowDown":
      direction = 1
      break
    default:
      return undefined
  }
  for (let step = 1; step <= options.length; step++) {
    const index = (current + direction * step + options.length) % options.length
    if (!options[index].disabled) return index
  }
  return -1
}
