import type { SelfUpdateReport } from "../../src/lib/types/dashboard"

// The shell can refresh while a different page's fixture is active. Overview
// still reads the release list during the route transition.
export function currentDashboard(version: string): SelfUpdateReport {
  return {
    version,
    latest: version,
    available: false,
    tagged: true,
    releases: [],
    breaking: false,
    check: { enabled: true, repo: "example/dashboard", ref: "main", tagsOnly: true },
    install: { supported: true },
  }
}
