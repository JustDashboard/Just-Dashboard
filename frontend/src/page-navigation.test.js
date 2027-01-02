import { expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import ts from "typescript"

// Every new horizontal switch needs a reason. A pair of page views is still
// navigation. Only local tools, documents and inputs belong in this list.
const localSwitches = {
  "command-search/palette": ["ViewControl"],
  "database/connect/index": ["Where the database is"],
  "database/data/workbench": ["View of the table"],
  "database/generate/index": ["Generated files"],
  "database/generate/seed": ["Tables seeded"],
  "database/mongo/aggregations/pipeline-view": ["Result views"],
  "database/mongo/documents/index": ["Document views"],
  "database/mongo/explain": ["Explain views"],
  "database/ops/access-grants": ["Grants by level"],
  "database/query/rail": ["Saved queries, history, schema and snippets"],
  "database/query/results": ["What the statement returned"],
  "database/query/tab-strip": ["Open statements", "ViewControl"],
  "database/redis/keys/json-editor": ["How the document is read"],
  "database/redis/keys/stream-editor": ["What of the stream is shown"],
  "database/redis/keys/string-editor": ["How the value is read"],
  "database/schema/table-view": ["Readings of"],
  "deploy/logs-strip": ["Log view"],
  "deploy/new-project": ["Project source"],
  "docker/docker-logs-workbench": ["Log view"],
  "files/quick-open": ["Search mode"],
  "git/clone-dialog": ["Repository source"],
  "git/conflict-preview": ["Conflict versions"],
  // Both panes describe one open request and keep its review draft.
  "git/forge-preview": ["Views of #"],
  "git/github-panel": ["GitHub"],
  "git/github-review": ["Views of #", "Comment"],
  "git/repo-workspace": ["Repository views"],
  "logs/log-workspace": ["Log mode"],
  "logs/request-records": ["Log mode"],
  "proxy/config-editor": ["Views of"],
  "proxy/overview-logs": ["Log views"],
  "proxy/site-form": ["TabsList"],
  "proxy/site-import": ["TabsList"],
  "proxy/site-logs": ["Log view"],
  "proxy/site-traffic-view": ["Traffic views"],
  "security/rule-form": ["TabsList"],
  // The phone's way between the product's places, not between a page's views.
  "shell/tab-bar": ["Link"],
  "terminal/workspace-tools": ["ViewControl"],
}

function switches(path, source) {
  const found = []
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest)
  function visit(node, page) {
    if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) {
      const tag = node.openingElement ?? node
      const name = tag.tagName.getText(file)
      const attr = (key) => tag.attributes.properties.find((prop) => prop.name?.text === key)
      const value = (key) => attr(key)?.initializer?.getText(file) ?? ""
      if (["Tabs", "ViewTabs", "TabsPrimitive.Root"].includes(name)) {
        page = !!attr("pageViews") && value("pageViews") !== "{false}"
      }
      const list = ["ViewTabs", "ViewTabList", "TabsList", "TabsPrimitive.List"].includes(name)
      const custom = ["aria-pressed", "aria-selected", "aria-current"].some((key) =>
        /\b(view|tab)\b/.test(value(key)),
      )
      if ((list && !page) || name === "ViewControl" || value("role") === '"tablist"' || custom) {
        const label = value("label") || value("aria-label")
        found.push(
          label
            .replace(/^[{"`]+|["}]$/g, "")
            .split("${")[0]
            .trim() || name,
        )
      }
    }
    ts.forEachChild(node, (child) => visit(child, page))
  }
  visit(file, false)
  return found
}

test("only reviewed tool and input switches stay horizontal, including custom buttons and links", () => {
  const actual = {}
  for (const path of new Bun.Glob("{app,components}/**/*.tsx").scanSync(import.meta.dir)) {
    if (["components/tabs.tsx", "components/ui/tabs.tsx"].includes(path)) continue
    const source = readFileSync(join(import.meta.dir, path), "utf8")
    if (
      !/<(ViewTab|ViewControl|Tabs)|tablist|aria-(current|pressed|selected)=\{[^}]*\b(view|tab)\b/.test(
        source,
      )
    )
      continue
    const local = switches(path, source)
    if (local.length) actual[path.replace(/^components\//, "").replace(/\.tsx$/, "")] = local
  }
  expect(actual).toEqual(localSwitches)
})
