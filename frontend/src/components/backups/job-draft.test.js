import { describe, expect, test } from "bun:test"
import {
  addFolder,
  adoptPicks,
  draftBody,
  draftProblem,
  nameTaken,
  placeLabel,
  removeManual,
  startDraft,
  whatProblem,
  whenProblem,
  whereProblem,
  withPicks,
} from "./job-draft"
import { backupInputs, pickedInputs, toggleResourcePick } from "./resource-picks"

const NIGHTLY = { preset: "daily", minute: "0", hour: "3", weekday: "1", custom: "" }
const volume = {
  kind: "volume",
  id: "n8n_data",
  name: "n8n_data",
  paths: ["/var/lib/docker/volumes/n8n_data/_data"],
  suggest: {
    name: "n8n data",
    sources: ["/var/lib/docker/volumes/n8n_data/_data"],
    pauseContainers: ["n8n"],
  },
  coveredBy: [],
  protected: false,
}
const database = {
  kind: "database",
  id: "4",
  connectionId: 4,
  name: "orders",
  suggest: { name: "orders", sources: [], databaseDumps: [4] },
  coveredBy: [],
  protected: false,
}
const elsewhere = { ...volume, id: "share", name: "share", elsewhere: "network", paths: [] }
const resources = [volume, database, elsewhere]
const fresh = (prefill) => startDraft({ prefill, resources, schedule: NIGHTLY })
const saved = (fields) => ({
  id: 9,
  revision: 3,
  name: "Orders nightly",
  sources: ["/srv/app"],
  excludes: [],
  targetKind: "local",
  target: { path: "/var/backups/just-dashboard" },
  schedule: "0 3 * * *",
  retention: 7,
  retentionDays: 0,
  enabled: true,
  encrypt: false,
  ...fields,
})

describe("a new backup's draft", () => {
  test("starts on defaults that work once something is picked", () => {
    const draft = fresh()
    expect(whatProblem(draft)).toBe("Pick something to back up, or add a folder.")
    expect(draftProblem(draft, undefined, true)?.step).toBe("what")
    const picked = withPicks(
      draft,
      toggleResourcePick(draft.picks, "volume:n8n_data", backupInputs(volume.suggest), true),
      resources,
    )
    expect(picked.name).toBe("n8n data")
    expect(draftProblem(picked, undefined, true)).toBeNull()
    expect(draftBody(picked, "0 3 * * *")).toMatchObject({
      name: "n8n data",
      sources: ["/var/lib/docker/volumes/n8n_data/_data"],
      pauseContainers: ["n8n"],
      targetKind: "local",
      target: { path: "/var/backups/just-dashboard" },
      retention: 7,
      encrypt: false,
      recovery: null,
    })
  })

  test("opens on the thing a link named, and never on one no backup here reaches", () => {
    expect(Object.keys(fresh({ resourceKey: "database:4" }).picks.picks)).toEqual(["database:4"])
    expect(pickedInputs(fresh({ resourceKey: "database:4" }).picks).databaseDumps).toEqual(["4"])
    expect(fresh({ resourceKey: "volume:share" }).picks.picks).toEqual({})
    expect(fresh({ source: "/srv/files" }).picks.manual.sources).toEqual(["/srv/files"])
  })

  test("a name somebody typed is kept when the picks change", () => {
    const named = { ...fresh({ resourceKey: "database:4" }), name: "Mine", named: true }
    const more = withPicks(
      named,
      toggleResourcePick(named.picks, "volume:n8n_data", backupInputs(volume.suggest), true),
      resources,
    )
    expect(more.name).toBe("Mine")
  })

  test("a pattern or a SQLite file the server would refuse is said where it is typed", () => {
    const draft = fresh({ source: "/srv/app" })
    const withExcludes = (excludes) => ({
      ...draft,
      picks: { ...draft.picks, manual: { ...draft.picks.manual, excludes } },
    })
    expect(whatProblem(withExcludes(["node_modules", "/srv/app/cache", "*.log"]))).toBeNull()
    expect(whatProblem(withExcludes(["app/cache"]))).toMatch(/app\/cache is neither/)
    const sqlite = {
      ...draft,
      picks: { ...draft.picks, manual: { ...draft.picks.manual, sqlitePaths: ["app.db"] } },
    }
    expect(whatProblem(sqlite)).toMatch(/app\.db is not/)
  })

  test("a folder on this server inside what is backed up is refused, unless something is left out", () => {
    const draft = fresh({ source: "/srv/app" })
    expect(whereProblem({ ...draft, path: "/srv/app/backups" }, undefined)).toMatch(
      /inside \/srv\/app/,
    )
    expect(whereProblem({ ...draft, path: "/srv/application" }, undefined)).toBeNull()
    const leftOut = {
      ...draft,
      path: "/srv/app/backups",
      picks: { ...draft.picks, manual: { ...draft.picks.manual, excludes: ["backups"] } },
    }
    expect(whereProblem(leftOut, undefined)).toBeNull()
  })

  test("a folder is added once and taken back out", () => {
    const once = addFolder(addFolder(fresh().picks, " /srv/app "), "/srv/app")
    expect(once.manual.sources).toEqual(["/srv/app"])
    expect(removeManual(once, "sources", "/srv/app").manual.sources).toEqual([])
  })
})

describe("where the copies go", () => {
  const picked = fresh({ resourceKey: "database:4" })
  test("each kind says the first thing it is missing", () => {
    expect(whereProblem({ ...picked, path: "backups" }, undefined)).toMatch(/starting with \//)
    expect(whereProblem({ ...picked, targetKind: "s3" }, undefined)).toBe("Name the bucket.")
    expect(whereProblem({ ...picked, targetKind: "b2", bucket: "b" }, undefined)).toMatch(
      /endpoint/,
    )
    const b2 = { ...picked, targetKind: "b2", bucket: "b", endpoint: "https://s3.eu.example" }
    expect(whereProblem(b2, undefined)).toBe("Backblaze B2 needs an access key and its secret.")
    expect(whereProblem({ ...b2, accessKey: "AK", secretKey: "S" }, undefined)).toBeNull()
    expect(whereProblem({ ...b2, targetKind: "s3" }, undefined)).toMatch(/storage service needs/)
    expect(whereProblem(b2, saved({ targetKind: "b2", hasCredentials: true }))).toBeNull()
    // Half a key pair is refused; none at all is the server's own credentials.
    expect(whereProblem({ ...picked, targetKind: "s3", bucket: "b" }, undefined)).toBeNull()
    expect(
      whereProblem({ ...picked, targetKind: "s3", bucket: "b", accessKey: "AK" }, undefined),
    ).toMatch(/go together/)
    const sftp = { ...picked, targetKind: "sftp", sftpHost: "h", sftpUser: "u", sftpPath: "p" }
    expect(whereProblem(sftp, undefined)).toBe("Give a password or a private key.")
    expect(whereProblem({ ...sftp, sftpPort: "70000" }, undefined)).toMatch(/1 to 65535/)
    expect(whereProblem({ ...sftp, sftpPassword: "x" }, undefined)).toBeNull()
  })

  test("a saved job keeps its keys only while its kind is the one saved", () => {
    const opened = saved({ targetKind: "sftp", hasCredentials: true })
    const sftp = { ...picked, targetKind: "sftp", sftpHost: "h", sftpUser: "u", sftpPath: "p" }
    expect(whereProblem(sftp, opened)).toBeNull()
    expect(whereProblem({ ...picked, targetKind: "rclone" }, opened)).toMatch(/configuration/)
  })

  test("another job's place needs nothing more, and sends no keys of its own", () => {
    const same = { ...picked, targetKind: "s3", destinationFrom: 2, accessKey: "AK" }
    expect(whereProblem(same, undefined)).toBeNull()
    const body = draftBody(same, "0 3 * * *")
    expect(body.destinationFrom).toBe(2)
    expect(body.secrets).toBeUndefined()
    expect(placeLabel(same, "Databases nightly")).toBe("The same place as Databases nightly")
  })

  test("blank keys are not sent, so a saved job keeps the ones it has", () => {
    const body = draftBody({ ...picked, targetKind: "s3", bucket: "b" }, "0 3 * * *")
    expect(body.secrets).toBeUndefined()
    expect(body.encrypt).toBe(true)
  })

  test("a tested SFTP server's host key is pinned by the save unless it is being forgotten", () => {
    const sftp = {
      ...picked,
      targetKind: "sftp",
      sftpHost: "h",
      sftpUser: "u",
      sftpPath: "p",
      hostKey: "ssh-ed25519 AAAA",
    }
    expect(draftBody(sftp, "").target.hostKey).toBe("ssh-ed25519 AAAA")
    expect(draftBody({ ...sftp, forgetHostKey: true }, "").target.hostKey).toBeUndefined()
  })

  test("a partner's job keeps the pairing's destination and stays encrypted", () => {
    const opened = saved({
      peer: "keeper",
      targetKind: "sftp",
      target: { host: "100.64.0.2", path: "kept" },
      encrypt: true,
    })
    const draft = startDraft({ job: opened, resources, schedule: NIGHTLY })
    expect(whereProblem({ ...draft, sftpHost: "" }, opened)).toBeNull()
    const body = draftBody({ ...draft, sftpHost: "elsewhere", encrypt: false }, "", opened)
    expect(body.target).toEqual(opened.target)
    expect(body.encrypt).toBe(true)
    expect(body.secrets).toBeUndefined()
  })
})

describe("when it runs and what it keeps", () => {
  const picked = fresh({ resourceKey: "database:4" })
  test("an emptied count is a question, not a zero", () => {
    expect(whenProblem(picked, true)).toBeNull()
    expect(whenProblem(picked, false)).toBe("Fix the schedule.")
    expect(whenProblem({ ...picked, retention: "" }, true)).toMatch(/how many backups/)
    expect(whenProblem({ ...picked, retention: "-1" }, true)).toMatch(/how many backups/)
    expect(whenProblem({ ...picked, retentionDays: "1.5" }, true)).toMatch(/how many days/)
    expect(whenProblem({ ...picked, retention: "0" }, true)).toBeNull()
    expect(whenProblem({ ...picked, name: " " }, true)).toBe("Give the backup a name.")
  })

  test("a new recovery check needs the output it expects; a saved one keeps its own", () => {
    const check = {
      ...picked,
      recoveryEnabled: true,
      recoveryImage: "postgres:17",
      recoveryCommand: "psql\n-c\nselect 1",
      recoverySchema: "42",
    }
    expect(whenProblem(check, true)).toMatch(/output it prints/)
    expect(whenProblem({ ...check, expectedOutput: "1" }, true)).toBeNull()
    const opened = saved({
      recovery: {
        image: "postgres:17",
        command: ["psql"],
        schemaVersion: "42",
        expectedOutputDigest: "sha256:abc",
        timeoutSeconds: 90,
        maxBytes: 1024,
        automatic: false,
      },
    })
    expect(whenProblem(check, true, opened)).toBeNull()
    expect(draftBody(check, "", opened).recovery).toMatchObject({
      command: ["psql", "-c", "select 1"],
      expectedOutputDigest: "sha256:abc",
      timeoutSeconds: 90,
      maxBytes: 1024,
    })
    expect(draftBody(check, "", opened).expectedRecoveryOutput).toBeUndefined()
  })
})

test("a name this server's jobs already use is said before the save", () => {
  const jobs = [saved({}), saved({ id: 10, name: "Kept copy", peer: "keeper" })]
  expect(nameTaken(" orders NIGHTLY ", jobs)).toBe("A backup called orders NIGHTLY already exists.")
  // The job being edited keeps its own name, and a partner's copy is not counted.
  expect(nameTaken("Orders nightly", jobs, 9)).toBeNull()
  expect(nameTaken("Kept copy", jobs)).toBeNull()
  expect(nameTaken("", jobs)).toBeNull()
})

describe("a saved job opened to be edited", () => {
  test("its paths and dumps are read back as the things they came from", () => {
    const picks = adoptPicks(
      backupInputs({
        sources: ["/var/lib/docker/volumes/n8n_data/_data", "/srv/app"],
        databaseDumps: [4, 12],
        pauseContainers: ["n8n", "web"],
      }),
      resources,
    )
    expect(Object.keys(picks.picks).sort()).toEqual(["database:4", "volume:n8n_data"])
    // What no thing accounts for stays as typed: a folder, a container, and a
    // dump of a connection that is no longer saved.
    expect(picks.manual.sources).toEqual(["/srv/app"])
    expect(picks.manual.pauseContainers).toEqual(["web"])
    expect(picks.manual.databaseDumps).toEqual(["12"])
    expect(removeManual(picks, "databaseDumps", "12").manual.databaseDumps).toEqual([])
  })

  test("saving it unchanged sends what it was saved with", () => {
    const opened = saved({ databaseDumps: [4], retentionDays: 30, encrypt: false })
    const draft = startDraft({ job: opened, resources, schedule: NIGHTLY })
    expect(draft.named).toBe(true)
    expect(draft.runNow).toBe(false)
    expect(draftBody(draft, opened.schedule, opened)).toMatchObject({
      name: "Orders nightly",
      sources: ["/srv/app"],
      databaseDumps: [4],
      targetKind: "local",
      target: { path: "/var/backups/just-dashboard" },
      retention: 7,
      retentionDays: 30,
      enabled: true,
      encrypt: false,
    })
  })
})
