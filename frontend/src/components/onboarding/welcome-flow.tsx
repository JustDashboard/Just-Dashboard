"use client"

import { useState } from "react"
import { useRouter, useSearchParams } from "next/navigation"
import { ArrowRight, Check, Logout } from "@/components/icons"
import { get } from "@/lib/api"
import { plural } from "@/lib/format"
import { notify } from "@/lib/toast"
import type { DbConnection, DeploymentFleet } from "@/lib/types"
import {
  FEATURES,
  profileHidden,
  workspaceName,
  toggleFeature,
  type FeatureKey,
  type ServerFeatures,
} from "@/lib/features"
import { useIsPhone } from "@/hooks/use-mobile"
import { useAuth } from "@/hooks/use-auth"
import { useHiddenSections } from "@/hooks/use-hidden-sections"
import { usePoll } from "@/hooks/use-poll"
import { useServerDiscovery } from "@/hooks/use-server-discovery"
import { FoundServices } from "@/components/onboarding/found-services"
import { Page } from "@/components/page"
import { Status } from "@/components/status-dot"
import { displayNameOf } from "@/components/user-avatar"
import { hideableSections } from "@/components/shell/nav"
import { ChoiceCard, ChoiceGrid } from "@/components/choice-card"
import { Logo } from "@/components/logo"
import { Button } from "@/components/ui/button"
import { ErrorState } from "@/components/state"
import { Skeleton } from "@/components/ui/skeleton"

// The installer's choice is already a complete answer. A new account can
// accept it in one press. Reopening the question starts from the saved rail.
export function WelcomeFlow() {
  const { status, logout, can } = useAuth()
  const operator = !!status?.user?.needsOnboarding && can("read") && can("service.control")
  const step = useSearchParams().get("step")
  const reviewing = operator && step === "found"
  const defaults = usePoll(
    (signal) => get<ServerFeatures>("/dashboard/features", undefined, signal),
    0,
  )
  const name = status?.user ? displayNameOf(status.user) : ""
  return (
    <Page
      rise
      register="flow"
      fill={reviewing && "xl"}
      className="@container/welcome min-h-full px-4 md:px-8"
    >
      <div className="flex shrink-0 items-center justify-between gap-4 @max-3xs/welcome:compact-toolbar">
        <Logo />
        <Button variant="ghost" size="sm" onClick={() => logout()}>
          <Logout className="size-3.5" />
          Sign out
        </Button>
      </div>
      <div className="mx-auto flex w-full max-w-4xl min-w-0 flex-1 flex-col justify-center gap-6 py-6 wrap-anywhere md:gap-8 xl:min-h-0">
        {!reviewing && (
          <header className="space-y-2 text-center">
            <p className="eyebrow">Welcome{name ? `, ${name}` : ""}</p>
            <h1 className="text-2xl leading-tight font-semibold tracking-tight text-balance">
              What would you like in your dashboard?
            </h1>
          </header>
        )}
        {defaults.data ? (
          <Setup
            key={status?.user?.id}
            profile={defaults.data.profile}
            operator={operator}
            reviewing={reviewing}
          />
        ) : defaults.error ? (
          <ErrorState error={defaults.error} onRetry={defaults.refresh} />
        ) : (
          <Skeleton className="h-64 w-full" />
        )}
      </div>
    </Page>
  )
}

function Setup({
  profile,
  operator,
  reviewing,
}: {
  profile: string
  operator: boolean
  reviewing: boolean
}) {
  const { status, can } = useAuth()
  const { hidden, save } = useHiddenSections()
  const router = useRouter()
  const fresh = status?.user?.needsOnboarding
  const [draft, setDraft] = useState(() => (fresh ? profileHidden(profile) : new Set(hidden)))
  const [more, setMore] = useState(false)
  const [saving, setSaving] = useState(false)
  const discovery = useServerDiscovery(reviewing ? "review" : operator ? "preview" : "status")
  const readings = useReadings(discovery.nginx)
  const offered = hideableSections(can).flatMap((group) => group.sections)
  const choices = FEATURES.filter((feature) => offered.some((item) => item.key === feature.key))
  const limit = useIsPhone() ? 3 : 6
  const hiddenSelections = choices.slice(limit).filter(({ key }) => !draft.has(key)).length
  const selected = choices.filter(({ key }) => !draft.has(key)).length
  const setup = workspaceName(draft)
  const toggle = (key: FeatureKey) => setDraft((current) => toggleFeature(current, key))
  async function commit(href: string) {
    setSaving(true)
    try {
      await save([...draft])
      router.replace(href)
    } catch (err) {
      setSaving(false)
      notify.error("Could not save your workspace", err)
    }
  }

  if (reviewing) {
    return (
      <FoundServices
        discovery={discovery}
        saving={saving}
        commit={commit}
        back={() => {
          if (window.history.state?.fromWorkspace) window.history.back()
          else window.history.replaceState(null, "", "/welcome")
        }}
      />
    )
  }

  const count = discovery.found.containers.length
  const action =
    "h-auto min-h-(--control-h) max-w-full py-1 text-balance wrap-anywhere whitespace-normal"
  return (
    <>
      <div className="space-y-2 text-center">
        <p className="font-semibold">
          {setup === "Custom"
            ? `Custom · ${plural(selected, "optional feature")} selected`
            : setup + " is ready"}
        </p>
        <p className="text-body text-balance text-muted-foreground">
          {fresh
            ? "Server tools are included. Choose any extras you use."
            : "Choose which tools to show in your sidebar."}{" "}
          You can change these later in Settings → Features.
        </p>
      </div>
      <ChoiceGrid role="group" aria-label="Optional features" className="gap-2.5">
        {choices.slice(0, more ? choices.length : limit).map(({ key, title, detail }) => {
          const Icon = offered.find((item) => item.key === key)!.entry.icon
          const on = !draft.has(key)
          const reading = readings[key]
          return (
            <ChoiceCard
              key={key}
              selected={on}
              onClick={() => toggle(key)}
              disabled={saving}
              className="flex-row items-center gap-3 p-3.5 sm:min-h-28 sm:items-start sm:p-4 @max-3xs/welcome:grid @max-3xs/welcome:grid-cols-main-end @max-3xs/welcome:gap-1 @max-3xs/welcome:p-2"
            >
              <Icon className="size-5 shrink-0 text-muted-foreground" />
              <span className="grid min-w-0 flex-1 gap-1 @max-3xs/welcome:col-span-full @max-3xs/welcome:row-start-2">
                <span className="text-body font-semibold">{title}</span>
                {reading ? (
                  <Status tone="running" label={reading} className="text-hint whitespace-normal" />
                ) : (
                  <span className="text-hint text-muted-foreground">{detail}</span>
                )}
              </span>
              <Check
                aria-hidden
                className={on ? "size-4 shrink-0 text-brand" : "invisible size-4 shrink-0"}
              />
            </ChoiceCard>
          )
        })}
      </ChoiceGrid>
      <div className="flex flex-col items-center gap-3">
        <div className="flex flex-wrap justify-center gap-2">
          {choices.length > limit && (
            <Button
              variant="ghost"
              className={action}
              disabled={saving}
              aria-expanded={more}
              onClick={() => setMore(!more)}
            >
              {more ? "Show fewer" : "Show more"}
              {!more &&
                setup === "Custom" &&
                hiddenSelections > 0 &&
                ` · ${hiddenSelections} more selected`}
            </Button>
          )}
          <Button
            variant="ghost"
            className={action}
            disabled={saving}
            onClick={() => setDraft(profileHidden(draft.size === 0 ? "essentials" : "full"))}
          >
            {draft.size === 0 ? "Use Essentials" : "Select all"}
          </Button>
        </div>
        {operator && (
          <Button
            variant="outline"
            className={action}
            disabled={saving}
            onClick={() =>
              window.history.pushState({ fromWorkspace: true }, "", "/welcome?step=found")
            }
          >
            {count > 0
              ? `Found on this server · ${plural(count, "container")}`
              : "Check existing services"}
          </Button>
        )}
        <Button
          size="lg"
          className="min-w-[min(12rem,100%)]"
          pending={saving}
          onClick={() => commit("/")}
        >
          Continue <ArrowRight className="size-4" />
        </Button>
        <p className="text-hint text-muted-foreground">
          Only your workspace changes. No software is installed.
        </p>
      </div>
    </>
  )
}

// A suggestion is evidence of an existing workload, never permission to
// configure one. These reads run only on the one-time question.
function useReadings(nginx: boolean | undefined): Partial<Record<FeatureKey, string>> {
  const { can } = useAuth()
  const enabled = can("read")
  const fleet = usePoll(
    (signal) => get<DeploymentFleet>("/deploy/", { view: "fleet" }, signal),
    0,
    [],
    { enabled },
  )
  const databases = usePoll(
    (signal) => get<DbConnection[]>("/databases/", undefined, signal),
    0,
    [],
    { enabled },
  )
  const projects = fleet.data?.deployments?.length ?? 0
  const connections = databases.data?.length ?? 0
  return {
    ...(projects > 0 && { deploy: `${plural(projects, "project")} here` }),
    ...(connections > 0 && { databases: plural(connections, "saved connection") }),
    ...(nginx && { proxy: "nginx detected" }),
  }
}
