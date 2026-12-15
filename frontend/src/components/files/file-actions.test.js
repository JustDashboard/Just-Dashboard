import { describe, expect, test } from "bun:test"
import { fileVerbs } from "./file-actions"

const folder = {
  name: "shop",
  path: "/srv/shop",
  isDir: true,
  size: 0,
  mode: "drwxr-xr-x",
  modTime: "2026-12-10T09:00:00Z",
}

const actions = {
  onOpen: () => {},
  onView: () => {},
  onEdit: () => {},
  onRename: () => {},
  onDuplicate: () => {},
  onCopy: () => {},
  onCut: () => {},
  onExtract: () => {},
  onPermissions: () => {},
  onDelete: () => {},
  onEditImage: () => {},
  starred: false,
  colour: "default",
  onColour: () => {},
}

const ids = (groups) => groups.flat().map((verb) => verb.id)
const caps = (over) => ({ write: true, destruct: true, admin: true, terminal: true, ...over })

describe("a folder's menu", () => {
  test("offers a shell there only to a reader the terminal lets in", () => {
    // The terminal refuses an account without its capability, so the menu
    // offered a way in that went nowhere: a read-only account's, and an
    // administrator's whose role leaves the terminal out.
    expect(ids(fileVerbs(folder, caps(), actions))).toContain("shell")
    for (const without of [
      caps({ terminal: false }),
      { write: false, destruct: false, admin: false, terminal: false },
    ]) {
      const verbs = ids(fileVerbs(folder, without, actions))
      expect(verbs).not.toContain("shell")
      // Git is a read, and stays.
      expect(verbs).toContain("git")
    }
  })

  test("leaves the shell where it was: beside Git, after the downloads", () => {
    const groups = fileVerbs(folder, caps(), actions)
    const go = groups.find((group) => group.some((verb) => verb.id === "git"))
    expect(go.map((verb) => verb.id).slice(0, 2)).toEqual(["shell", "git"])
  })
})
