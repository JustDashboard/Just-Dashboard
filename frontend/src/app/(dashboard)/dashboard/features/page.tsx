"use client"

import { useState } from "react"
import Link from "next/link"
import { get, put } from "@/lib/api"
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
import { useAuth } from "@/hooks/use-auth"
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
import { Skeleton } from "@/components/ui/skeleton"
import { cn } from "@/lib/utils"

export default function FeaturesPage() {
  const defaults = usePoll(
    (signal) => get<ServerFeatures>("/dashboard/features", undefined, signal),
    0,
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
            await put("/dashboard/features", { profile, index })
            setDefaults({ ...defaults, profile, index })
          } else {
            await save([...current])
          }
          setDraft(null)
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
          actions={
            <Explain label="What changes when I hide a feature?" layout="control">
              Hiding a feature keeps its data and scheduled work. Search and direct links still
              work. Showing a feature installs no software.
            </Explain>
          }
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
            <div className="flex min-w-0 items-center gap-2">
              <Segments
                activation="manual"
                label="Starting point"
                fill="auto"
                className="sm:w-fit"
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
            <div className="flex flex-wrap gap-3">
              {[...tools, "zsh"].map((tool) => (
                <Link
                  key={tool}
                  className={cn(
                    "inline-flex min-h-6 min-w-6 items-center justify-center text-body pointer-coarse:min-h-[44px] pointer-coarse:min-w-[44px]",
                    INLINE_LINK,
                  )}
                  href={`/packages?q=${tool}`}
                >
                  {tool}
                </Link>
              ))}
            </div>
          </SettingSection>
        )}
      </SettingsColumn>
    </>
  )
}
