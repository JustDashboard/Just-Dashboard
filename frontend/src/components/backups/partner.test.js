import { expect, test } from "bun:test"
import { keptReading, partnerSentence, targetLabel } from "./shared"

const partner = {
  targetKind: "sftp",
  target: { host: "100.101.1.2", username: "jdpeer-7a0d3c1e", path: "/backups" },
  peer: "5b1f9a20-0000-4000-8000-000000000001",
  sourceJobId: 3,
}

test("a partner job says what it is, by the keeper's name when the hub gave one", () => {
  expect(targetLabel({ ...partner, peerName: "keeper-box" })).toBe("Backup partner · keeper-box")
  expect(targetLabel(partner)).toBe("Backup partner · 5b1f9a20-0000-4000-8000-000000000001")
  expect(targetLabel({ ...partner, peer: undefined })).toBe(
    "SFTP · jdpeer-7a0d3c1e@100.101.1.2:/backups",
  )
  expect(partnerSentence({ ...partner, peerName: "keeper-box" })).toBe(
    "A copy of job 3, kept on keeper-box, a backup partner paired in Just Hub.",
  )
})

test("what a partner keeps reads as nothing until its folder has been read", () => {
  const size = (n) => `${n} B`
  const ago = () => "2 hours ago"
  expect(keptReading({ known: false, bytes: 0, files: 0 }, size, ago)).toBe("")
  expect(keptReading({ known: true, bytes: 0, files: 0 }, size, ago)).toBe("nothing written yet")
  expect(
    keptReading(
      { known: true, bytes: 4096, files: 2, lastWriteAt: "2026-12-04T10:00:00Z" },
      size,
      ago,
    ),
  ).toBe("4096 B in 2 files · last written 2 hours ago")
  expect(keptReading({ known: true, bytes: 9, files: 100000, partial: true }, size, ago)).toBe(
    "at least 9 B in 100,000 files",
  )
})
