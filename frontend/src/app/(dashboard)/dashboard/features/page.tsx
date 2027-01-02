"use client"

import { useState } from "react"
import Link from "@/components/link"
import { get, put } from "@/lib/api"
import { answers } from "@/lib/answers"
import { reapply } from "@/lib/current-row"
import { writes } from "@/lib/in-turn"
import {
  EXTRA_VIEWS,
  FEATURES,
  profileHidden,
  profileName,
  selectionProfile,
  toggleFeature,
  workspaceName,
  type ServerFeatures,
} from "@/lib/features"
import { notify } from "@/lib/toast"
import { useAuth, useReadSession } from "@/hooks/use-auth"
import { useHiddenSections } from "@/hooks/use-hidden-sections"
import { usePoll } from "@/hooks/use-poll"
import { Layout } from "@/components/icons"
import { INLINE_LINK } from "@/components/inline-link"
import { DashboardMark } from "@/components/logo"
import { Explain } from "@/components/explain"
import { Fact } from "@/components/fact-line"
import { IdentityHeader } from "@/components/identity-header"
import { Page, PageContext } from "@/components/page"
import { ErrorState } from "@/components/state"
import { Segments } from "@/components/segments"
import { SaveBarProvider, useSaveBarEntry } from "@/components/settings/save-bar"
import { SettingSection } from "@/components/settings/setting-card"
import {
  EditedTag,
  SettingsColumn,
  SwitchRow,
  SwitchRows,
} from "@/components/settings/settings-column"
import { hideableSections } from "@/components/shell/nav"
import { Status } from "@/components/status-dot"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { cn } from "@/lib/utils"

export default function FeaturesPage() {
  const defaults = usePoll(
    (signal) => get<ServerFeatures>("/dashboard/features", undefined, signal),
    0,
    [],
    { remember: false },
  )
  return (
    <Page rise>
      <PageContext title="Features" />
      {!defaults.data && (
        <IdentityHeader
          title="Features"
          label="About features"
          logo={<DashboardMark size="md" />}
          loading={!defaults.error}
          state={defaults.error ? <Status tone="warning" label="Unavailable" /> : true}
          facts={defaults.error ? <Fact>Your account</Fact> : undefined}
        />
      )}
      <SaveBarProvider guard="page">
        {defaults.data ? (
          <Editor initial={defaults.data} />
        ) : defaults.error ? (
          <ErrorState error={defaults.error} onRetry={defaults.refresh} />
        ) : (
          <Skeleton className="settings-column h-80" />
        )}
      </SaveBarProvider>
    </Page>
  )
}

function Editor({ initial }: { initial: ServerFeatures }) {
  const { hidden, save } = useHiddenSections()
  const { can } = useAuth()
  const session = useReadSession()
  const [defaults, setDefaults] = useState(initial)
  const [scope, setScope] = useState<"account" | "server">("account")
  const canChooseScope = can("system.admin") && defaults.canManage
  const server = scope === "server" && canChooseScope
  const [draft, setDraft] = useState<Set<string> | null>(null)
  const [index, setIndex] = useState(defaults.index)
  const [saving, setSaving] = useState(false)
  const saved = server ? profileHidden(defaults.profile) : hidden
  const current = draft ?? saved
  const profile = selectionProfile(current)
  const setup = server ? profileName(profile) : workspaceName(current)
  const offered = hideableSections(can).flatMap((group) => group.sections)
  const options = FEATURES.flatMap((feature) => {
    const Icon = offered.find((item) => item.key === feature.key)?.entry.icon
    return Icon ? [{ ...feature, Icon }] : []
  })
  const shown = options.filter(({ key }) => !current.has(key)).length
  const changes =
    [...new Set([...saved, ...current])].filter((key) => saved.has(key) !== current.has(key))
      .length + Number(server && index !== defaults.index)
  const dirty = changes > 0
  function discard() {
    setDraft(null)
    setIndex(defaults.index)
  }
  useSaveBarEntry(
    true,
    {
      name: server ? "Server defaults" : "My workspace",
      dirty,
      changes,
      saving,
      invalid: false,
      applies: "immediately",
    },
    {
      save: async () => {
        setSaving(true)
        try {
          if (server) {
            const path = "/dashboard/features"
            const latest = await writes.inTurn(
              [path],
              (signal) => get<ServerFeatures>(path, undefined, signal),
              { session, mark: answers.mark },
            )
            if (
              !latest?.canManage ||
              typeof latest.profile !== "string" ||
              typeof latest.index !== "boolean" ||
              latest.indexAvailable !== defaults.indexAvailable
            )
              throw new Error("The available settings changed. Open Features again.")
            if (latest.profile !== defaults.profile || latest.index !== defaults.index) {
              // The route replaces both fields. Keep only the switches that
              // were edited here and let the operator check the new result.
              const next = reapply([...saved], [...current], [...profileHidden(latest.profile)])
              setDefaults(latest)
              setDraft(new Set(next))
              if (index === defaults.index) setIndex(latest.index)
              notify.warning("Server defaults changed", {
                description: "Check your choices against the new defaults before saving.",
              })
              return false
            }
            await put(path, { profile, index }, { signal: session })
            setDefaults({ ...defaults, profile, index })
          } else {
            await save([...current])
          }
          setDraft((now) => (now === draft ? null : now))
          return true
        } catch (err) {
          notify.error("Could not save features", err)
          return false
        } finally {
          setSaving(false)
        }
      },
      discard,
    },
  )
  function choose(preset: "essentials" | "full") {
    setDraft(profileHidden(preset))
    if (server) setIndex(preset === "full" && defaults.indexAvailable)
  }

  const tools = [
    ...new Set(
      FEATURES.filter((feature) => !current.has(feature.key)).flatMap(
        (feature) => feature.tools ?? [],
      ),
    ),
  ]
  return (
    <>
      <IdentityHeader
        title="Features"
        label="About features"
        logo={<DashboardMark size="md" />}
        state={dirty && <EditedTag />}
        facts={
          <>
            <Fact>{server ? "New accounts" : "Your account"}</Fact>
            <Fact>{setup === "Custom" ? "Custom selection" : setup}</Fact>
            {options.length > 0 && (
              <Fact>
                {shown} of {options.length} optional pages shown
              </Fact>
            )}
          </>
        }
      />
      <SettingsColumn>
        <SettingSection
          title={canChooseScope ? (server ? "Pages" : "Pages and tabs") : "My workspace"}
          state={server && "Existing workspaces and running services stay as they are."}
        >
          <div className="flex min-w-0 flex-wrap items-center justify-between gap-3">
            {canChooseScope && (
              <Segments
                label="Edit features for"
                fill="auto"
                className="sm:w-72"
                value={scope}
                options={[
                  { value: "account", label: "My workspace" },
                  { value: "server", label: "Server defaults" },
                ]}
                disabled={dirty || saving}
                onChange={(next) => {
                  discard()
                  setScope(next)
                }}
              />
            )}
            <div className="flex min-w-0 items-center gap-2 max-sm:w-full">
              <Segments
                activation="manual"
                label="Starting point"
                fill="auto"
                className="sm:w-48"
                value={setup === "Full" ? "full" : setup === "Essentials" ? "essentials" : ""}
                options={[
                  { value: "essentials", label: "Essentials" },
                  { value: "full", label: "Full" },
                ]}
                disabled={saving}
                onChange={choose}
                onReselect={choose}
              />
              <Explain label="Compare starting points" layout="control">
                Essentials shows monitoring, Docker, files, terminal, security and administration
                where your role allows. Full adds every optional page and tab.
                {server && " Essentials and Custom start with shorter tab lists."}
              </Explain>
            </div>
          </div>
          <SwitchRows>
            {!server && (
              <SwitchRow
                title="Show all tabs"
                leading={<Layout className="size-4" />}
                info="Turn this off to start with the most common views on busy pages."
                checked={!current.has(EXTRA_VIEWS)}
                disabled={saving}
                onCheckedChange={() => setDraft(toggleFeature(current, EXTRA_VIEWS))}
              />
            )}
            {options.map(({ key, title, detail, Icon }) => (
              <SwitchRow
                key={key}
                title={title}
                leading={<Icon className="size-4" />}
                info={detail}
                disabled={saving}
                checked={!current.has(key)}
                onCheckedChange={() => setDraft(toggleFeature(current, key))}
              />
            ))}
          </SwitchRows>
          <p className="text-hint text-pretty text-muted-foreground">
            Hiding a feature keeps its data and scheduled work, and search and direct links still
            open it. Showing one installs no software.
          </p>
          {!server && (
            <Link className={cn("self-start text-body", INLINE_LINK)} href="/account/workspace">
              Customize the entire sidebar
            </Link>
          )}
        </SettingSection>
        {server && (
          <SettingSection title="Background work" state="This setting applies to the whole server.">
            <SwitchRow
              title="Index file names"
              checked={index}
              disabled={!defaults.indexAvailable || saving}
              onCheckedChange={setIndex}
              info="Build a search index in the background. When off, Find scans the disk for each search. A build in progress can finish."
            />
            {!defaults.indexAvailable && (
              <p className="text-hint text-muted-foreground">
                Disabled by JD_FILES_INDEX on this server.
              </p>
            )}
          </SettingSection>
        )}
        {can("system.admin") && (
          <SettingSection
            title="Host tools"
            state={`Installed with ${profileName(defaults.installProfile)}`}
          >
            <div className="flex flex-wrap gap-2">
              {[...tools, "zsh"].map((tool) => (
                <Button key={tool} size="sm" variant="outline" asChild>
                  <Link href={`/packages?q=${tool}`}>{tool}</Link>
                </Button>
              ))}
            </div>
          </SettingSection>
        )}
      </SettingsColumn>
    </>
  )
}
