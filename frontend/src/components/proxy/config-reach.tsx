"use client"

import { useMemo } from "react"
import { plural } from "@/lib/format"
import type { ProxyConfigFiles } from "@/lib/types"
import { cn } from "@/lib/utils"
import { Select, SelectItem } from "@/components/ui/select"
import {
  MAIN_NODE,
  includeMap,
  relativePath,
  type FileGroup,
  type IncludeFolder,
} from "@/components/proxy/config-tree"
import { MonoValue } from "@/components/wire/mono-value"

/** What a folder holds, in the words its row says. */
function folderWords(node: IncludeFolder, known: boolean): string {
  const read =
    node.read === 0
      ? `${plural(node.files, "file")} · ${known ? "not read" : "read state unknown"}`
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

/** Include sources belong to the folders they narrow to. A missing or
 * protected target is still listed, never opened by this control. */
export function ConfigFolderPicker({
  tree,
  groups,
  folder,
  onFolder,
}: {
  tree: ProxyConfigFiles
  groups: FileGroup[]
  folder: string | null
  onFolder: (folder: string | null) => void
}) {
  const map = useMemo(() => includeMap(tree.files, tree.root, tree.main), [tree])
  const folders = new Map([...map.reached, ...map.unread].map((node) => [node.folder, node]))
  const main = relativePath(tree.main, tree.root)
  const label = (name: string) => name || tree.root
  return (
    <Select
      value={folder === null ? "all" : `dir:${folder}`}
      onValueChange={(value) => onFolder(value === "all" ? null : value.slice(4))}
      size="sm"
      aria-label="Filter by folder"
      className="w-36 max-w-full @max-xs/files:w-full @lg/files:w-52"
      displayValue={
        <span className="truncate">{folder === null ? "All folders" : label(folder)}</span>
      }
      align="end"
      contentClassName="w-80"
    >
      <SelectItem value="all">All folders</SelectItem>
      {groups.map((group) => {
        const name = group.folder
        const node = folders.get(name)
        const from = node?.from
          .map((parent) => (parent === MAIN_NODE ? main : label(parent)))
          .join(", ")
        const hint = [
          group.entries.some((entry) => entry.path === tree.main) && main,
          from && `from ${from}`,
          node
            ? folderWords(node, tree.includesKnown)
            : group.entries.every((entry) => entry.protected)
              ? "Password files · hidden"
              : undefined,
        ]
          .filter(Boolean)
          .join(" · ")
        return (
          <SelectItem
            key={name}
            value={`dir:${name}`}
            hint={
              hint && (
                <span
                  className={cn(
                    node?.broken ? "text-destructive" : node?.backups ? "text-warning" : undefined,
                  )}
                >
                  {hint}
                </span>
              )
            }
          >
            <MonoValue value={label(name)} />
          </SelectItem>
        )
      })}
    </Select>
  )
}
