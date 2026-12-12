import { describe, expect, test } from "bun:test"
import {
  addFolder,
  adoptPicks,
  draftBody,
  draftProblem,
  dumpLeftLabel,
  editDraftKey,
  joinDraft,
  lostKeys,
  nameTaken,
  NO_SECRETS,
  placeLabel,
  readHeldDraft,
  removeManual,
  resourceForFolder,
  SECRET_FIELDS,
  splitDraft,
  startDraft,
  typedAfter,
  whatProblem,
  whenProblem,
  whereProblem,
  withPicks,
} from "./job-draft"
import { backupInputs, pickedInputs, toggleResourcePick } from "./resource-picks"
import { scheduleFields } from "@/components/schedule-builder"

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
    // Judged as the run judges it: a pattern that does not reach the folder
    // leaves it inside, and a bare name of a folder on its way does reach it.
    const unrelated = {
      ...leftOut,
      picks: { ...draft.picks, manual: { ...draft.picks.manual, excludes: ["*.log"] } },
    }
    expect(whereProblem(unrelated, undefined)).toMatch(/inside \/srv\/app/)
    const deeper = {
      ...leftOut,
      path: "/srv/app/data/backups/",
      picks: { ...draft.picks, manual: { ...draft.picks.manual, excludes: ["data"] } },
    }
    expect(whereProblem(deeper, undefined)).toBeNull()
    expect(whereProblem({ ...draft, path: "/srv/app/x/../backups" }, undefined)).toMatch(
      /inside \/srv\/app/,
    )
  })

  test("a pattern that leaves out a whole source, or is malformed, is said where it is typed", () => {
    const draft = fresh({ source: "/srv/app" })
    const withExcludes = (excludes) => ({
      ...draft,
      picks: { ...draft.picks, manual: { ...draft.picks.manual, excludes } },
    })
    expect(whatProblem(withExcludes(["*"]))).toBe(
      "* leaves out the whole of /srv/app, so the backup would take nothing from it.",
    )
    expect(whatProblem(withExcludes(["app"]))).toMatch(/leaves out the whole of \/srv\/app/)
    expect(whatProblem(withExcludes(["[abc"]))).toBe("[abc is not a pattern that can be matched.")
  })

  test("a folder that is exactly one thing's arrives as that thing picked", () => {
    expect(resourceForFolder(resources, "/var/lib/docker/volumes/n8n_data/_data/")?.id).toBe(
      "n8n_data",
    )
    expect(resourceForFolder(resources, "/var/lib/docker/volumes")).toBeUndefined()
    expect(resourceForFolder(resources, "relative")).toBeUndefined()
    // A folder two things share is the folder, not one of them.
    const twin = { ...volume, id: "twin", name: "twin" }
    expect(resourceForFolder([volume, twin], volume.suggest.sources[0])).toBeUndefined()
    // A volume kept elsewhere is not a pick, whatever its folder.
    expect(
      resourceForFolder([{ ...elsewhere, suggest: volume.suggest }], volume.suggest.sources[0]),
    ).toBeUndefined()
  })

  test("the keys are held apart from what the tab writes down", () => {
    const typed = {
      ...fresh({ resourceKey: "database:4" }),
      targetKind: "sftp",
      sftpHost: "h",
      sftpPassword: "pw-1",
      sftpKey: "-----BEGIN KEY-----",
      sftpPassphrase: "pp-1",
      accessKey: "AK-1",
      secretKey: "SK-1",
      rcloneConfig: "[r]\ntoken = t-1",
      expectedOutput: "canary-1",
    }
    const { kept, secrets } = splitDraft(typed)
    const written = JSON.stringify(kept)
    for (const value of ["pw-1", "BEGIN KEY", "pp-1", "AK-1", "SK-1", "t-1", "canary-1"])
      expect(written).not.toContain(value)
    expect(Object.keys(secrets).sort()).toEqual([...SECRET_FIELDS].sort())
    expect(kept.sftpHost).toBe("h")
    expect(joinDraft(kept, { ...NO_SECRETS, ...secrets })).toEqual(typed)
    // A reload has the draft and not its keys.
    expect(joinDraft(kept, NO_SECRETS).sftpPassword).toBe("")
    // A change splits the same way.
    expect(splitDraft({ sftpPassword: "x", sftpHost: "y" })).toEqual({
      kept: { sftpHost: "y" },
      secrets: { sftpPassword: "x" },
    })
  })

  test("a reload that lost typed keys asks for them again rather than save without them", () => {
    const base = startDraft({ resources: [], schedule: NIGHTLY })
    const typed = typedAfter([], { accessKey: "AK-1", secretKey: "SK-1" })
    expect(typed).toEqual(["accessKey", "secretKey"])
    // Amazon's S3 may sign in as the server's role, so a blank pair alone is
    // an answer: only the names kept for the tab tell a reload from a choice.
    const reloaded = { ...base, targetKind: "s3", bucket: "b" }
    expect(whereProblem(reloaded, undefined)).toBe(null)
    expect(lostKeys(reloaded, typed).where).toMatch(/^Keys are not kept through a reload/)
    expect(lostKeys({ ...reloaded, accessKey: "AK-1", secretKey: "SK-1" }, typed).where).toBe(null)
    // Clearing a key by hand is a choice, and takes its name off.
    expect(typedAfter(typed, { accessKey: "", secretKey: "" })).toEqual([])
    // Keys of another kind, or a destination copied from another job, are not asked for.
    expect(lostKeys({ ...reloaded, targetKind: "local" }, typed).where).toBe(null)
    expect(lostKeys({ ...reloaded, destinationFrom: 3 }, typed).where).toBe(null)
    // The ask names exactly the keys typed and still empty, by their labels:
    // one typed again is not asked for again, and nothing offers an "or" the
    // step does not take.
    const ask = (draft, keys) =>
      lostKeys({ ...reloaded, ...draft }, keys).where?.replace(
        "Keys are not kept through a reload. ",
        "",
      )
    expect(ask({}, typed)).toBe("Type the access key ID and the secret access key again.")
    expect(ask({ accessKey: "AK-1" }, typed)).toBe("Type the secret access key again.")
    expect(ask({ secretKey: "SK-1" }, typed)).toBe("Type the access key ID again.")
    expect(ask({ targetKind: "b2", accessKey: "AK-1" }, typed)).toBe(
      "Type the secret access key again.",
    )
    const sftp = { targetKind: "sftp" }
    const all = ["sftpPassword", "sftpKey", "sftpPassphrase"]
    expect(ask(sftp, ["sftpPassword"])).toBe("Type the password again.")
    expect(ask(sftp, ["sftpKey"])).toBe("Type the private key again.")
    expect(ask(sftp, ["sftpKey", "sftpPassphrase"])).toBe(
      "Type the private key and the key passphrase again.",
    )
    expect(ask({ ...sftp, sftpKey: "KEY" }, ["sftpKey", "sftpPassphrase"])).toBe(
      "Type the key passphrase again.",
    )
    expect(ask({ ...sftp, sftpPassphrase: "P" }, ["sftpKey", "sftpPassphrase"])).toBe(
      "Type the private key again.",
    )
    expect(ask(sftp, all)).toBe("Type the password, the private key and the key passphrase again.")
    expect(ask({ ...sftp, sftpPassword: "PW" }, all)).toBe(
      "Type the private key and the key passphrase again.",
    )
    expect(ask({ ...sftp, sftpKey: "KEY", sftpPassphrase: "P" }, all)).toBe(
      "Type the password again.",
    )
    expect(ask({ ...sftp, sftpPassword: "PW", sftpKey: "K", sftpPassphrase: "P" }, all)).toBe(
      undefined,
    )
    expect(ask({ targetKind: "rclone" }, ["rcloneConfig"])).toBe(
      "Paste the remote's configuration again.",
    )
    expect(lostKeys({ ...base, recoveryEnabled: true }, ["expectedOutput"]).when).toMatch(
      /^The expected output is not kept/,
    )
    expect(lostKeys({ ...base, recoveryEnabled: false }, ["expectedOutput"]).when).toBe(null)
  })

  test("every draft this page writes, on any step, kind or schedule, reads back as written", () => {
    // As the page makes it: the builder's own fields, and a pick from the report.
    const resources = [
      {
        kind: "volume",
        id: "data",
        name: "data",
        suggest: { sources: ["/srv/data"], sqlitePaths: ["/srv/data/app.db"] },
      },
    ]
    const blank = splitDraft(
      startDraft({ resources: [], schedule: scheduleFields("0 3 * * *") }),
    ).kept
    const start = startDraft({
      prefill: { resourceKey: "volume:data" },
      resources,
      schedule: scheduleFields("0 3 * * *"),
    })
    const kinds = ["local", "s3", "b2", "sftp", "rclone"]
    const schedules = ["", "15 * * * *", "0 3 * * *", "0 3 * * 1", "0 3 1 * *", "*/5 1 * * *"]
    for (const targetKind of kinds)
      for (const expression of schedules)
        for (const copied of [{}, { destinationFrom: 7 }])
          for (const encrypt of [null, true, false]) {
            const draft = {
              ...start,
              ...copied,
              targetKind,
              encrypt,
              schedule: scheduleFields(expression),
              sftpPort: "2222",
              accessKey: "AK",
              sftpKey: "KEY",
            }
            const { kept, secrets } = splitDraft(draft)
            // What the tab holds is what JSON gives back.
            const stored = JSON.parse(
              JSON.stringify({ from: "", draft: kept, typed: typedAfter([], secrets) }),
            )
            const held = readHeldDraft(stored, blank)
            expect(held?.draft).toEqual(kept)
            expect(lostKeys(joinDraft(held.draft, NO_SECRETS), held.typed).where).toEqual(
              copied.destinationFrom || targetKind === "local" || targetKind === "rclone"
                ? null
                : expect.stringMatching(/^Keys are not kept through a reload/),
            )
          }
  })

  test("a held draft of another shape starts again rather than reach the page", () => {
    const blank = splitDraft(startDraft({ resources: [], schedule: NIGHTLY })).kept
    const good = { from: "", draft: { ...blank, bucket: "b" }, typed: ["accessKey", "nonsense"] }
    expect(readHeldDraft(good, blank)).toEqual({ ...good, typed: ["accessKey"] })
    // A field added since the draft was written takes its default.
    const older = { ...blank }
    delete older.retentionDays
    expect(readHeldDraft({ from: "", draft: older }, blank)?.draft.retentionDays).toBe(
      blank.retentionDays,
    )
    for (const broken of [
      "a draft",
      { from: 1, draft: blank },
      { from: "", draft: null },
      { from: "", draft: { ...blank, picks: { manual: {}, picks: {} } } },
      { from: "", draft: { ...blank, picks: { manual: blank.picks.manual, picks: { x: 1 } } } },
      { from: "", draft: { ...blank, bucket: 7 } },
      { from: "", draft: { ...blank, schedule: { ...blank.schedule, preset: 2 } } },
      // Null only where a field may be null, and a kind or preset this page offers.
      { from: "", draft: { ...blank, name: null } },
      { from: "", draft: { ...blank, picks: null } },
      { from: "", draft: { ...blank, destinationFrom: "3" } },
      { from: "", draft: { ...blank, encrypt: "yes" } },
      { from: "", draft: { ...blank, targetKind: "smb" } },
      { from: "", draft: { ...blank, targetKind: "toString" } },
      { from: "", draft: { ...blank, schedule: { ...blank.schedule, preset: "yearly" } } },
      { from: "", draft: { ...blank, schedule: { ...blank.schedule, custom: null } } },
    ])
      expect(readHeldDraft(broken, blank)).toBe(null)
    // The fields that may be null keep their null, or their value.
    for (const kept of [
      { destinationFrom: null, encrypt: null },
      { destinationFrom: 3, encrypt: false },
    ])
      expect(readHeldDraft({ from: "", draft: { ...blank, ...kept } }, blank)?.draft).toEqual({
        ...blank,
        ...kept,
      })
    // A key written down by an older page is dropped, not handed on.
    expect(readHeldDraft({ from: "", draft: { ...blank, secretKey: "SK" } }, blank)?.draft).toEqual(
      blank,
    )
  })

  test("an edit's draft key is not the start of another job's", () => {
    expect(editDraftKey(12).startsWith(editDraftKey(1))).toBe(false)
    expect(editDraftKey("1")).toBe(editDraftKey(1))
  })

  test("a dump the report does not offer says why", () => {
    const connections = [{ id: 7, name: "pg-server" }]
    expect(dumpLeftLabel("7", connections)).toBe(
      "A dump of pg-server, which names no database to dump",
    )
    expect(dumpLeftLabel("9", connections)).toBe("A dump of connection 9, which is no longer saved")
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
