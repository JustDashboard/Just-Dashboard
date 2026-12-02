import { describe, expect, test } from "bun:test"
import { filesystemName, pickFilesystems } from "./filesystems"

const GB = 1024 ** 3
const mount = (mountpoint, total, usedPercent, remote = false) => ({
  mountpoint,
  total,
  usedPercent,
  remote,
})
const points = (mounts) => mounts.map((m) => m.mountpoint)

describe("pickFilesystems", () => {
  const boot = mount("/boot", 1 * GB, 12)
  const efi = mount("/boot/efi", 0.1 * GB, 6)
  const root = mount("/", 38 * GB, 31)
  const data = mount("/mnt/data", 100 * GB, 40)
  const box = mount("/mnt/storagebox", 5000 * GB, 0, true)

  test("all of them while they fit, as they came", () => {
    expect(pickFilesystems([root, boot, efi, box], 4)).toEqual([root, boot, efi, box])
  })

  test("a large share with nothing on it is not left out for a boot partition", () => {
    expect(points(pickFilesystems([root, boot, efi, data, box], 4))).toEqual([
      "/",
      "/boot",
      "/mnt/data",
      "/mnt/storagebox",
    ])
  })

  test("one past its line is drawn whatever its size", () => {
    const full = mount("/boot/efi", 0.1 * GB, 96)
    const amber = mount("/boot", 1 * GB, 78)
    expect(points(pickFilesystems([root, amber, full, data, box], 4))).toEqual([
      "/",
      "/boot",
      "/boot/efi",
      "/mnt/storagebox",
    ])
  })

  test("past the limit, the fullest of those past their line", () => {
    const tight = [91, 76, 99, 84].map((used, i) => mount(`/srv/${i}`, GB, used))
    expect(points(pickFilesystems([root, ...tight], 3))).toEqual(["/srv/0", "/srv/2", "/srv/3"])
  })

  test("the root stays among shares that are all larger", () => {
    const shares = [1, 2, 3, 4].map((n) => mount(`/mnt/${n}`, n * 1000 * GB, 20, true))
    expect(points(pickFilesystems([root, ...shares], 4))).toEqual([
      "/",
      "/mnt/2",
      "/mnt/3",
      "/mnt/4",
    ])
  })

  test("the list it was given keeps its order", () => {
    const mounts = [box, data, efi, boot, root]
    pickFilesystems(mounts, 2)
    expect(mounts).toEqual([box, data, efi, boot, root])
  })
})

test("a FUSE filesystem is named for the program that serves it", () => {
  expect(filesystemName("fuse.rclone")).toBe("rclone")
  expect(filesystemName("fuse.sshfs")).toBe("sshfs")
  expect(filesystemName("fuseblk")).toBe("fuseblk")
  expect(filesystemName("fuse")).toBe("fuse")
  expect(filesystemName("nfs4")).toBe("nfs4")
})
