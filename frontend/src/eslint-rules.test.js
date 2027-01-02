// The guardrail ids, each with a line it refuses and a line it lets through.
//
// eslint-rules/design-system.mjs refuses a value typed by hand where a token exists, and
// eslint-rules/retired-apis.mjs a pattern assembled by hand where a shared component owns it. A
// rule that refused nothing would pass `bun run lint` as happily as one that works, so each id is
// run here on a failing and a passing fixture.

import { describe, expect, test } from "bun:test"
import { ESLint, Linter } from "eslint"
import tsParser from "@typescript-eslint/parser"
import designSystem, { classes } from "../eslint-rules/design-system.mjs"
import retiredApis, { RETIRED_IDS } from "../eslint-rules/retired-apis.mjs"

const linter = new Linter({ configType: "flat" })

/** The ids the two rules report on `code`, as a file at `filename`. */
function reported(code, filename = "src/components/example.tsx") {
  const messages = linter.verify(
    code,
    [
      {
        files: ["**/*.ts", "**/*.tsx"],
        languageOptions: { parser: tsParser, parserOptions: { ecmaFeatures: { jsx: true } } },
        plugins: { "design-system": designSystem, "retired-apis": retiredApis },
        rules: {
          "design-system/tokens": "error",
          "design-system/primitives": "error",
          "retired-apis/retired": "error",
        },
      },
    ],
    { filename },
  )
  for (const m of messages) if (m.fatal) throw new Error(m.message)
  return messages.map((m) => m.message.match(/^\[([\w-]+)\]/)?.[1] ?? m.message)
}

const jsx = (body) => `export function X() { return (${body}) }`

/** [id, refused, allowed, file of both] */
const TOKENS = [
  [
    "type-step",
    jsx(`<h2 className="text-2xl font-semibold">a</h2>`),
    jsx(`<h2 className="text-title font-semibold">a</h2>`),
  ],
  [
    "type-step",
    jsx(`<p className="text-sm tracking-tight">a</p>`),
    jsx(`<p className="text-sm tracking-wide">a</p>`),
  ],
  [
    "type-step",
    jsx(`<p className="text-base">a</p>`),
    jsx(`<input className="text-body max-sm:text-base pointer-coarse:text-base" />`),
  ],
  [
    "ink-opacity",
    jsx(`<span className="text-muted-foreground/60">a</span>`),
    jsx(`<svg className="text-muted-foreground/60" />`),
  ],
  [
    "ink-opacity",
    jsx(`<p className="text-foreground/85">a</p>`),
    jsx(`<p className="text-faint">a</p>`),
  ],
  [
    "word-fade",
    jsx(`<li className="flex opacity-70"><p>{point.name}</p></li>`),
    jsx(`<li className="flex"><p className="text-muted-foreground">{point.name}</p></li>`),
  ],
  // The marks may fade: an icon, a logo, and a box that holds nothing else.
  [
    "word-fade",
    jsx(`<div className={cn("flex", off && "opacity-50")}><ProductLogo id={id} />{title}</div>`),
    jsx(`<div className={cn("flex", off && "opacity-50")}><ProductLogo id={id} />{leading}</div>`),
  ],
  // So may what draws its words from its props, once they are not in it.
  [
    "word-fade",
    jsx(`<WeekStrip schedule={at} className={cn(off && "opacity-50")} />`),
    jsx(`<ProductGlyph id={id} className={cn(off && "opacity-50")} />`),
  ],
  // At a width is still at rest. In the control's own state is not.
  [
    "word-fade",
    jsx(`<button className="sm:opacity-60">Apply</button>`),
    jsx(`<button className="disabled:opacity-50 hover:opacity-80 opacity-100">Apply</button>`),
  ],
  // A fade that ends by itself is named for it.
  [
    "word-fade",
    jsx(`<div className={cn(problem && "opacity-60")}>{rows}</div>`),
    jsx(`<div className={cn(plan.pending && "opacity-60")}>{rows}</div>`),
  ],
  [
    "word-fade",
    `const face = (state) => cn("border", state === "off" && "opacity-35")`,
    `const face = (state) => cn("border", state === "dim" && "opacity-35")`,
  ],
  [
    "word-fade",
    jsx(`<ul className={open ? "opacity-60" : ""}>{all.map((one) => <li>{one.name}</li>)}</ul>`),
    jsx(`<ul className={open ? "opacity-60" : ""}>{all.map((one) => <li aria-hidden />)}</ul>`),
  ],
  [
    "colour-var",
    jsx(`<span className="text-[var(--tag-pink)]">a</span>`),
    jsx(`<span className="text-tag-pink [--x:var(--jd-row)]">a</span>`),
  ],
  [
    "colour-var",
    jsx(`<span className="bg-(--git-added)/15" />`),
    jsx(`<span className="bg-git-added/15" />`),
  ],
  ["z-layer", jsx(`<div className="z-50" />`), jsx(`<div className="z-overlay" />`)],
  [
    "radius-arbitrary",
    jsx(`<div className="rounded-[6px]" />`),
    jsx(`<div className="rounded-[50%]" />`),
  ],
  [
    "media-literal",
    `const q = useMediaQuery("(min-width: 1100px)")`,
    `const q = useBreakpoint("lg")`,
  ],
  [
    "media-literal",
    jsx(`<div className="min-[1600px]:grid-cols-2" />`),
    jsx(`<div className="xl:grid-cols-2" />`),
  ],
  [
    "container-arbitrary",
    jsx(`<div className="@max-[46rem]:hidden" />`),
    jsx(`<div className="@max-3xl:hidden" />`),
  ],
  [
    "animate-pulse-status",
    jsx(`<span className="size-1.5 animate-pulse rounded-full" />`),
    jsx(`<span className="animate-breathe" />`),
  ],
  ["vh-unit", jsx(`<div className="max-h-[45vh]" />`), jsx(`<div className="max-h-[45svh]" />`)],
  ["vh-unit", jsx(`<div className="min-h-screen" />`), jsx(`<div className="min-h-svh" />`)],
  [
    "focus-ring",
    jsx(`<div className="focus-within:ring-2" />`),
    jsx(`<div className="focus-ring-within" />`),
  ],
  [
    "focus-ring",
    jsx(`<button className="outline-none">a</button>`),
    jsx(`<div tabIndex={-1} className="outline-none" />`),
  ],
]

const RETIRED = [
  [
    "fact-dot",
    `import { FactDot } from "@/components/identity-header"`,
    `import { Fact, FactLine } from "@/components/fact-line"`,
  ],
  [
    "host-identity",
    `import { HostIdentity } from "@/components/identity-header"`,
    `import { IdentityHeader } from "@/components/identity-header"`,
  ],
  [
    "tab-strip",
    `import { tabClasses } from "@/components/tabs"`,
    `import { ViewTabs } from "@/components/tabs"`,
  ],
  [
    "tab-strip",
    jsx(`<TabsPrimitive.List aria-label="Views" />`),
    jsx(`<TabsPrimitive.Content value="a" />`),
  ],
  [
    "toggle-group",
    jsx(`<ToggleGroup type="single" value="a" />`),
    jsx(`<ToggleGroup type="multiple" value={["a"]} />`),
  ],
  [
    "more-menu",
    jsx(
      `<DropdownMenu><DropdownMenuTrigger><MoreHorizontal /></DropdownMenuTrigger></DropdownMenu>`,
    ),
    jsx(`<DropdownMenu><DropdownMenuTrigger>Sort</DropdownMenuTrigger></DropdownMenu>`),
  ],
  [
    "clipboard",
    `export const copy = (t) => navigator.clipboard.writeText(t)`,
    `export const copy = (t) => copyText(t)`,
  ],
  [
    "panel-plain",
    'import { Panel as Block } from "@/components/panel"; const view = <Block plain />',
    'import { Panel as Block } from "@/components/panel"; const view = <Block framed={ready} />',
  ],
  [
    "panel-plain",
    'import { ChartPanel } from "@/components/chart-panel"; const chart = <ChartPanel plain={wide} />',
    jsx(`<><PanelHeader plain /><Well plain /><LoadingPanel plain /><ChartPlaceholder plain /></>`),
  ],
  ["copy-control", `function CopyLine() { return null }`, `function CopiedPart() { return null }`],
  [
    "list-skeleton",
    jsx(`<LoadingRows rows={3} className="[&>*]:h-14 [&>*]:rounded-xl" />`),
    jsx(`<ChoiceListSkeleton rows={3} />`),
  ],
  [
    "list-skeleton",
    jsx(`<Skeleton className="h-14 w-full rounded-xl" />`),
    jsx(`<Skeleton className="h-9 w-full" />`),
  ],
  [
    "list-skeleton",
    `import { GhostRows } from "@/components/network/dns/ghost"`,
    `import { Bar } from "@/components/network/dns/ghost"`,
  ],
  [
    "sweep",
    jsx(`<span className="absolute inset-y-0 w-1/3 animate-sweep bg-brand" />`),
    jsx(`<Sweep className="h-0.5" />`),
  ],
  [
    "status-dot",
    jsx(`<span className="size-1.5 rounded-full bg-warning" />`),
    jsx(`<StatusDot tone="warning" />`),
  ],
  [
    "stat-grid",
    `import { StatGrid } from "@/components/stat-tile"`,
    `import { ReadingLine } from "@/components/reading-line"`,
  ],
  [
    "icon-button",
    jsx(`<Button size="icon-sm" aria-label="Close"><Cross /></Button>`),
    jsx(
      `<DropdownMenuTrigger asChild><Button size="icon-sm" aria-label="More"><Cross /></Button></DropdownMenuTrigger>`,
    ),
  ],
  [
    "icon-button",
    jsx(
      `<Tooltip><TooltipTrigger asChild><Button size="icon" aria-label="Zoom"><Cross /></Button></TooltipTrigger></Tooltip>`,
    ),
    jsx(`<VerbMenu trigger={<Button size="icon-xs" aria-label="More"><Cross /></Button>} />`),
  ],
  [
    "back-link",
    `const BACK = <BackLink href="/docker" label="Containers" />`,
    `const BACK = { href: "/docker", label: "Containers" }`,
  ],
  [
    "route-params",
    jsx(`<p>{decodeURIComponent(params.name)}</p>`),
    jsx(`<p>{decodeSegment(params.name)}</p>`),
  ],
  [
    "retired-name",
    `import { CopyButton } from "@/components/account-link/link-panel"`,
    `import { CopyButton } from "@/components/copy"`,
  ],
]

describe("design-system tokens", () => {
  for (const [id, refused, allowed] of TOKENS) {
    test(`${id}: refuses one and lets the other through`, () => {
      expect(reported(refused)).toContain(id)
      expect(reported(allowed)).not.toContain(id)
    })
  }

  test("the component that owns a pattern may use it", () => {
    const pulse = jsx(`<span className="animate-pulse rounded-md bg-muted" />`)
    expect(reported(pulse, "src/components/bone.tsx")).not.toContain("animate-pulse-status")
    const media = `export const Q = "(min-width: 1024px)"`
    expect(reported(media, "src/lib/breakpoints.ts")).not.toContain("media-literal")
  })

  test("a control inside a group that draws the ring keeps outline-none", () => {
    const code = jsx(`<div className="focus-ring-within"><input className="outline-none" /></div>`)
    expect(reported(code)).not.toContain("focus-ring")
  })

  test("reads a class list's variants apart from its utility", () => {
    expect(classes("hover:[&_svg]:text-faint/50 md:z-10")).toEqual([
      { variants: ["hover", "[&_svg]"], utility: "text-faint/50" },
      { variants: ["md"], utility: "z-10" },
    ])
  })
})

describe("retired APIs", () => {
  for (const [id, refused, allowed] of RETIRED) {
    test(`${id}: refuses one and lets the other through`, () => {
      expect(reported(refused)).toContain(id)
      expect(reported(allowed)).not.toContain(id)
    })
  }

  test("every id has a fixture", () => {
    const tested = new Set(RETIRED.map(([id]) => id))
    expect(RETIRED_IDS.filter((id) => !tested.has(id))).toEqual([])
  })

  test("a component's own file may use its parts", () => {
    const strip = `import { tabClasses } from "@/components/tabs"`
    expect(reported(strip, "src/components/database/query/tab-strip.tsx")).toContain("tab-strip")
    const group = jsx(`<ToggleGroup type="single" value="a" />`)
    expect(reported(group, "src/components/segments.tsx")).not.toContain("toggle-group")
  })

  test("no page can bring back stat tiles or inline trend charts", () => {
    const day = "src/components/security/day-counts.tsx"
    for (const name of ["StatGrid", "StatTile", "StatButton", "TileBand"]) {
      expect(reported(`import { ${name} as Tile } from "../stat-tile"`, day)).toContain("stat-grid")
      expect(reported(`import { ${name} } from "./local"`)).toContain("stat-grid")
      expect(reported(`function ${name}() { return null }`, day)).toContain("stat-grid")
    }
    const grid = `import { StatGrid } from "@/components/stat-tile"`
    for (const file of [
      "src/components/stat-tile.tsx",
      "src/components/docker/container-readings.tsx",
      "src/components/docker/overview-containers.tsx",
      "src/app/(dashboard)/metrics/page.tsx",
      "src/components/logs/insights.tsx",
    ]) {
      expect(reported(grid, file)).toContain("stat-grid")
    }
    expect(reported(`import { Meter } from "../meter"`, day)).toEqual([])
    for (const name of ["Sparkline", "TileTrend"]) {
      expect(reported(`import { ${name} as Line } from "../sparkline"`, day)).toContain("stat-grid")
      expect(reported(`function ${name}() { return null }`, day)).toContain("stat-grid")
    }
  })

  // How often a fixture is refused as retired-name, so a line that should be
  // refused twice (the import and the re-export) shows both.
  const retiredName = (code, filename) =>
    reported(code, filename).filter((id) => id === "retired-name").length

  test("retired-name: each retired shim is refused, however it is reached", () => {
    for (const shim of [
      "stat-tile",
      "command-search/keycaps",
      "deploy/fact-line",
      "network/install",
      "network/rate-pair",
      "network/read-warning",
      "files/prompt-dialog",
      "git/name-dialog",
    ]) {
      expect(retiredName(`import { X } from "@/components/${shim}"`)).toBe(1)
      expect(retiredName(`export { X } from "@/components/${shim}"`)).toBe(1)
      expect(retiredName(`export * from "@/components/${shim}"`)).toBe(1)
      expect(retiredName(`const m = import("@/components/${shim}")`)).toBe(1)
      expect(retiredName(`type M = typeof import("@/components/${shim}")`)).toBe(1)
      // The same module, spelled with its extension, its index or a detour.
      expect(retiredName(`import { X } from "@/components/${shim}.tsx"`)).toBe(1)
      expect(retiredName(`import { X } from "@/components/${shim}/index"`)).toBe(1)
      expect(retiredName(`import { X } from "@/components/ui/../${shim}"`)).toBe(1)
      expect(retiredName(`import { X } from "@/components/${shim}/"`)).toBe(1)
    }
    // A relative path is the module it names.
    const beside = "src/components/deploy/insights.tsx"
    expect(retiredName(`import { Fact } from "./fact-line"`, beside)).toBe(1)
    expect(retiredName(`import { Fact } from "../fact-line"`, beside)).toBe(0)
    expect(retiredName(`import { Fact } from "@/components/fact-line"`, beside)).toBe(0)
    expect(retiredName(`import { Fact } from "./fact-line/index.tsx"`, beside)).toBe(1)
    // From outside src/, by the path into it.
    expect(
      retiredName(`import { X } from "../src/components/network/install"`, "scripts/x.ts"),
    ).toBe(1)
  })

  test("retired-name: each retired name is refused but from its home", () => {
    const homes = {
      RunStrip: "@/components/outcome-strip",
      CopyButton: "@/components/copy",
      CODE: "@/components/code",
      ShellWords: "@/components/code",
      generatePassword: "@/lib/password",
    }
    for (const [name, home] of Object.entries(homes)) {
      expect(retiredName(`import { ${name} } from "${home}"`)).toBe(0)
      expect(retiredName(`import { ${name} } from "${home}/"`)).toBe(0)
      expect(retiredName(`import { ${name} as Y } from "@/components/somewhere"`)).toBe(1)
      // Imported from its home and handed on: the hand-on is the shim coming back.
      expect(retiredName(`import { ${name} } from "${home}"\nexport { ${name} }`)).toBe(1)
      expect(retiredName(`export { ${name} } from "${home}"`)).toBe(1)
      expect(retiredName(`export { ${name} as Y } from "${home}"`)).toBe(1)
      expect(retiredName(`export { Y as ${name} } from "./y"`)).toBe(1)
      expect(retiredName(`export * as ${name} from "./y"`)).toBe(1)
      // The home by another spelling is the home.
      expect(retiredName(`import { ${name} } from "${home}.tsx"`)).toBe(0)
      expect(retiredName(`import { ${name} } from "${home}/index"`)).toBe(0)
    }
    // Every name of a home handed on at once.
    expect(retiredName(`export * from "@/components/code"`)).toBe(1)
    expect(retiredName(`export * from "../lib/password"`, "src/components/x.tsx")).toBe(1)
    expect(retiredName(`export * from "@/components/fact-line"`)).toBe(0)
    // A home is the home of its own names, not of the others.
    expect(retiredName(`export const CODE = /x/`, "src/components/copy.tsx")).toBe(1)
    expect(retiredName(`const X = 1\nexport { X as CopyButton }`, "src/lib/password.ts")).toBe(1)
    expect(
      retiredName(
        `import { Fact } from "@/components/deploy/fact-line"`,
        "src/components/code.tsx",
      ),
    ).toBe(1)
    expect(
      retiredName(`import { CODE } from "@/components/somewhere"`, "src/components/copy.tsx"),
    ).toBe(1)
    // The old homes, by name.
    expect(retiredName(`import { CopyButton } from "@/components/account-link/link-panel"`)).toBe(1)
    expect(retiredName(`import { CODE, ShellWords } from "@/components/deploy/run-evidence"`)).toBe(
      2,
    )
    expect(
      retiredName(`import { generatePassword } from "@/components/database/connect/rules"`),
    ).toBe(1)
    // A relative path to the home is the home.
    expect(
      retiredName(`import { CODE } from "../code"`, "src/components/deploy/run-evidence.tsx"),
    ).toBe(0)
    expect(
      retiredName(
        `import { generatePassword } from "../../lib/password"`,
        "src/components/system-users/x.tsx",
      ),
    ).toBe(0)
    // The home itself may declare and export its own name.
    expect(
      retiredName(
        `export function ShellWords() {}\nexport { ShellWords as S }`,
        "src/components/code.tsx",
      ),
    ).toBe(0)
    expect(retiredName(`export function generatePassword() {}`, "src/lib/password.ts")).toBe(0)
    // A name on Object's prototype is not a retired one, nor a module named so.
    expect(retiredName(`import { toString, constructor } from "@/lib/x"`)).toBe(0)
    expect(retiredName(`import { a } from "constructor"\nexport * from "toString"`)).toBe(0)
  })

  test("retired-name: local shims cannot replace the shared exports", () => {
    for (const [file, names] of Object.entries({
      "deploy/vocabulary": ["formatDuration", "shortIdentity"],
      "docker/stack-views": ["diffCounts", "splitImage"],
      "network/egress/marks": ["DOT"],
      "account/capabilities": ["ROLE_NAME", "ROLE_MARK", "ROLE_HUE"],
      "database/ops/access-parts": ["SecretField"],
      "proxy/site-form/fields": ["ListField"],
      "detail-list": ["Metric", "MetricStrip"],
    })) {
      for (const name of names) {
        expect(retiredName(`import { ${name} as Old } from "@/components/${file}"`)).toBe(1)
      }
    }
  })

  test("retired-name: only the unused renderer in each feature goes", () => {
    for (const [file, gone, live] of [
      ["backups/marks", ["DestinationGlyph"], "JobMark, ResourceMark, type Destination"],
      ["docker/shared", ["PortLink"], "pressInventoryRow, looksLikeDatabase"],
      ["github/repo/shared", ["ListBody"], "usePages, ShowMore"],
      [
        "security/line-list",
        ["LineList", "LineRow", "LineCell", "WIDE_GONE"],
        "HOLD_ROW, HOLD_TABLE, AddressLine",
      ],
      ["security/marks", ["ProcessList"], "Address"],
    ]) {
      for (const name of gone) {
        expect(retiredName(`import { ${name} as Old } from "@/components/${file}"`)).toBe(1)
        expect(retiredName(`export { ${name} } from "@/components/${file}"`)).toBe(1)
        expect(retiredName(`export const ${name} = 1`, `src/components/${file}.tsx`)).toBe(1)
      }
      expect(retiredName(`import { ${live} } from "@/components/${file}"`)).toBe(0)
    }
    expect(retiredName(`import type { ProcessList } from "@/lib/types"`)).toBe(0)
    expect(retiredName(`function ListBody() {}\nfunction LineList() {}`)).toBe(0)
  })

  test("retired-name: a module's retired names are refused, its other names are not", () => {
    const readings = "@/components/database/home/readings"
    const gateway = "@/components/network/gateway/reading"
    expect(retiredName(`import { compact, ago } from "${readings}"`)).toBe(2)
    expect(retiredName(`import { compact } from "${gateway}"`)).toBe(1)
    expect(retiredName(`import { perSecond, type Part } from "${readings}"`)).toBe(0)
    expect(retiredName(`import { totalWord, grown, splitList } from "${gateway}"`)).toBe(0)
    // `ago` left the readings only: lib/format is its home, and the gateway never had one.
    expect(retiredName(`import { ago, compactCount } from "@/lib/format"`)).toBe(0)
    // Beside them, by a relative path.
    expect(
      retiredName(`import { compact } from "./readings"`, "src/components/database/home/x.tsx"),
    ).toBe(1)
    expect(
      retiredName(`import { compact } from "./reading"`, "src/components/network/gateway/x.tsx"),
    ).toBe(1)
    expect(
      retiredName(
        `import { compact } from "../gateway/reading"`,
        "src/components/network/protection/x.tsx",
      ),
    ).toBe(1)
    // Handed on from them, or given by them again.
    expect(retiredName(`export { compact } from "${readings}"`)).toBe(1)
    expect(
      retiredName(`export { ago } from "@/lib/format"`, "src/components/database/home/readings.ts"),
    ).toBe(1)
    expect(
      retiredName(
        `export function compact(n) { return n }`,
        "src/components/network/gateway/reading.ts",
      ),
    ).toBe(1)
    expect(
      retiredName(
        `export function compact(n) { return n }`,
        "src/components/database/mongo/schema/fields.ts",
      ),
    ).toBe(0)
    // By another spelling of the module, or with the module as a folder.
    expect(retiredName(`import { compact } from "${readings}.ts"`)).toBe(1)
    expect(retiredName(`import { compact } from "${gateway}/index"`)).toBe(1)
    expect(retiredName(`import { compact } from "${readings}/"`)).toBe(1)
    expect(
      retiredName(
        `export function compact(n) { return n }`,
        "src/components/database/home/readings/index.ts",
      ),
    ).toBe(1)
    // An `export *` in either module could give a name back; elsewhere it is not theirs to say.
    const readingsFile = "src/components/database/home/readings.ts"
    expect(retiredName(`export * from "@/lib/format"`, readingsFile)).toBe(1)
    expect(
      retiredName(`export * as compact from "./x"`, "src/components/network/gateway/reading.ts"),
    ).toBe(1)
    expect(retiredName(`export * from "@/lib/format"`)).toBe(0)
    // A name on Object's prototype is not a retired one.
    expect(retiredName(`import { toString } from "${readings}"`)).toBe(0)
    expect(retiredName(`export function toString() {}`, readingsFile)).toBe(0)
    expect(retiredName(`import { name } from "constructor"`)).toBe(0)
    // A module may keep a `compact` of its own that it does not give.
    expect(retiredName(`function compact(n) { return n }`, readingsFile)).toBe(0)
  })

  test("retired-name: a retired name declared again is refused", () => {
    for (const name of ["updatedLabel", "testedLabel", "CODE", "ShellWords", "generatePassword"]) {
      expect(retiredName(`export const ${name} = (at) => at`)).toBe(1)
      expect(retiredName(`export function ${name}(at) { return at }`)).toBe(1)
      expect(retiredName(`export default function ${name}(at) { return at }`)).toBe(1)
      expect(retiredName(`export class ${name} {}`)).toBe(1)
      expect(retiredName(`export declare function ${name}(at: number): number`)).toBe(1)
    }
    // A name with a home is someone else's when it is only local.
    expect(retiredName(`const CODE = /\\.ts$/`, "scripts/move-files.ts")).toBe(0)
    expect(retiredName(`function generatePassword() {}`)).toBe(0)
    expect(retiredName(`const testedLabel = (at) => at`)).toBe(1)
    // A copy control declared again is copy-control's, said once.
    expect(reported(`export function CopyButton() { return null }`)).toEqual(["copy-control"])
    expect(reported(`function CopyIdentifier() { return null }`)).toEqual(["copy-control"])
    // The two label helpers have no home: from anywhere they are refused.
    expect(retiredName(`import { updatedLabel } from "@/components/proxy/freshness"`)).toBe(1)
    expect(retiredName(`import { testedLabel } from "@/components/proxy/config-test"`)).toBe(1)
  })

  test("a model decodes what is not an address", () => {
    const model = `export const dsn = (s) => decodeURIComponent(s)`
    expect(reported(model, "src/lib/dsn.ts")).not.toContain("route-params")
  })
})

describe("a field of several controls", () => {
  test("field-group: two controls under one Field's id are refused; a group or htmlFor is not", () => {
    const pair = `<Input aria-label="Setting 1 name" /><Input aria-label="Setting 1 value" />`
    expect(reported(jsx(`<Field label="Settings">${pair}</Field>`))).toContain("field-group")
    expect(reported(jsx(`<Field label="Settings" group>${pair}</Field>`))).not.toContain(
      "field-group",
    )
    expect(
      reported(jsx(`<Field label="Name" htmlFor="name"><Input id="name" /><Input /></Field>`)),
    ).not.toContain("field-group")
  })

  test("field-group: a control drawn per item is many", () => {
    const rows = jsx(`<Field label="Columns">
      {pairs.map((pair) => <Select key={pair} aria-label={pair} />)}
    </Field>`)
    expect(reported(rows)).toContain("field-group")
  })

  test("field-group: one control at a time, its own id, or a field inside is not", () => {
    const either = jsx(`<Field label="Which">
      <Segments label="Which" value={v} options={[]} onChange={set} />
      {typed ? <Textarea aria-label="Names" /> : <SearchInput aria-label="Filter" />}
    </Field>`)
    expect(reported(either)).not.toContain("field-group")
    const own = jsx(`<Field label="Name"><Input /><Input id="other" /></Field>`)
    expect(reported(own)).not.toContain("field-group")
    const named = jsx(`<Field label="Mode"><Input /><Switch aria-label="On" /></Field>`)
    expect(reported(named)).not.toContain("field-group")
    const nested = jsx(`<Field label="Pair" group><Field label="A"><Input /></Field></Field>`)
    expect(reported(nested)).not.toContain("field-group")
  })
})

/*
 * What a page may not reach for, as `bun run lint` asks it: these are settings of ESLint's own
 * rules in eslint.config.mjs, so the file itself is what is read.
 */
describe("the modules a page takes from the dashboard", () => {
  const eslint = new ESLint({ cwd: `${import.meta.dir}/..` })
  const refused = async (code, filePath = "src/components/example.tsx") => {
    const [{ messages }] = await eslint.lintText(code, { filePath })
    for (const m of messages) if (m.fatal) throw new Error(m.message)
    return messages
      .filter((m) => m.ruleId === "no-restricted-imports" || m.ruleId === "no-restricted-syntax")
      .map((m) => m.message)
      .join("\n")
  }

  test("a link is the dashboard's own, which asks for nothing while it is in view", async () => {
    const page = (from) =>
      `import Link from "${from}"\n${jsx(`<Link href="/docker">Docker</Link>`)}`
    expect(await refused(page("next/link"))).toContain("components/link.tsx")
    expect(await refused(page("@/components/link"))).toBe("")
    expect(await refused(page("next/link"), "src/components/link.tsx")).toBe("")
  }, 30_000)

  test("motion comes through the module that knows about Pause animations", async () => {
    const page = (from) => `import { motion } from "${from}"\n${jsx(`<motion.div layout />`)}`
    expect(await refused(page("motion/react"))).toContain("lib/motion-library.ts")
    expect(await refused(page("@/lib/motion-library"))).toBe("")
  }, 30_000)

  test("a line that names its page tells the pane so", async () => {
    expect(await refused(jsx(`<div data-identity="">shop</div>`))).toContain("NAMES_PAGE")
    const spread = `import { NAMES_PAGE } from "@/components/names-page"\n${jsx(`<div {...NAMES_PAGE}>shop</div>`)}`
    expect(await refused(spread)).toBe("")
  }, 30_000)
})
