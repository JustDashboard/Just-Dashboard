"use client"

import { useDeferredValue, useState } from "react"
import { useNearViewport } from "@/hooks/use-near-viewport"

/**
 * A row's text stays in the document for type-ahead, scroll restoration and
 * assistive technology. Only build menus near the viewport. Once the keyboard
 * reaches a row, keep its controls, including a portalled menu's focus target.
 */
export function useRowActions<T extends HTMLElement>() {
  const [ref, near] = useNearViewport<T>()
  const [visited, setVisited] = useState(false)
  return { bindings: { ref, onFocusCapture: () => setVisited(true) }, show: near || visited }
}

/**
 * Put a screenful on the first paint. React can yield to typing and scrolling
 * while it builds the rest. This runs only at mount, so a live refresh never
 * shortens a list or removes the item being inspected. Counts, filtering and
 * the scale of the meters always use the entire result.
 */
export function useInitialRows<T>(rows: T[]): T[] {
  const complete = useDeferredValue(true, false)
  return complete || rows.length <= 40 ? rows : rows.slice(0, 20)
}
