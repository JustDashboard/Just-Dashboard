/**
 * A choice about how the product looks that the stylesheet reads from one
 * attribute on `<html>`: "Pause animations", "Reduce transparency" and "Floating
 * sidebar".
 *
 * It is this browser's, kept in its storage, and the document's bootstrap
 * script puts the attribute back before the first paint
 * (`themeBootstrapScript`). The attribute is followed rather than the setter,
 * so whatever writes it (that script, the switch, another tab's switch through
 * the storage event) reaches everything that reads the choice.
 */
export function rootSwitch({
  attribute,
  value,
  storageKey,
}: {
  attribute: `data-${string}`
  /** The one value the attribute and the storage hold; anything else is off. */
  value: string
  storageKey: string
}) {
  const listeners = new Set<() => void>()
  const on = () => document.documentElement.getAttribute(attribute) === value

  const apply = (next: boolean) => {
    if (next) document.documentElement.setAttribute(attribute, value)
    else document.documentElement.removeAttribute(attribute)
  }

  /** Once per document, when the switch's module is first evaluated. */
  const follow = () => {
    new MutationObserver(() => {
      for (const listener of listeners) listener()
    }).observe(document.documentElement, { attributes: true, attributeFilter: [attribute] })
    window.addEventListener("storage", (event) => {
      if (event.storageArea && event.storageArea !== localStorage) return
      // Another tab's clear() sends one event for the whole store.
      if (event.key === null) apply(false)
      else if (event.key === storageKey) apply(event.newValue === value)
    })
  }

  return {
    on,
    follow,
    subscribe(changed: () => void) {
      listeners.add(changed)
      return () => {
        listeners.delete(changed)
      }
    },
    /** Here and on the next load. A browser that refuses storage keeps it until the page is left. */
    set(next: boolean) {
      apply(next)
      try {
        if (next) localStorage.setItem(storageKey, value)
        else localStorage.removeItem(storageKey)
      } catch {}
    },
  }
}
