"use client"

import { useEffect, useId, useState } from "react"
import { useRouter } from "next/navigation"
import { Linked, Router } from "@/components/icons"
import { errorMessage, get, post } from "@/lib/api"
import { notify } from "@/lib/toast"
import { forgetMemoryState, useMemoryDraft, useMemoryState } from "@/lib/view-state"
import type { DbConnection, FilePlaces } from "@/lib/types"
import { usePoll } from "@/hooks/use-poll"
import { ChoiceGrid } from "@/components/choice-card"
import { EngineCard } from "@/components/database/engine-card"
import { Segments } from "@/components/segments"
import { FlowActions, FlowPanel, FlowPanelBody, FlowPanelHeader } from "@/components/flow"
import { Field, FormNote, OptionList, OptionRow } from "@/components/form"
import { Panel, PanelBody, PanelHeader } from "@/components/panel"
import { ServerFields } from "@/components/database/connect/server-fields"
import { ConnectionRefusal } from "@/components/database/connect/connection-refusal"
import { LoadingRows } from "@/components/loading"
import { Notice } from "@/components/state"
import { Status } from "@/components/status-dot"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { engineOf, sectionHref } from "@/components/database/engine"
import {
  EMPTY_CONNECT_FIELDS,
  addressOfPasted,
  composeDsn,
  driverOfUrl,
  maskPasted,
  maskedDsn,
  pastedDsn,
  type ConnectFields,
} from "@/components/database/connect/dsn"
import {
  EnvironmentField,
  environmentProblem,
} from "@/components/database/connect/environment-field"
import { reveal } from "@/components/database/connect/reveal"
import {
  CONNECTION_NAME,
  databaseFileExample,
  suggestedName,
} from "@/components/database/connect/rules"
import type { DbCreateRequest, DbTestResponse } from "@/components/database/fleet/types"
import { EngineMark } from "@/components/database/kit"
import { useDatabases } from "@/components/database/shell/databases-context"

const DRAFT = "databases.new.connect"

type Tested = { dsn: string; answer: DbTestResponse }

/**
 * Connect a database the dashboard did not find: a managed server, another
 * machine, a file.
 *
 * The engine first, as the card every engine picker draws. Then the address
 * as the fields an operator knows — host, port, account, database, whether
 * the connection is encrypted — rendered into the engine's own string, or the
 * string pasted whole for an address with an option the fields do not offer.
 * A file-based engine asks for a path and says which directories it may be in.
 *
 * Test dials the string and reports what answered, which is what turns "did I
 * get the host right" from a save-and-pray into an answer. Connect is live
 * once the string on screen has passed, or once the reader says to save it
 * untested (a server that is down today); either way the server is asked to
 * dial before it saves unless told not to, so the engine's refusal is shown
 * here, beside the fields that caused it.
 *
 * What is typed is kept for the tab in memory only — a password is among it —
 * so looking at another way in and coming back does not mean typing it again.
 */
export function ConnectExisting({
  engine: chosen,
  onChoose,
  onStep,
}: {
  /** The driver the address names. */
  engine: string
  onChoose: (engine: string | null) => void
  onStep: (step: number) => void
}) {
  const id = useId()
  const router = useRouter()
  const { drivers, driversSettled, connections, refresh } = useDatabases()
  const info = drivers?.find((one) => one.id === chosen)
  const driver = info?.id
  const engine = driver ? engineOf(driver, drivers) : undefined
  const fileBased = Boolean(engine?.can("fileBased"))

  // A different engine remounts this form with a new id. Reveal the panel
  // that actually mounted, even when the chosen card was far down the list.
  useEffect(() => {
    if (driver) reveal(`${id}-settings`)
  }, [driver, id])

  const [name, setName] = useMemoryDraft(`${DRAFT}.${chosen}.name`, "")
  const [shape, setShape] = useMemoryState<"fields" | "url">(`${DRAFT}.${chosen}.shape`, "fields")
  const [fields, setFields] = useMemoryDraft<ConnectFields>(
    `${DRAFT}.${chosen}.fields`,
    EMPTY_CONNECT_FIELDS,
  )
  const [pasted, setPasted] = useMemoryDraft(`${DRAFT}.${chosen}.url`, "")
  const [environment, setEnvironment] = useMemoryState(`${DRAFT}.${chosen}.environment`, "")
  const [readOnly, setReadOnly] = useMemoryState(`${DRAFT}.${chosen}.readOnly`, false)
  const [untested, setUntested] = useState(false)
  const [tested, setTested] = useState<Tested>()
  const [testing, setTesting] = useState(false)
  const [saving, setSaving] = useState(false)
  const [refusal, setRefusal] = useState<string>()

  // Where a database file may live: the directories the dashboard is allowed
  // to open, read only for an engine that is a file.
  const places = usePoll((signal) => get<FilePlaces>("/files/places", undefined, signal), 0, [], {
    enabled: fileBased,
    key: "/files/places",
  })

  const set = (patch: Partial<ConnectFields>) => {
    setFields((held) => ({ ...held, ...patch }))
    setRefusal(undefined)
  }
  const choose = (next: string) => {
    onChoose(next)
    onStep(1)
    setTested(undefined)
    setRefusal(undefined)
    if (next === chosen) reveal(`${id}-settings`)
  }

  const dsn = !driver
    ? ""
    : fileBased
      ? fields.database.trim()
      : shape === "url"
        ? pastedDsn(driver, pasted)
        : fields.host.trim()
          ? composeDsn(driver, fields)
          : ""
  const otherEngine = driver && shape === "url" ? driverOfUrl(pasted) : undefined
  const mismatch = otherEngine && otherEngine !== driver ? otherEngine : undefined
  // The engine a pasted string really names keeps its own draft, and that is
  // where the string goes when the reader switches to it: without this the
  // other engine opened on its empty fields and the paste was gone.
  const [, setOtherShape] = useMemoryState<"fields" | "url">(
    `${DRAFT}.${mismatch ?? chosen}.shape`,
    "fields",
  )
  const [, setOtherPasted] = useMemoryState(`${DRAFT}.${mismatch ?? chosen}.url`, "")
  const typedName = name.trim()
  const offered = engine
    ? suggestedName(
        // A string pasted whole is not in the fields: it is read for what it
        // points at.
        shape === "url" && !fileBased ? addressOfPasted(dsn) : fields,
        engine.id,
        connections.map((conn) => conn.name),
      )
    : ""
  const finalName = typedName || (dsn ? offered : "")
  const nameProblem =
    typedName && !CONNECTION_NAME.test(typedName)
      ? "Letters, digits, spaces, dots, dashes and underscores, starting with a letter or digit."
      : connections.some((conn) => conn.name.toLowerCase() === typedName.toLowerCase()) && typedName
        ? "Another connection already has this name."
        : undefined
  const passed = tested?.dsn === dsn && tested.answer.ok ? tested.answer : undefined
  const failed = tested?.dsn === dsn && !tested.answer.ok ? tested.answer.error : undefined
  const ready =
    dsn !== "" &&
    finalName !== "" &&
    !nameProblem &&
    !environmentProblem(environment) &&
    (Boolean(passed) || untested)

  const test = async () => {
    if (!driver || !dsn) return
    setTesting(true)
    setTested(undefined)
    setRefusal(undefined)
    try {
      const answer = await post<DbTestResponse>("/databases/test", { driver, dsn })
      setTested({ dsn, answer })
    } catch (err) {
      setTested({ dsn, answer: { ok: false, error: errorMessage(err) } })
    } finally {
      setTesting(false)
    }
  }

  const save = async () => {
    if (!driver || !ready) return
    setSaving(true)
    setRefusal(undefined)
    onStep(2)
    try {
      const connection = await post<DbConnection>("/databases/", {
        name: finalName,
        driver,
        dsn,
        // Asked to dial even after a passing test: the test and the save are
        // two requests, and only the save's own dial is the one that counts.
        probe: !untested,
        environment: environment.trim() || undefined,
        readOnly: readOnly || undefined,
      } satisfies DbCreateRequest)
      forgetMemoryState(DRAFT)
      notify.success(`Connected ${connection.name}`)
      refresh()
      router.push(sectionHref(connection.id))
    } catch (err) {
      setRefusal(errorMessage(err))
      onStep(1)
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="grid min-w-0 items-start gap-x-6 gap-y-6 xl:h-full xl:min-h-0 xl:grid-cols-[minmax(0,1fr)_26rem] xl:grid-rows-fill xl:items-stretch">
      <Panel
        id={`${id}-catalogue`}
        tabIndex={-1}
        className="min-w-0 scroll-mt-4 focus-ring max-xl:[overflow-anchor:none] xl:min-h-0 xl:only:col-span-full"
      >
        <PanelHeader title="Engines" />
        <PanelBody className="flex min-h-0 flex-1 flex-col gap-3">
          {!driversSettled ? (
            <div role="status" aria-label="Loading the engines">
              <LoadingRows rows={4} />
            </div>
          ) : !drivers ? (
            <Notice tone="danger" title="The engines could not be read">
              The list of engines this dashboard opens did not load. Reload the page to ask again.
            </Notice>
          ) : (
            <div className="-mx-3 px-3 pt-1 pb-3 xl:min-h-0 xl:flex-1 xl:overflow-y-auto xl:scroll-fade-foot">
              <ChoiceGrid
                columns="fill"
                className="max-sm:grid-cols-1"
                role="group"
                aria-label="Engines"
              >
                {drivers.map((one) => {
                  const kind = engineOf(one.id, drivers)
                  return (
                    <EngineCard
                      key={one.id}
                      engine={one.id}
                      label={one.label}
                      kind={kind.kind}
                      detail={one.defaultPort ? `port ${one.defaultPort}` : "a file on this server"}
                      selected={chosen === one.id}
                      disabled={saving && chosen !== one.id}
                      onClick={() => choose(one.id)}
                    />
                  )
                })}
              </ChoiceGrid>
            </div>
          )}
        </PanelBody>
      </Panel>

      {driver && engine && info && (
        <FlowPanel
          id={`${id}-settings`}
          aria-label={`${info.label} connection`}
          aria-busy={saving}
          tabIndex={-1}
          // Under a finger it is only read from here: a ring round a form as
          // tall as the screen pointed at nothing.
          className="order-first min-w-0 scroll-mt-4 focus-ring-inset xl:order-last xl:max-h-full xl:min-h-0 xl:self-start pointer-coarse:outline-none"
        >
          <FlowPanelHeader
            title={
              <span className="flex min-w-0 items-center gap-2.5">
                <EngineMark engine={engine} size="sm" />
                <span className="truncate">{info.label}</span>
              </span>
            }
            actions={
              !fileBased && (
                <Segments
                  label="How the address is given"
                  value={shape}
                  onChange={(next) => {
                    setShape(next)
                    setRefusal(undefined)
                  }}
                  options={[
                    { value: "fields", label: "Fields" },
                    { value: "url", label: "URL" },
                  ]}
                />
              )
            }
          />
          <FlowPanelBody className="space-y-4 xl:min-h-0 xl:flex-1 xl:overflow-y-auto">
            {refusal && <ConnectionRefusal title="It was not saved" reason={refusal} />}
            {failed && !refusal && (
              <ConnectionRefusal
                title={fileBased ? "Could not open the file" : "It refused the connection"}
                reason={failed}
              />
            )}

            {fileBased ? (
              <Field
                label={engine.databaseField}
                htmlFor={`${id}-path`}
                hint={
                  places.data?.roots.length
                    ? `A path on this server inside ${places.data.roots.join(" or ")}. It is created if it does not exist.`
                    : "A path on this server inside the dashboard's file roots. It is created if it does not exist."
                }
              >
                <Input
                  id={`${id}-path`}
                  value={fields.database}
                  onChange={(event) => set({ database: event.target.value })}
                  placeholder={databaseFileExample(places.data?.roots)}
                  className="font-id"
                  autoComplete="off"
                  spellCheck={false}
                />
              </Field>
            ) : shape === "url" ? (
              <Field
                label="Connection string"
                htmlFor={`${id}-url`}
                hint="Pasted whole, as the application that uses it would write it."
                error={
                  mismatch ? `That is a ${engineOf(mismatch, drivers).label} address.` : undefined
                }
                trailing={
                  mismatch && (
                    <Button
                      size="xs"
                      variant="ghost"
                      onClick={() => {
                        setOtherPasted(pasted)
                        setOtherShape("url")
                        choose(mismatch)
                      }}
                    >
                      Switch engine
                    </Button>
                  )
                }
              >
                <Input
                  id={`${id}-url`}
                  // Shown masked once typed: a connection string is a
                  // password with an address round it.
                  type="password"
                  value={pasted}
                  onChange={(event) => {
                    setPasted(event.target.value)
                    setRefusal(undefined)
                  }}
                  placeholder={engine.dsnExample}
                  className="font-id"
                  autoComplete="off"
                  spellCheck={false}
                />
              </Field>
            ) : (
              <ServerFields id={id} driver={driver} engine={engine} fields={fields} set={set} />
            )}

            {dsn && !fileBased && (
              <FormNote className="font-id wrap-anywhere" data-slot="connection-preview">
                {shape === "url" ? maskPasted(dsn) : maskedDsn(driver, fields)}
              </FormNote>
            )}

            <Field
              label="Name"
              htmlFor={`${id}-name`}
              hint="How it is listed here."
              error={nameProblem}
            >
              <Input
                id={`${id}-name`}
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder={offered}
                autoComplete="off"
              />
            </Field>
            <EnvironmentField
              id={`${id}-environment`}
              value={environment}
              onChange={setEnvironment}
            />
            <OptionList>
              <OptionRow
                title="Protect it: refuse every change made to its data or schema through this dashboard"
                checked={readOnly}
                onCheckedChange={setReadOnly}
              />
              <OptionRow
                title={
                  fileBased
                    ? "Save the path without opening the file"
                    : "Save it without testing, for a server that is not answering now"
                }
                checked={untested}
                onCheckedChange={setUntested}
              />
            </OptionList>
          </FlowPanelBody>
          <FlowActions
            note={
              passed ? (
                <span className="flex" data-slot="test-result">
                  <Status
                    tone="running"
                    label={
                      fileBased
                        ? ["File opened", passed.version].filter(Boolean).join(" · ")
                        : `Answered: ${passed.version}`
                    }
                  />
                </span>
              ) : fileBased ? (
                "Test opens the file on this server. SQLite can create a missing file."
              ) : (
                "The password is sealed on the server. Only an administrator can request it."
              )
            }
            secondary={
              <>
                <Button
                  variant="ghost"
                  // A phone's row holds the two commands, side by side, and
                  // the way back to the engines stands under them.
                  className="h-11 max-sm:order-last max-sm:w-full xl:hidden"
                  onClick={() => reveal(`${id}-catalogue`)}
                >
                  Another engine
                </Button>
                <Button
                  variant="outline"
                  className="max-sm:flex-1"
                  disabled={!dsn || saving}
                  pending={testing}
                  onClick={() => void test()}
                >
                  <Router />
                  Test
                </Button>
              </>
            }
          >
            <Button
              className="max-sm:flex-1"
              disabled={!ready || testing}
              pending={saving}
              onClick={() => void save()}
            >
              <Linked />
              Connect
            </Button>
          </FlowActions>
        </FlowPanel>
      )}
    </div>
  )
}
