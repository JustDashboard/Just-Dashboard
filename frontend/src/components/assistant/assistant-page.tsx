"use client"

import { Explain } from "@/components/explain"
import { useEffect, useRef, useState } from "react"
import { useRouter, useSearchParams } from "next/navigation"
import { Fact, FactLine } from "@/components/fact-line"
import {
  Archive,
  Bell,
  CodeBracket,
  Database,
  FirewallCheck,
  Gauge,
  Information,
  Layers,
  LockClosed,
  LockOpen,
  Question,
  Rocket,
  Servers,
  ShieldCheck,
  Sparkles,
  Terminal,
  Warning,
  type Icon,
} from "@/components/icons"
import { get, put } from "@/lib/api"
import { useBelow } from "@/lib/breakpoints"
import { usePhoneScreen } from "@/hooks/use-mobile"
import { calendarDate, plural } from "@/lib/format"
import { notify } from "@/lib/toast"
import { cn } from "@/lib/utils"
import { useAuth } from "@/hooks/use-auth"
import { usePoll } from "@/hooks/use-poll"
import type { DeploymentSummary } from "@/lib/types"
import { useConfirm } from "@/components/confirm-dialog"
import { ExcalidrawGlyph } from "@/components/boards/glyphs"
import { ProjectMark } from "@/components/project-mark"
import { Page, PageContext } from "@/components/page"
import { PageViewLinks } from "@/components/tabs"
import { ProductLogo } from "@/components/product-logo"
import { IdentityHeader } from "@/components/identity-header"
import { ErrorState } from "@/components/state"
import { LoadingPanel } from "@/components/loading"
import { Status } from "@/components/status-dot"
import { ChoiceCard, ChoiceGrid } from "@/components/choice-card"
import { ChoiceList, ChoiceRow } from "@/components/choice-row"
import { FormSections } from "@/components/form"
import { SettingSection } from "@/components/settings/setting-card"
import { Button } from "@/components/ui/button"
import { PickSurface } from "@/components/pick-surface"
import { ModelPicker } from "@/components/assistant/model-picker"
import { AssistantSettingsSheet } from "@/components/assistant/settings-sheet"
import {
  MODE_DETAIL,
  MODE_LABEL,
  announceAssistantChange,
  assistantProduct,
  useAssistantSettings,
  type AssistantMode,
  type AssistantPreset,
  type AssistantProfile,
} from "@/components/assistant/settings"
import { AssistantOff } from "@/components/assistant/off"
import { AgentChat, type AgentSuggestion } from "@/components/assistant/agent/chat"
import { useAgentChats } from "@/components/assistant/agent/chats"
import { AgentWorkspace } from "@/components/assistant/agent/workspace"
import { readAbout } from "@/components/assistant/agent/about"
import {
  agentChatHref,
  agentChatId,
  agentModelChanged,
  newAgentChat,
  openAgentChat,
  useAgentSession,
  type AgentScope,
} from "@/components/assistant/agent/sessions"

const MODES: { mode: AssistantMode; icon: Icon }[] = [
  { mode: "ask", icon: LockClosed },
  { mode: "changes", icon: ShieldCheck },
  { mode: "full", icon: LockOpen },
]

const PLACES: { title: string; detail: string; href: string; icon: Icon }[] = [
  {
    title: "The whole server",
    detail: "Check server health and settings",
    href: "/assistant",
    icon: Servers,
  },
  {
    title: "Ask from any page",
    detail: "In Search, Ask the assistant about this page",
    href: "/assistant",
    icon: Question,
  },
  {
    title: "Deployments",
    detail: "Read logs, change settings or back up",
    href: "/deploy",
    icon: Rocket,
  },
  {
    title: "New deployments",
    detail: "Import a repository and choose settings",
    href: "/deploy/new",
    icon: Layers,
  },
  {
    title: "Databases",
    detail: "Check slow queries, access and backups",
    href: "/databases",
    icon: Database,
  },
  {
    title: "SQL editor",
    detail: "Attach a statement or its result",
    href: "/databases",
    icon: CodeBracket,
  },
  {
    title: "Commands on the host",
    detail: "Uses your mode and the terminal account",
    href: "/terminal",
    icon: Terminal,
  },
  {
    title: "Excalidraw",
    detail: "Draw a diagram from a description",
    href: "/excalidraw",
    icon: ExcalidrawGlyph,
  },
]

const SERVER: AgentScope = { kind: "server", name: "This server" }

/** What a chat begun from a page by Ask offers first: the page, not the server. */
const ABOUT_SUGGESTIONS: AgentSuggestion[] = [
  {
    label: "What am I looking at?",
    question: "What am I looking at on this page, and what does it tell me?",
    icon: Information,
  },
  {
    label: "Is anything wrong here?",
    question: "Is anything wrong with what this page shows, and what should I do about it?",
    icon: Warning,
  },
  {
    label: "What can I do from here?",
    question: "What can I do from this page, and what would you do next?",
    icon: Sparkles,
  },
]

const SERVER_SUGGESTIONS: AgentSuggestion[] = [
  {
    label: "How is the server doing?",
    question:
      "How is this server doing right now: CPU, memory, disk and load, and is anything unhealthy?",
    icon: Gauge,
  },
  {
    label: "Which containers are unhealthy?",
    question: "Which containers are stopped, restarting or unhealthy, and why?",
    product: "docker",
  },
  {
    label: "Anything wrong with the deployments?",
    question: "Is anything wrong with any deployment: failed runs, failing checks, errors?",
    icon: Rocket,
  },
  {
    label: "What failed lately?",
    question: "What failed on this server in the last day: runs, backups, services and alerts?",
    icon: Bell,
  },
  {
    label: "Certificates expiring?",
    question: "Which certificates expire in the next month, and will they renew on their own?",
    product: "caddy",
  },
  {
    label: "Check the firewall",
    question: "Read the firewall rules and tell me what is open to the internet and why.",
    icon: FirewallCheck,
  },
  {
    label: "Security updates",
    question: "Which security updates are waiting, and which of them need a restart?",
    icon: ShieldCheck,
  },
  {
    label: "What is using the disk?",
    question: "What is using the most disk space, and what can be cleaned up safely?",
    icon: Archive,
  },
]

/**
 * The assistant's own page. In front, a chat about the whole server, with every
 * chat the person has had in its history under what each was about: a deployment's
 * opens on that deployment's page, ready to carry on. In Settings, who
 * answers — for the whole install, set up once here — how much it may do, and where
 * it works. Every place that uses it reads what is set there, and a place added
 * later does too.
 */
export function AssistantPage() {
  const { can } = useAuth()
  const phone = useBelow("lg")
  const settings = useAssistantSettings(true)
  const searchParams = useSearchParams()
  const view = settings.data
  if (!view) {
    return (
      <Page>
        <PageContext title="Assistant" />
        {settings.error ? (
          <ErrorState error={settings.error} onRetry={settings.refresh} />
        ) : (
          <LoadingPanel />
        )}
      </Page>
    )
  }
  // Only the mounted chat owns the viewport. Setup and settings scroll with the page.
  const canChat = can("service.control") && view.configured
  const chatting = canChat && searchParams.get("view") !== "settings"
  return (
    <Page fill={chatting} className={chatting ? "pb-0 max-lg:pt-0 md:pb-0" : undefined}>
      <PageContext title="Assistant" />
      {canChat ? (
        <PageViewLinks
          label="The assistant's views"
          links={[
            { key: "chat", label: "Chat", href: "/assistant" },
            { key: "settings", label: "Settings", href: "/assistant?view=settings" },
          ]}
          value={chatting ? "chat" : "settings"}
          replace
          className={chatting ? "min-h-0 flex-1" : undefined}
          panelClassName="flex flex-col"
          // The pane switcher takes over. Hiding the trigger with CSS leaves its portal open.
          hideControls={chatting && phone}
        >
          {chatting ? (
            <ServerChat settings={settings} />
          ) : (
            <AssistantSettingsView settings={settings} />
          )}
        </PageViewLinks>
      ) : (
        <AssistantSettingsView settings={settings} named />
      )}
    </Page>
  )
}

/** A chat about the whole server, and beside it every chat the person has had. */
function ServerChat({ settings }: { settings: ReturnType<typeof useAssistantSettings> }) {
  const router = useRouter()
  const searchParams = useSearchParams()
  const { confirm, dialog } = useConfirm()
  const [settingUp, setSettingUp] = useState(false)
  const { can } = useAuth()
  const view = settings.data!
  const session = useAgentSession(SERVER)
  const chats = useAgentChats({}, view.configured)

  const wanted = searchParams.get("chat")
  const opening = useRef("")
  useEffect(() => {
    if (!wanted) opening.current = ""
    if (!wanted || !view.configured || opening.current === wanted) return
    opening.current = wanted
    void openAgentChat(SERVER, wanted)
  }, [wanted, view.configured])

  // Ask from another page arrives naming it: a new chat about that page, begun
  // once, and the address let go of so a reload does not begin another.
  const aboutPath = searchParams.get("about")
  const aboutTitle = searchParams.get("title")
  const begun = useRef("")
  useEffect(() => {
    if (!aboutPath) {
      begun.current = ""
      return
    }
    if (!view.configured || begun.current === aboutPath) return
    begun.current = aboutPath
    const about = readAbout({
      get: (name) => (name === "about" ? aboutPath : name === "title" ? aboutTitle : null),
    })
    if (about) newAgentChat(SERVER, about)
    router.replace("/assistant", { scroll: false })
  }, [aboutPath, aboutTitle, view.configured, router])

  const startNew = () => {
    newAgentChat(SERVER)
    if (wanted) router.replace("/assistant", { scroll: false })
  }
  const product = assistantProduct(view)
  if (!view.configured) {
    return (
      <>
        <AssistantOff
          className="m-auto"
          settings={view}
          onSetUp={() => setSettingUp(true)}
          what="it can read the whole server, answer anything about it, and change it for you."
        />
        {can("system.admin") && (
          <AssistantSettingsSheet
            open={settingUp}
            settings={view}
            onClose={() => setSettingUp(false)}
            onSaved={settings.refresh}
            confirm={confirm}
          />
        )}
        {dialog}
      </>
    )
  }
  return (
    <AgentWorkspace
      session={session}
      product={product}
      onSettings={() => router.replace("/assistant?view=settings")}
      chat={
        <AgentChat
          key={session.key}
          session={session}
          settings={view}
          title={
            session.transcript.about
              ? `Ask about ${session.transcript.about.title}`
              : "Ask anything about this server"
          }
          placeholder={
            session.transcript.about
              ? `Ask about ${session.transcript.about.title}…`
              : "Ask anything about this server…"
          }
          suggestions={session.transcript.about ? ABOUT_SUGGESTIONS : SERVER_SUGGESTIONS}
          sends="what it reads of the server to answer"
          onNew={startNew}
        />
      }
      chats={{
        grouped: true,
        chats: chats.data,
        error: chats.error,
        activeId: agentChatId(session),
        onNew: startNew,
        onDeleted: (chat) => {
          if (chat.id === wanted) router.replace("/assistant", { scroll: false })
        },
        onOpen: (chat) => {
          if (chat.id === agentChatId(session)) return
          const href = agentChatHref(chat)
          if (chat.scope.kind === "server") router.replace(href, { scroll: false })
          else router.push(href)
        },
      }}
    />
  )
}

/**
 * Who answers, how much it may do, and where it works: the install's settings,
 * as one column of sections on hairlines, the shape a project's settings have.
 *
 * Where they are the whole page, with no chat beside them, they open on the
 * assistant's own line, which says who answers and turns it on. A phone's head
 * already has the name, so there the first section says the rest.
 *
 * Nothing here waits for a save bar: a provider is saved in its sheet and a
 * mode is the install's the moment it is pressed, so each control says its
 * own outcome.
 */
function AssistantSettingsView({
  settings,
  named,
}: {
  settings: ReturnType<typeof useAssistantSettings>
  /** The page is these settings alone, so they say what it is. */
  named?: boolean
}) {
  const { can } = useAuth()
  const admin = can("system.admin")
  const line = !usePhoneScreen() && named
  const { confirm, dialog } = useConfirm()
  const [editing, setEditing] = useState<{ preset?: string } | null>(null)
  // The mode being written: a second press waits for the first.
  const [choosing, setChoosing] = useState<AssistantMode>()
  const view = settings.data!
  const deployments = usePoll<DeploymentSummary[]>(
    (signal) => get<DeploymentSummary[]>("/deploy/", undefined, signal),
    0,
    [],
    { enabled: can("service.control") },
  )

  const mode = view.defaultMode ?? "changes"
  const setMode = async (defaultMode: AssistantMode) => {
    if (choosing || defaultMode === mode) return
    setChoosing(defaultMode)
    try {
      await put("/assistant/preferences", { defaultMode })
      announceAssistantChange()
      notify.success(`Conversations now start on ${MODE_LABEL[defaultMode]}`)
    } catch (err) {
      notify.error("The default could not be changed", err instanceof Error ? err : undefined)
    } finally {
      setChoosing(undefined)
    }
  }
  const profiles = view.profiles ?? []
  const presets = view.presets ?? []
  const profileOf = (preset: AssistantPreset) =>
    profiles.find((entry) => entry.preset === preset.id)
  const saved = presets.filter(profileOf)
  const unsaved = presets.filter((preset) => !profileOf(preset))
  const provider = presets.find((preset) => preset.id === view.preset)
  const projects = deployments.data ?? []
  const answers = view.configured && (
    <>
      <Fact product={line ? undefined : assistantProduct(view)}>
        {provider?.label ?? view.provider}
      </Fact>
      <Fact className="font-id text-foreground">{view.model}</Fact>
      {view.updatedBy && (
        <Fact>
          set up by {view.updatedBy}
          {view.updatedAt && ` on ${calendarDate(view.updatedAt)}`}
        </Fact>
      )}
    </>
  )

  return (
    <>
      {line && (
        <IdentityHeader
          label="About the assistant"
          mark={view.configured ? assistantProduct(view) : undefined}
          fallback={Sparkles}
          title="Assistant"
          state={
            view.configured ? (
              <Status tone="running" label="on" />
            ) : (
              <Status tone="stopped" label="off" />
            )
          }
          facts={
            answers || (
              <Fact>{admin ? "no provider set up" : "an administrator chooses who answers"}</Fact>
            )
          }
          command={
            !view.configured &&
            admin && (
              <Button size="sm" onClick={() => setEditing({})}>
                <Sparkles />
                Set up the assistant
              </Button>
            )
          }
        />
      )}
      <div className="settings-column animate-rise">
        <FormSections>
          {(!line || (view.configured && admin)) && (
            <SettingSection
              id="assistant-model"
              title="Model"
              state={
                view.configured ? (
                  !line && <FactLine>{answers}</FactLine>
                ) : (
                  <span className="font-medium text-foreground">The assistant is off</span>
                )
              }
              actions={
                view.configured && (
                  <ModelPicker
                    settings={view}
                    onChanged={agentModelChanged}
                    className="h-8 rounded-full bg-fill px-3 hover:bg-fill-hover"
                  />
                )
              }
            >
              {/* Off, the way to turn it on is the section's one command: under
                  the words on a phone and at their full width, where beside
                  them it squeezed the head into a column a word wide. */}
              {!view.configured && admin && (
                <Button
                  onClick={() => setEditing({})}
                  className="h-auto min-h-(--control-h) py-1 text-balance whitespace-normal max-sm:w-full"
                >
                  <Sparkles />
                  Set up the assistant
                </Button>
              )}
            </SettingSection>
          )}

          <SettingSection
            title="Providers"
            state={
              saved.length > 0
                ? `${saved.length} of ${presets.length} set up`
                : `${presets.length} to choose from`
            }
          >
            <ChoiceGrid columns={2} role="list" aria-label="Providers">
              {[...saved, ...unsaved].map((preset) => (
                <ProviderCard
                  key={preset.id}
                  preset={preset}
                  profile={profileOf(preset)}
                  admin={admin}
                  onEdit={() => setEditing({ preset: preset.id })}
                />
              ))}
            </ChoiceGrid>
          </SettingSection>

          <SettingSection
            title="Default mode"
            state={`Conversations start on ${MODE_LABEL[mode]}`}
            status={<Explain label="What holds in every mode">{MODES_NOTE}</Explain>}
          >
            <ChoiceGrid role="group" aria-label="Default mode">
              {MODES.map(({ mode: option, icon }, index) => (
                <ChoiceCard
                  key={option}
                  index={index}
                  verb={`${MODE_LABEL[option]}, for new conversations`}
                  title={MODE_LABEL[option]}
                  description={MODE_DETAIL[option]}
                  mark={icon}
                  selected={mode === option}
                  // A role that may not choose reads the choice and is given
                  // no control: the card it is on stays lit, the rest step
                  // back. One write at a time, so a second press waits.
                  disabled={!admin || (choosing !== undefined && choosing !== option)}
                  onClick={() => void setMode(option)}
                />
              ))}
            </ChoiceGrid>
          </SettingSection>

          <SettingSection title="Where it works" state={`${PLACES.length} places`}>
            <ChoiceList aria-label="Where it works" className="grid gap-2 space-y-0 sm:grid-cols-2">
              {PLACES.map((place) => (
                <ChoiceRow
                  key={place.title}
                  href={place.href}
                  verb={place.title}
                  leading={<place.icon aria-hidden className="size-4 text-muted-foreground" />}
                  title={place.title}
                  description={
                    <span className="block wrap-anywhere whitespace-normal">{place.detail}</span>
                  }
                />
              ))}
            </ChoiceList>
          </SettingSection>

          {view.configured && projects.length > 0 && (
            <SettingSection
              title="Ask about a deployment"
              state={
                projects.length > SHOWN_PROJECTS
                  ? `${SHOWN_PROJECTS} of ${projects.length} projects`
                  : plural(projects.length, "project")
              }
            >
              <ChoiceList
                aria-label="Deployments to ask about"
                className="grid gap-2 space-y-0 sm:grid-cols-2"
              >
                {projects.slice(0, SHOWN_PROJECTS).map((deployment) => (
                  <ChoiceRow
                    key={deployment.id}
                    href={`/deploy/${deployment.id}/assistant`}
                    verb={`Ask about ${deployment.name}`}
                    leading={<ProjectMark deployment={deployment} size="sm" />}
                    title={deployment.name}
                  />
                ))}
              </ChoiceList>
            </SettingSection>
          )}
        </FormSections>
      </div>
      {admin && (
        <AssistantSettingsSheet
          open={editing !== null}
          settings={view}
          preset={editing?.preset}
          onClose={() => setEditing(null)}
          onSaved={settings.refresh}
          confirm={confirm}
        />
      )}
      {dialog}
    </>
  )
}

/** As many projects as the section offers; the rest are on Deployments. */
const SHOWN_PROJECTS = 12

/**
 * What is true whichever mode is chosen, behind the head's mark rather than
 * under the cards, where it was a paragraph of four lines. The head says the
 * one thing the paragraph was for: which mode a conversation starts on.
 */
const MODES_NOTE =
  "Anyone asking can change the mode for their own conversation. In every mode it acts as the person asking and within their role, every call it makes is audited, and a person's own credentials (signing in, passkeys, sessions and API keys) stay out of its reach."

/**
 * One provider as a card you pick: its own logo, its name, and the model it
 * answers with once it is set up, or what it is until then. The one in use
 * carries its state as a dot and a word; an administrator's press opens its
 * setup. Every card is one height, set up or not.
 */
function ProviderCard({
  preset,
  profile,
  admin,
  onEdit,
}: {
  preset: AssistantPreset
  profile?: AssistantProfile
  admin: boolean
  onEdit: () => void
}) {
  const inner = (
    <>
      <ProductLogo id={preset.product || undefined} size="md" fallback={Sparkles} />
      <span className="min-w-0 flex-1 @max-3xs/provider:contents">
        <span className="block truncate text-body font-medium @max-3xs/provider:wrap-anywhere @max-3xs/provider:whitespace-normal">
          {preset.label}
        </span>
        <span
          className={cn(
            "block truncate text-hint text-muted-foreground @max-3xs/provider:col-span-full @max-3xs/provider:wrap-anywhere @max-3xs/provider:whitespace-normal",
            profile && "font-id",
          )}
        >
          {profile ? (profile.modelLabel ?? profile.model) : preset.detail}
        </span>
      </span>
      {profile?.active ? (
        <Status tone="running" label="In use" />
      ) : profile ? (
        <Status tone="stopped" label="Saved" />
      ) : null}
    </>
  )
  // At large text sizes keep the logo beside the name and let the detail
  // and state use the full width underneath it.
  const shape =
    "flex h-16 w-full min-w-0 items-center gap-3 rounded-choice px-3 text-left @max-3xs/provider:grid @max-3xs/provider:h-auto @max-3xs/provider:min-h-16 @max-3xs/provider:grid-cols-[auto_minmax(0,1fr)] @max-3xs/provider:gap-2 @max-3xs/provider:py-3 @max-3xs/provider:[--spacing:4px] @max-3xs/provider:[&>:last-child]:col-span-full"
  return (
    <div
      role="listitem"
      data-slot="assistant-provider"
      data-preset={preset.id}
      data-saved={Boolean(profile)}
      className="@container/provider min-w-0"
    >
      {admin ? (
        <PickSurface chosen={profile?.active}>
          <button
            type="button"
            onClick={onEdit}
            aria-label={`${preset.label}: ${profile ? "edit" : "set up"}`}
            className={cn(shape, "focus-ring")}
          >
            {inner}
          </button>
        </PickSurface>
      ) : (
        <PickSurface inert chosen={profile?.active} className={shape}>
          {inner}
        </PickSurface>
      )}
    </div>
  )
}
