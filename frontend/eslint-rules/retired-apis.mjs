import path from "node:path"

import { classes, elementName, elementOf, literalProp } from "./design-system.mjs"

/**
 * The components and habits the 0.9.0 UI-system pass retired, as an ESLint
 * plugin.
 *
 * `design-system.mjs` refuses a value typed by hand where a token exists. This
 * refuses the other half: a pattern assembled by hand where a component owns
 * it, and a name that was kept only so its callers could move. Each of these
 * had a count when the pass began (341 `FactDot`s, 75 files of `tabClasses`,
 * 55 raw `ToggleGroup`s, 17 hand-built menus, three `CopyButton`s), and each
 * count came from the same place: the shared component existed, and nothing
 * said so at the moment the copy was typed.
 *
 * An id has homes, the files that are the component and so are allowed its
 * parts. A message names the replacement and the page of
 * `docs/internal/frontend/components/` that describes it.
 */

const src = (pattern) => new RegExp(`src[\\\\/]${pattern}`)
const UI = src("components[\\\\/]ui[\\\\/]")

/**
 * The glyphs a "more" menu opens from, by the name they are imported under
 * (`components/icons.tsx` calls it `More`; the icon sets call it the rest).
 */
const MORE_GLYPH =
  /^(?:More|MoreHorizontal|MoreVertical|Ellipsis|EllipsisHorizontal|EllipsisVertical|Dots|DotsHorizontal|DotsVertical)(?:Icon)?$/

/** The local names a hand-drawn copy control goes by. */
const COPY_CONTROL = /^Copy(?:Button|Identifier|Line|Path|List|Chip)$/

/** The day counts were the last place that still showed a row of figure tiles. */
const STAT_COMPONENT = /^(?:StatGrid|StatTile|StatButton|TileBand|Sparkline|TileTrend)$/

/**
 * The names #727 retired once their callers had moved: a module that only
 * re-exported another, a name re-exported beside its caller, and a label
 * helper that was `ago` with a word in front. A name is refused when it is
 * imported from anywhere but its home, re-exported, or declared again, and a
 * retired module when anything imports or re-exports from it. A specifier is
 * read as the `@/` path it names, so `./fact-line` beside the old shim is the
 * shim, and so is `@/components/deploy/fact-line.tsx`. A home is a module, not
 * a file that may say anything: `components/code` may give `CODE`, and is
 * refused `CopyButton` as any other file is.
 */
const RETIRED_MODULES = {
  // No prototype, so a name such as `toString` is not found in it.
  __proto__: null,
  "@/components/stat-tile": "Use ReadingLine from components/reading-line or a fact.",
  "@/components/command-search/keycaps":
    "Use Keycaps, KEYCAP and useLauncherKeys from components/keycaps.",
  "@/components/network/rate-pair": "Use InOut, RX and TX from components/in-out.",
  "@/components/network/read-warning": "Use StaleNotice from components/stale.",
  "@/components/files/prompt-dialog": "Use usePrompt from components/prompt-dialog.",
  "@/components/git/name-dialog": "Use PromptDialog from components/prompt-dialog.",
  "@/components/deploy/fact-line": "Import FactLine and Fact from components/fact-line.",
  "@/components/network/install": "Import the install hand-off from components/install-handoff.",
}
/**
 * Names a module no longer gives, though the module stays for its other
 * exports: refused when imported or re-exported from it, and when the module
 * gives one again.
 */
const RETIRED_FROM = {
  __proto__: null,
  "@/components/backups/marks": {
    __proto__: null,
    DestinationGlyph: "Use destinationProduct on the job's destination fact.",
  },
  "@/components/docker/shared": {
    __proto__: null,
    PortLink: "Use PortTag or PortList from docker/exposure so the binding determines the link.",
  },
  "@/components/github/repo/shared": {
    __proto__: null,
    ListBody: "Use the repository view's own loading, retained, empty and retry states.",
  },
  "@/components/security/line-list": {
    __proto__: null,
    LineList: "Use the holds table with HOLD_TABLE.",
    LineRow: "Use the table row with HOLD_ROW.",
    LineCell: "Use table cells and AddressLine for an address or range.",
    WIDE_GONE: "Use the holds table's own narrow layout.",
  },
  "@/components/security/marks": {
    __proto__: null,
    ProcessList: "Use the process readings where the peer is inspected.",
  },
  "@/components/proxy/site-form/fields": {
    __proto__: null,
    ListField: "Use components/list-field, or SiteListField inside the site form.",
  },
  "@/components/deploy/vocabulary": {
    __proto__: null,
    formatDuration: "Use duration from lib/format.",
    shortIdentity: "Use shortDigest from lib/format.",
  },
  "@/components/docker/stack-views": {
    __proto__: null,
    splitImage: "Use splitImage from docker/container.",
    diffCounts: "Use diffCounts from lib/line-diff.",
  },
  "@/components/network/egress/marks": {
    __proto__: null,
    DOT: "Use TONE_DOT from components/tone.",
  },
  "@/components/database/ops/access-parts": {
    __proto__: null,
    SecretField: "Use components/secret-field.",
  },
  "@/components/account/capabilities": {
    __proto__: null,
    ROLE_NAME: "Use account/role.",
    ROLE_HUE: "Use account/role.",
    ROLE_MARK: "Use account/role.",
  },
  "@/components/detail-list": {
    __proto__: null,
    Metric: "Use FormFact.",
    MetricStrip: "Use FormFacts.",
  },
  "@/components/database/home/readings": {
    __proto__: null,
    compact: "Use `compactCount(value, { exactBelow: 10_000 })` from lib/format.",
    ago: "Import `ago` from lib/format.",
  },
  "@/components/network/gateway/reading": {
    __proto__: null,
    compact: "Use `compactCount` from lib/format.",
  },
}
const RETIRED_NAMES = {
  __proto__: null,
  RunStrip: {
    home: "@/components/outcome-strip",
    says: "Use RunStrip from components/outcome-strip.",
  },
  InfoTip: { says: "Use Explain from components/explain." },
  NetworkReadWarning: { says: "Use StaleNotice from components/stale." },
  ReadError: { says: "Use ErrorState with retryable." },
  RatePair: { says: "Use InOut from components/in-out." },
  NameDialog: { says: "Use PromptDialog from components/prompt-dialog." },
  tabClasses: { says: "Use ViewTabs from components/tabs." },
  CopyButton: { home: "@/components/copy", says: "Import CopyButton from components/copy." },
  CODE: { home: "@/components/code", says: "Import CODE from components/code." },
  ShellWords: { home: "@/components/code", says: "Import ShellWords from components/code." },
  generatePassword: {
    home: "@/lib/password",
    says: "Import generatePassword from lib/password: a password is not a database rule.",
  },
  updatedLabel: {
    says: 'Use `<Ago at verb="Updated" units={2} />` (components/ago), or `ago` from lib/format for the words.',
  },
  testedLabel: {
    says: 'Use `<Ago at verb="tested" />` (components/ago), or `ago` from lib/format for the words.',
  },
}
/** Each home, with the retired names an `export *` from it would hand on. */
const HOMED = Object.entries(RETIRED_NAMES).reduce((homed, [name, { home }]) => {
  if (home) homed[home] = [...(homed[home] ?? []), name]
  return homed
}, Object.create(null))

const RULES = {
  "fact-dot": {
    homes: [
      src("components[\\\\/]fact-line\\.tsx$"),
      src("components[\\\\/]identity-header\\.tsx$"),
    ],
    message:
      "FactDot is retired: a dot drawn as its own item is left at the end of a line when the next fact wraps. Write the line as a FactLine of Fact children (components/fact-line.tsx), or pass an identity header's `facts` as Facts; HostFact is `Fact product` (components/values-facts.md).",
  },
  "host-identity": {
    homes: [src("components[\\\\/]identity-header\\.tsx$")],
    message:
      "HostIdentity is the old name of IdentityHeader. Import IdentityHeader from components/identity-header (components/page-header.md).",
  },
  "tab-strip": {
    homes: [src("components[\\\\/]tabs\\.tsx$"), src("components[\\\\/]ui[\\\\/]tabs\\.tsx$")],
    message:
      "A view strip assembled by hand. tabClasses and a raw TabsPrimitive.List gave 75 files four keyboard and ARIA models for one mark. Use ViewTabs (or ViewTabList inside a Tabs you hold), and ViewControl around a link that changes route, from components/tabs.tsx (components/tabs-chips-segments.md).",
  },
  "toggle-group": {
    homes: [src("components[\\\\/]segments\\.tsx$"), UI],
    message:
      'A raw single ToggleGroup. Use Segments (components/segments.tsx): it requires a label, takes its name from a Field, and ignores the empty value a second press sends. `type="multiple"` stays a ToggleGroup (components/tabs-chips-segments.md).',
  },
  "more-menu": {
    homes: [src("components[\\\\/]verbs\\.tsx$"), UI],
    message:
      "A “more” menu assembled by hand. Describe the verbs and hand them to VerbMenu, VerbActions or VerbBar (components/verbs.tsx): they draw the trigger, put a destructive verb last in its own ink and make a verb with an `href` a link (components/menus.md).",
  },
  clipboard: {
    homes: [src("lib[\\\\/]clipboard\\.ts$"), src("components[\\\\/]copy\\.tsx$")],
    message:
      "The clipboard is reached through lib/clipboard.ts (copyText, copyTextQuietly, copyPending, pasteText, canPaste), which checks that there is one and says the one sentence when there is not. A copy control is CopyButton, CopyIdentifier, CopyAction or CopyValue from components/copy.tsx, and useCopy (hooks/use-copy) gives a tick of its own (components/values.md).",
  },
  "panel-plain": {
    homes: [],
    message:
      "Panel is plain by default. Omit plain on Panel and ChartPanel. Add framed on Panel where the section needs an edge (components/surfaces.md).",
  },
  "copy-control": {
    homes: [src("components[\\\\/]copy\\.tsx$")],
    message:
      "A copy control declared beside its caller. Use CopyButton, CopyIdentifier, CopyAction or CopyValue from components/copy.tsx, and CodeLine or CodeBlock from components/code.tsx for a value with its copy (components/values.md).",
  },
  "list-skeleton": {
    homes: [src("components[\\\\/]choice-row\\.tsx$")],
    message:
      "A list of cards imitated while it loads. Use ChoiceListSkeleton (components/choice-row.tsx), which is a ChoiceRow's height, in place of GhostRows, CardRowsSkeleton, CardsSkeleton, a LoadingRows reshaped with `[&>*]:rounded-xl`, or a Skeleton typed at a row's height (components/card-row.md).",
  },
  sweep: {
    homes: [src("components[\\\\/]loading\\.tsx$")],
    message:
      "A sweep bar drawn by hand. Use Sweep (components/loading.tsx): one fill, one track, and one answer to reduced motion and to “Pause animations” (components/states.md).",
  },
  "status-dot": {
    homes: [src("components[\\\\/]status-dot\\.tsx$"), UI],
    message:
      "A status dot typed by hand. Use StatusDot (components/status-dot.tsx): `tone` for the colour, `live` for one that breathes, `corner` with a label for the dot on a mark, so the state is said and not only coloured (components/status-tag.md).",
  },
  "stat-grid": {
    homes: [],
    message:
      "Use a ReadingLine, a fact or a filter with a count. Keep history in a separate chart (components/readings.md).",
  },
  "icon-button": {
    homes: [src("components[\\\\/]icon-action\\.tsx$"), UI],
    message:
      "An icon-only Button. Use IconAction (components/icon-action.tsx): its `label` is required and is both the accessible name and the tooltip. A Button that is a trigger's child (`asChild`) or draws something of its own stays a Button (components/menus.md).",
  },
  "back-link": {
    homes: [],
    message:
      "A back link built as a constant. Pass `back={{ href, label }}` to PageContext, IdentityHeader or DetailPage (components/page.tsx), which draw the one BackLink (components/page-header.md).",
  },
  "retired-name": {
    // A name's home is checked name by name (RETIRED_NAMES), not file by file.
    homes: [],
    message: "A name retired once its callers moved (#727).",
  },
  "route-params": {
    homes: [src("lib[\\\\/]route-params\\.ts$")],
    message:
      "A route segment decoded by hand. decodeURIComponent throws on a stray “%” and takes the page to the error screen; read the segment with decodeSegment from lib/route-params.ts (components/values.md).",
  },
}

/**
 * A module specifier as the `@/` path it names: `../code` from
 * `src/components/deploy/` is `@/components/code`, and so are
 * `@/components/code.tsx` and `@/components/code/index`. A package name, or a
 * path that leaves `src/`, is returned as written.
 */
function moduleOf(from, filename) {
  if (typeof from !== "string") return from
  let at
  if (from.startsWith(".")) {
    const full = path.resolve(path.dirname(filename), from).replaceAll("\\", "/")
    const root = full.lastIndexOf("/src/")
    if (root < 0) return from
    at = full.slice(root + "/src/".length)
  } else if (from.startsWith("@/")) {
    // normalize keeps a trailing slash, which names the same module.
    at = path.posix.normalize(from.slice("@/".length)).replace(/\/$/, "")
  } else return from
  return `@/${at.replace(/\.(?:tsx?|jsx?|mjs)$/, "").replace(/\/index$/, "")}`
}

/** A string specifier's value, from a literal or a type's `import("…")`. */
function specifierOf(node) {
  const literal = node?.type === "TSLiteralType" ? node.literal : node
  return literal?.type === "Literal" && typeof literal.value === "string"
    ? literal.value
    : undefined
}

/** Whether a JSX subtree draws an element of one of these names. */
function draws(node, test) {
  if (!node || typeof node !== "object") return false
  if (node.type === "JSXOpeningElement" && test(elementName(node) ?? "")) return true
  for (const key of Object.keys(node)) {
    if (key === "parent") continue
    const child = node[key]
    if (Array.isArray(child)) {
      if (child.some((item) => draws(item, test))) return true
    } else if (child && typeof child.type === "string" && draws(child, test)) return true
  }
  return false
}

const hasProp = (element, prop) =>
  element.attributes.some((a) => a.type === "JSXAttribute" && a.name?.name === prop)

const rule = {
  meta: {
    type: "problem",
    docs: { description: "Use the shared component, not the pattern or the name it retired." },
    // `off` names the ids a file is not held to yet. eslint.config.mjs lists
    // each such file with its reason, and the list only shrinks.
    schema: [
      {
        type: "object",
        properties: { off: { type: "array", items: { type: "string" } } },
        additionalProperties: false,
      },
    ],
  },
  create(context) {
    const filename = context.filename ?? ""
    const off = new Set(context.options[0]?.off ?? [])
    const on = (id) => !off.has(id) && !RULES[id].homes.some((home) => home.test(filename))
    const report = (id, node, says) => {
      if (on(id))
        context.report({ node, message: `[${id}] ${RULES[id].message}${says ? ` ${says}` : ""}` })
    }
    const page = /\.tsx$/.test(filename) || src("app[\\\\/]").test(filename)
    // The module this file is, so a home may give its own retired names.
    const self = moduleOf(`./${path.basename(filename)}`, filename)
    // A retired name this file may not give: any but the ones it is the home of.
    const foreign = (name) => RETIRED_NAMES[name] && RETIRED_NAMES[name].home !== self
    // The names this file may no longer give, when it is a module that gave them.
    const given = RETIRED_FROM[self]
    const panels = new Set()

    const classList = (node, text) => {
      if (typeof text !== "string" || text.length === 0) return
      const list = classes(text).map((c) => c.utility)
      if (list.includes("animate-sweep")) report("sweep", node)
      // The 6px dot: round, that size, and a ground. A dot that is a drawing
      // (a browser's window buttons) says so on its own disable line.
      if (
        list.includes("rounded-full") &&
        list.includes("size-1.5") &&
        list.some((c) => /^bg-/.test(c))
      )
        report("status-dot", node)
      // LoadingRows forced into card shape.
      if (classes(text).some((c) => c.utility === "rounded-xl" && c.variants.includes("[&>*]")))
        report("list-skeleton", node)
      // A Skeleton at a ChoiceRow's height and radius is a ChoiceRow's.
      const element = elementOf(node)
      if (
        elementName(element) === "Skeleton" &&
        list.includes("rounded-xl") &&
        list.some((c) => /^(?:min-)?h-(?:14|\[3\.5rem\]|\[3\.625rem\]|\[56px\]|\[58px\])$/.test(c))
      )
        report("list-skeleton", node)
    }

    return {
      ImportDeclaration(node) {
        const from = moduleOf(node.source.value, filename)
        if (RETIRED_MODULES[from]) report("retired-name", node.source, RETIRED_MODULES[from])
        for (const specifier of node.specifiers) {
          if (specifier.type === "ImportSpecifier") {
            const name = specifier.imported.name ?? specifier.imported.value
            const retired = RETIRED_NAMES[name]
            if (retired && retired.home !== from) report("retired-name", specifier, retired.says)
            const gone = RETIRED_FROM[from]?.[name]
            if (gone) report("retired-name", specifier, gone)
          }
        }
        for (const specifier of node.specifiers) {
          if (specifier.type !== "ImportSpecifier") continue
          const name = specifier.imported.name ?? specifier.imported.value
          const local = specifier.local.name
          if (
            (from === "@/components/panel" && name === "Panel") ||
            (from === "@/components/chart-panel" && name === "ChartPanel")
          )
            panels.add(local)
          if (name === "FactDot" || name === "HostFact") report("fact-dot", specifier)
          if (name === "HostIdentity" || local === "HostIdentity")
            report("host-identity", specifier)
          if (name === "tabClasses") report("tab-strip", specifier)
          if (name === "GhostRows" || name === "CardRowsSkeleton" || name === "CardsSkeleton")
            report("list-skeleton", specifier)
          if (STAT_COMPONENT.test(name)) report("stat-grid", specifier)
        }
      },
      // A retired module handed on, and a retired name handed on, under its
      // own name or another, from a file that is not its home.
      "ExportNamedDeclaration, ExportAllDeclaration"(node) {
        const from = node.source && moduleOf(node.source.value, filename)
        if (from && RETIRED_MODULES[from])
          report("retired-name", node.source, RETIRED_MODULES[from])
        for (const specifier of (from && node.specifiers) || []) {
          const gone = RETIRED_FROM[from]?.[specifier.local.name ?? specifier.local.value]
          if (gone) report("retired-name", specifier, gone)
        }
        if (node.type !== "ExportAllDeclaration") return
        // `export * as CODE` gives the name; a bare `export *` from a home
        // hands on every retired name the home gives, and one in a module that
        // gave `compact` may give it again.
        const as = node.exported && (node.exported.name ?? node.exported.value)
        if (as && foreign(as)) report("retired-name", node, RETIRED_NAMES[as].says)
        else if (!as && from && HOMED[from] && from !== self)
          report(
            "retired-name",
            node,
            `\`export *\` from ${from.slice("@/".length)} hands on ${HOMED[from].join(" and ")}: name the exports this file gives.`,
          )
        if (as && given?.[as]) report("retired-name", node, given[as])
        else if (!as && given)
          report(
            "retired-name",
            node,
            `This module no longer gives ${Object.keys(given).join(" or ")}, and \`export *\` could give one again: name the exports.`,
          )
      },
      "ImportExpression, TSImportType"(node) {
        const from = moduleOf(specifierOf(node.source ?? node.argument), filename)
        if (from && RETIRED_MODULES[from])
          report("retired-name", node.source ?? node.argument, RETIRED_MODULES[from])
      },
      ExportSpecifier(node) {
        const local = node.local.name ?? node.local.value
        const exported = node.exported.name ?? node.exported.value
        const name = [local, exported].find(foreign)
        if (name) report("retired-name", node, RETIRED_NAMES[name].says)
        if (given?.[exported]) report("retired-name", node, given[exported])
      },
      // A retired name declared again is the copy coming back.
      "FunctionDeclaration, TSDeclareFunction, ClassDeclaration, VariableDeclarator"(node) {
        const name = node.id?.type === "Identifier" ? node.id.name : undefined
        if (!name) return
        // A label helper declared at all is the copy coming back; a name with a
        // home only when it is exported again, since a local `CODE` in a
        // script is some other code. A copy control is copy-control's to say.
        const retired = RETIRED_NAMES[name]
        const exported = /^Export(?:Named|Default)Declaration$/.test(
          (node.type === "VariableDeclarator" ? node.parent?.parent : node.parent)?.type ?? "",
        )
        if (retired && !COPY_CONTROL.test(name) && foreign(name) && (exported || !retired.home))
          report("retired-name", node.id, retired.says)
        if (exported && given?.[name]) report("retired-name", node.id, given[name])
        if (name === "GhostRows" || name === "CardRowsSkeleton" || name === "CardsSkeleton")
          report("list-skeleton", node.id)
        if (COPY_CONTROL.test(name)) report("copy-control", node.id)
        if (STAT_COMPONENT.test(name)) report("stat-grid", node.id)
        if (
          name === "BACK" &&
          node.type === "VariableDeclarator" &&
          (node.init?.type === "JSXElement" || node.init?.type === "JSXFragment")
        )
          report("back-link", node.id)
      },
      JSXOpeningElement(node) {
        const name = elementName(node)
        if (node.name.type === "JSXMemberExpression") {
          if (node.name.object.name === "TabsPrimitive" && name === "List")
            report("tab-strip", node)
          return
        }
        if (panels.has(name) && hasProp(node, "plain")) report("panel-plain", node)
        if (name === "ToggleGroup" && literalProp(node, "type") !== "multiple")
          report("toggle-group", node)
        if (name === "DropdownMenuTrigger" && draws(node.parent, (n) => MORE_GLYPH.test(n)))
          report("more-menu", node)
        if (
          name === "Button" &&
          /^icon(?:-|$)/.test(String(literalProp(node, "size") ?? "")) &&
          !hasProp(node, "asChild") &&
          !asChildOf(node)
        )
          report("icon-button", node)
      },
      MemberExpression(node) {
        if (
          node.object.type === "Identifier" &&
          node.object.name === "navigator" &&
          node.property.type === "Identifier" &&
          node.property.name === "clipboard" &&
          !node.computed
        )
          report("clipboard", node)
      },
      CallExpression(node) {
        if (node.callee.type !== "Identifier") return
        if (node.callee.name === "tabClasses") report("tab-strip", node)
        // In a page or a component, the only thing there is to decode is the
        // address. A model (`.ts`) decodes other things: a DSN, a hash, a key.
        if (node.callee.name === "decodeURIComponent" && page) report("route-params", node)
      },
      Literal(node) {
        classList(node, node.value)
      },
      TemplateElement(node) {
        classList(node, node.value?.cooked)
      },
    }
  },
}

/**
 * Whether a Button is the child a trigger was given with `asChild`
 * (`<DropdownMenuTrigger asChild><Button size="icon" …`), or handed to a
 * component as a prop (`trigger={<Button …/>}`), which then makes it a
 * trigger's child: the trigger is the control, and the Button only its face.
 */
function asChildOf(node) {
  // Out through the expression it is written in (`{trigger ?? <Button …/>}`).
  let at = node.parent?.parent
  while (
    at &&
    (at.type === "JSXExpressionContainer" ||
      at.type === "LogicalExpression" ||
      at.type === "ConditionalExpression")
  ) {
    if (at.type === "JSXExpressionContainer" && at.parent?.type === "JSXAttribute") return true
    at = at.parent
  }
  if (at?.type !== "JSXElement" || !hasProp(at.openingElement, "asChild")) return false
  // A tooltip around an icon Button is what IconAction is.
  return elementName(at.openingElement) !== "TooltipTrigger"
}

const plugin = { rules: { retired: rule } }

export default plugin
export const RETIRED_IDS = Object.keys(RULES)
