import { afterEach, describe, expect, test } from "bun:test"
import { rootSwitch } from "@/components/shell/root-switch"
import {
  GLASS_SOLID,
  GLASS_STORAGE_KEY,
  MOTION_PAUSED,
  MOTION_STORAGE_KEY,
  SIDEBAR_FLUSH,
  SIDEBAR_STORAGE_KEY,
  THEME_STORAGE_KEY,
  themeBootstrapScript,
} from "@/lib/themes"

/** `<html>`, as much of it as the script and the switch touch. */
function rootElement() {
  const root = {
    classes: new Set(),
    attributes: {},
    style: {},
    classList: { add: (name) => root.classes.add(name) },
    getAttribute: (name) => root.attributes[name] ?? null,
    setAttribute: (name, value) => {
      root.attributes[name] = value
      root.changed?.()
    },
    removeAttribute: (name) => {
      delete root.attributes[name]
      root.changed?.()
    },
  }
  return root
}

function storage(stored = {}, { refuses = false } = {}) {
  const store = new Map(Object.entries(stored))
  const refuse = () => {
    throw new Error("storage is blocked")
  }
  const localStorage = refuses
    ? { getItem: refuse, setItem: refuse, removeItem: refuse }
    : {
        getItem: (key) => store.get(key) ?? null,
        setItem: (key, value) => store.set(key, value),
        removeItem: (key) => store.delete(key),
      }
  return { store, localStorage }
}

/** The document the bootstrap script runs against, with a store that may refuse. */
function boot(stored, options) {
  const { store, localStorage } = storage(stored, options)
  const root = rootElement()
  new Function("document", "localStorage", themeBootstrapScript())(
    { documentElement: root },
    localStorage,
  )
  return { root, store }
}

const SWITCHES = [
  { name: "Pause animations", key: MOTION_STORAGE_KEY, value: MOTION_PAUSED, at: "data-motion" },
  { name: "Reduce transparency", key: GLASS_STORAGE_KEY, value: GLASS_SOLID, at: "data-glass" },
  { name: "A flush sidebar", key: SIDEBAR_STORAGE_KEY, value: SIDEBAR_FLUSH, at: "data-shell" },
]

describe.each(SWITCHES)("$name, before the first paint", ({ key, value, at }) => {
  test("a browser that asked for it has it", () => {
    const { root } = boot({ [key]: value })
    expect(root.attributes).toEqual({ [at]: value })
    expect(root.classes.has("dark")).toBe(true)
    expect(root.style.colorScheme).toBe("dark")
  })

  test("a browser that did not is left as designed, and loses the old theme key", () => {
    const { root, store } = boot({ [THEME_STORAGE_KEY]: "light" })
    expect(root.attributes).toEqual({})
    expect(store.has(THEME_STORAGE_KEY)).toBe(false)
    expect(boot({ [key]: "on" }).root.attributes).toEqual({})
  })
})

test("a browser that refuses storage is still dark, and neither paused nor solid", () => {
  const { root } = boot({}, { refuses: true })
  expect(root.classes.has("dark")).toBe(true)
  expect(root.attributes).toEqual({})
})

describe("a switch", () => {
  const had = {
    document: globalThis.document,
    window: globalThis.window,
    localStorage: globalThis.localStorage,
    MutationObserver: globalThis.MutationObserver,
  }
  // Taken away again where there was none: another file's test asks whether there is a window.
  afterEach(() => {
    for (const [name, value] of Object.entries(had)) {
      if (value === undefined) delete globalThis[name]
      else globalThis[name] = value
    }
  })

  function page(options) {
    const root = rootElement()
    const { store, localStorage } = storage({}, options)
    const heard = {}
    Object.assign(globalThis, {
      document: { documentElement: root },
      localStorage,
      window: { addEventListener: (type, listener) => (heard[type] = listener) },
      MutationObserver: class {
        constructor(changed) {
          this.changed = changed
        }
        observe(target) {
          target.changed = this.changed
        }
      },
    })
    const glass = rootSwitch({
      attribute: "data-glass",
      value: GLASS_SOLID,
      storageKey: GLASS_STORAGE_KEY,
    })
    glass.follow()
    return { root, store, glass, heard }
  }

  test("writes the attribute, keeps it for the next load and tells its readers", () => {
    const { root, store, glass } = page()
    const answers = []
    const leave = glass.subscribe(() => answers.push(glass.on()))
    glass.set(true)
    expect(root.attributes["data-glass"]).toBe("solid")
    expect(store.get(GLASS_STORAGE_KEY)).toBe("solid")
    glass.set(false)
    expect(root.attributes).toEqual({})
    expect(store.has(GLASS_STORAGE_KEY)).toBe(false)
    leave()
    glass.set(true)
    expect(answers).toEqual([true, false])
  })

  test("follows the same switch in another tab, and only that one", () => {
    const { glass, heard } = page()
    heard.storage({ key: MOTION_STORAGE_KEY, newValue: MOTION_PAUSED })
    expect(glass.on()).toBe(false)
    heard.storage({ key: GLASS_STORAGE_KEY, newValue: GLASS_SOLID })
    expect(glass.on()).toBe(true)
    heard.storage({ key: GLASS_STORAGE_KEY, newValue: null })
    expect(glass.on()).toBe(false)
  })

  test.each(SWITCHES)("clearing another tab's storage resets $name", ({ key, value, at }) => {
    const { root, heard } = page()
    const setting = rootSwitch({ attribute: at, value, storageKey: key })
    setting.follow()
    setting.set(true)
    heard.storage({ key: null, newValue: null, storageArea: {} })
    expect(setting.on()).toBe(true)
    heard.storage({ key: null, newValue: null, storageArea: localStorage })
    expect(root.attributes).toEqual({})
  })

  test("holds until the page is left where storage is refused", () => {
    const { glass } = page({ refuses: true })
    glass.set(true)
    expect(glass.on()).toBe(true)
  })
})
