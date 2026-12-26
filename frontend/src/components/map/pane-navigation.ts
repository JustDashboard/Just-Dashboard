export type MapPane = "map" | "list" | "inspector"

export function mapPane(value: string | null): MapPane {
  return value === "list" || value === "inspector" ? value : "map"
}

/**
 * A phone's list and inspector share one step over the mounted canvas. Back
 * uncovers the current selection and viewport, even after switching panes.
 * Only an entry we pushed has the map underneath it. A link to a pane needs
 * to close in place or the Map button would take the reader off the page.
 */
export function pickMapPane(next: MapPane, { location, history } = window) {
  const url = new URL(location.href)
  const current = mapPane(url.searchParams.get("pane"))
  if (current === next) return

  const pushed = history.state?.jdMapPane === true
  if (next === "map" && pushed) return history.back()
  if (next === "map") url.searchParams.delete("pane")
  else url.searchParams.set("pane", next)

  if (current === "map") history.pushState({ jdMapPane: true }, "", url)
  else history.replaceState(pushed ? { jdMapPane: true } : null, "", url)
}
