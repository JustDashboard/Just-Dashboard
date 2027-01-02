import type { Page } from "@playwright/test"

/**
 * What opens the sidebar where it is a drawer: the button in a tablet's strip,
 * or More in a phone's tab bar. A page has one of the two, or, at a desk where
 * the sidebar stands beside it, neither. Found by its place, because the open
 * drawer hides it from the accessibility tree and a test still asks about it.
 */
export const navigationButton = (page: Page) =>
  page.locator('header [data-slot="sidebar-trigger"], [data-slot="tab-bar"] nav button')
