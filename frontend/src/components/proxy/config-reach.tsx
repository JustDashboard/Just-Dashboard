"use client"

import { FileText, FolderOpen } from "@/components/icons"
import { plural } from "@/lib/format"
import { cn } from "@/lib/utils"
import { ProductGlyph } from "@/components/product-logo"
import { WireMark } from "@/components/wire/wire"
import { Panel, PanelBody, PanelHeader } from "@/components/panel"
import { Row, RowList } from "@/components/row-list"
import {
  MAIN_NODE,
  relativePath,
  type IncludeFolder,
  type IncludeMap,
} from "@/components/proxy/config-tree"

type Tone = "logo" | "warning" | "danger" | "neutral"

function folderTone(node: IncludeFolder): Tone {
  if (node.read === 0) return "neutral"
  if (node.broken > 0) return "danger"
  if (node.backups > 0) return "warning"
  return "logo"
}

/** What a folder holds, in the words its row says. */
function folderWords(node: IncludeFolder): string {
  const read =
    node.read === 0
      ? `${plural(node.files, "file")}, none read`
      : node.read === node.files
        ? `${plural(node.files, "file")} read`
        : `${node.read} of ${plural(node.files, "file")} read`
  const extra = [
    node.broken > 0 && `${node.broken} pointing at nothing`,
    node.backups > 0 && `${plural(node.backups, "backup")} read`,
    node.managed > 0 && `${node.managed} managed`,
  ].filter(Boolean)
  return [read, ...extra].join(" · ")
}

/**
 * The nginx directory as nginx walks it, as a list: the main file, then each
 * folder it reaches in the order it reaches them, each saying where nginx
 * reaches it from (sites-enabled's links into sites-available, a site into
 * snippets) and what nginx reads there; then the folders it reads nothing in.
 * A folder's mark is red where a link in it points at nothing, amber where
 * nginx reads a backup there.
 *
 * Pressing a folder narrows the list of files under it to that folder;
 * pressing the main file opens it. Until 0.9.22 it was a wiring picture of the
 * same includes, lane by lane (#721).
 */
export function ConfigReach({
  map,
  root,
  main,
  hint,
  onFolder,
  onOpenMain,
}: {
  map: IncludeMap
  root: string
  main: string
  /** The main file's line under its name: the last test, where there is one. */
  hint?: React.ReactNode
  onFolder: (folder: string) => void
  onOpenMain: () => void
}) {
  const mainName = relativePath(main, root)
  const label = (folder: string) => (folder === "" ? root : folder)
  const reached = [...map.reached].sort((a, b) => a.depth - b.depth)
  return (
    <Panel plain>
      <PanelHeader title="What nginx reads" />
      <PanelBody>
        <RowList aria-label="What nginx reads">
          <Row
            onClick={onOpenMain}
            leading={
              <WireMark tone="logo" size="sm">
                <ProductGlyph id="nginx" />
              </WireMark>
            }
            title={<span className="font-mono">{mainName}</span>}
            subtitle={hint ?? "the main file"}
          />
          {[...reached, ...map.unread].map((node) => {
            const from = node.from
              .map((parent) => (parent === MAIN_NODE ? mainName : label(parent)))
              .join(", ")
            const Glyph = node.folder === "" ? FileText : FolderOpen
            const tone = folderTone(node)
            return (
              <Row
                key={node.folder}
                onClick={() => onFolder(node.folder)}
                leading={
                  <WireMark tone={tone} size="sm">
                    <Glyph aria-hidden />
                  </WireMark>
                }
                title={
                  <span className={cn("font-mono", node.read === 0 && "text-muted-foreground")}>
                    {label(node.folder)}
                  </span>
                }
                subtitle={
                  <span
                    className={cn(
                      tone === "danger" && "text-destructive",
                      tone === "warning" && "text-warning",
                    )}
                  >
                    {node.read > 0 ? `from ${from} · ` : "not read · "}
                    {folderWords(node)}
                  </span>
                }
              />
            )
          })}
        </RowList>
      </PanelBody>
    </Panel>
  )
}
