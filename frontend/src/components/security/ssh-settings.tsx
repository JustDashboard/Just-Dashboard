"use client"

import { TextLink } from "@/components/inline-link"
import { Explain } from "@/components/explain"
import { useEffect } from "react"
import { plural } from "@/lib/format"
import { useSessionState } from "@/lib/view-state"
import type { SSHDConfig, SSHSetting } from "@/lib/types"
import { cn } from "@/lib/utils"
import { ChipCount, FilterChip } from "@/components/chips"
import { FormSections } from "@/components/form"
import { Key } from "@/components/icons"
import { SaveBarProvider } from "@/components/settings/save-bar"
import { SettingForm, SettingSection, settingStatus } from "@/components/settings/setting-card"
import { SettingsColumn } from "@/components/settings/settings-column"
import { Segments } from "@/components/segments"
import { SettingsIndex, type IndexedSection } from "@/components/security/settings-index"
import {
  BASTION_PROFILE,
  JUMP_KEYS,
  JumpGenerator,
  JumpHostSection,
  jumpProfiled,
} from "@/components/security/bastion"
import {
  SSH_GROUPS,
  choiceControl,
  keyCount,
  placeholderOf,
  riskOf,
  settingGroup,
} from "@/components/security/ssh-model"
import { Notice } from "@/components/state"
import { Input } from "@/components/ui/input"
import { Select, SelectItem } from "@/components/ui/select"
import { Switch } from "@/components/ui/switch"

/**
 * The SSH page's Settings view: sshd's directives in four short groups
 * (Authentication, Access, Sessions, Forwarding). Centre the section menu,
 * fields and inline save bar together in the active view.
 * Changes are staged in a draft the page holds above its views,
 * so switching to the Overview and back keeps them; Save opens the review
 * (`ssh-review.tsx`).
 *
 * Only the directives the installed sshd understands are sent, so the form
 * never offers a line that would stop sshd from starting.
 */
export function SSHSettings({
  config,
  pending,
  onStage,
  onDiscard,
  saving,
  onSave,
  focus,
}: {
  config: SSHDConfig
  pending: Record<string, string>
  onStage: (changes: Record<string, string>) => void
  onDiscard: () => void
  saving: boolean
  onSave: () => Promise<boolean>
  /** The directive to bring into view and focus, each time `n` changes. */
  focus?: { key: string; n: number }
}) {
  const [only, setOnly] = useSessionState<"all" | "edited">("security.ssh.only", "all")
  const usePam = config.facts?.usePam

  const valueOf = (setting: SSHSetting) => pending[setting.key] ?? setting.value
  const changed = (setting: SSHSetting) =>
    pending[setting.key] !== undefined && pending[setting.key] !== setting.value
  const setting = (key: string) => config.settings.find((s) => s.key === key)
  const draft = (key: string) => {
    const s = setting(key)
    return s ? valueOf(s) : undefined
  }

  const focusKey = focus?.key
  const focusN = focus?.n
  useEffect(() => {
    if (!focusKey || !config.settings.some((s) => s.key === focusKey)) return
    // A remembered filter must not hide the directive the reader came for.
    setOnly("all")
    const timer = window.setTimeout(() => {
      const control = document.getElementById(`ssh-${focusKey}`)
      control?.closest("[data-slot=ssh-setting]")?.scrollIntoView({ block: "center" })
      control?.focus({ preventScroll: true })
    }, 0)
    return () => window.clearTimeout(timer)
  }, [focusKey, focusN, config.settings, setOnly])

  const forwarding = config.settings.filter((s) => settingGroup(s) === "Forwarding")
  const jumpable = setting("allowtcpforwarding") !== undefined
  const edited = config.settings.filter(changed).length
  const showing = only === "edited" && edited > 0 ? "edited" : "all"
  const visible = (s: SSHSetting) => showing === "all" || changed(s)
  const groups = SSH_GROUPS.filter((group) => group !== "Forwarding" || !jumpable)
  const firstGroup = groups.find((group) =>
    config.settings.some((s) => settingGroup(s) === group && visible(s)),
  )
  const profiled = jumpProfiled(draft)
  const count = keyCount(config)

  // Narrows the form to what the draft changes. It stands at the end of the
  // first section's title line, and only while something is edited.
  const onlyEdited = edited > 0 && (
    <FilterChip
      selected={showing === "edited"}
      onClick={() => setOnly(showing === "edited" ? "all" : "edited")}
    >
      <span style={{ color: "var(--git-modified)" }}>Edited</span>
      <ChipCount>{edited}</ChipCount>
    </FilterChip>
  )

  const row = (s: SSHSetting) => (
    <SettingRow
      key={s.key}
      setting={s}
      value={valueOf(s)}
      changed={changed(s)}
      risk={riskOf(s.key, valueOf(s), usePam)}
      managedFile={config.managedFile}
      note={
        s.key === "port" && config.socket?.unit
          ? config.socket.generated
            ? `${config.socket.unit} holds this listener and takes its port from this setting.`
            : `${config.socket.unit} holds this listener. A port change also updates and restarts it.`
          : undefined
      }
      onChange={(value) => onStage({ [s.key]: value })}
    />
  )

  const indexed: IndexedSection[] = [
    ...groups.flatMap((group) => {
      const settings = config.settings.filter((s) => settingGroup(s) === group && visible(s))
      return settings.length > 0
        ? [
            {
              id: sectionId(group),
              title: group,
              count: settings.length,
              edited: settings.some(changed),
            },
          ]
        : []
    }),
    ...(jumpable && forwarding.some(visible)
      ? [
          {
            id: sectionId("Forwarding"),
            title: "Forwarding",
            count: forwarding.filter(visible).length,
            edited: forwarding.some(changed),
          },
        ]
      : []),
    ...(jumpable ? [{ id: sectionId("Connect through it"), title: "Connect through it" }] : []),
  ]

  return (
    <div className="settings-column space-y-4">
      <SettingsIndex label="Sections of sshd's settings" sections={indexed} noun="directive" />
      <SettingsColumn sectioned={false}>
        <SaveBarProvider inline>
          {count.known && count.accounts === 0 && (
            <Notice tone="warning" icon={Key} title="No account holds an SSH key">
              Passwords stay on until one does. <TextLink href="/system-users">Add a key</TextLink>
            </Notice>
          )}

          {!firstGroup && onlyEdited && <div className="flex justify-end">{onlyEdited}</div>}

          <SettingForm
            name="sshd settings"
            canEdit
            dirty={edited > 0}
            changes={edited}
            saving={saving}
            applies="immediately"
            onSave={onSave}
            onDiscard={onDiscard}
          >
            {groups.map((group) => {
              const settings = config.settings.filter(
                (s) => settingGroup(s) === group && visible(s),
              )
              if (settings.length === 0) return null
              return (
                <SettingSection
                  key={group}
                  id={sectionId(group)}
                  title={group}
                  status={settingStatus({ dirty: settings.some(changed) })}
                  actions={
                    <>
                      <SectionCount>{plural(settings.length, "directive")}</SectionCount>
                      {group === firstGroup ? onlyEdited || undefined : undefined}
                    </>
                  }
                >
                  <div className="divide-y divide-hairline">{settings.map(row)}</div>
                </SettingSection>
              )
            })}
            {jumpable && forwarding.some(visible) && (
              <JumpHostSection
                id={sectionId("Forwarding")}
                count={
                  <SectionCount>
                    {plural(forwarding.filter(visible).length, "directive")}
                  </SectionCount>
                }
                value={draft}
                edited={forwarding.some(changed)}
                profiled={profiled}
                onPreset={() => onStage(BASTION_PROFILE)}
                rows={[
                  // The jump host's own directives first, in the profile's order.
                  ...JUMP_KEYS.map(setting).filter((s) => s !== undefined),
                  ...forwarding.filter((s) => !JUMP_KEYS.includes(s.key)),
                ]
                  .filter(visible)
                  .map(row)}
              />
            )}
          </SettingForm>

          {jumpable && (
            <FormSections>
              <SettingSection id={sectionId("Connect through it")} title="Connect through it">
                <JumpGenerator
                  value={draft}
                  saved={setting("allowtcpforwarding")?.value}
                  port={config.ports[0] ?? "22"}
                  user={config.keyedAccounts[0]?.user ?? "user"}
                />
              </SettingSection>
            </FormSections>
          )}
        </SaveBarProvider>
      </SettingsColumn>
    </div>
  )
}

/** A section's element id, which the index scrolls to. */
const sectionId = (title: string) => `ssh-section-${title.toLowerCase().replace(/\W+/g, "-")}`

/** The width a row's control and the line under it share. */
const CONTROL = "@md/ssh-setting:w-52"

/**
 * One directive on a hairline, as two lines on two columns: its name, its
 * risk in a word and why behind the ⓘ, beside its control on the same axis;
 * under them its key in mono, beside what sshd still runs while a value is
 * staged. On a phone a field takes its own line. The key and live value
 * always have space reserved so that staging a change moves no other row.
 */
function SettingRow({
  setting,
  value,
  changed,
  risk,
  managedFile,
  note,
  onChange,
}: {
  setting: SSHSetting
  value: string
  changed: boolean
  risk?: { word: string; tone: "warning" | "danger" }
  managedFile?: string
  /** An aside that belongs to this directive alone: the socket that holds Port. */
  note?: string
  onChange: (value: string) => void
}) {
  const id = `ssh-${setting.key}`
  const control = setting.kind === "choice" ? choiceControl(setting) : setting.kind
  const origin =
    setting.origin && setting.origin !== managedFile
      ? `Set in ${setting.origin}${setting.originLine ? `, line ${setting.originLine}` : ""}.`
      : undefined
  return (
    <div
      data-slot="ssh-setting"
      data-edited={changed || undefined}
      className="@container/ssh-setting grid min-h-[4.25rem] min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-0.5 py-2.5"
    >
      <div
        className={cn(
          "flex min-w-0 items-center gap-2",
          control !== "switch" && "@max-md/ssh-setting:col-span-2",
        )}
      >
        <label htmlFor={id} className="min-w-0 text-sm leading-snug font-medium wrap-anywhere">
          {setting.label}
        </label>
        {risk && (
          <span
            data-slot="ssh-risk"
            className={cn(
              "shrink-0 text-hint",
              risk.tone === "danger" ? "text-destructive" : "text-warning",
            )}
          >
            {risk.word}
          </span>
        )}
        <Explain layout="control" label={`About ${setting.label}`}>
          {setting.detail}
          {setting.risk && <span className="mt-1 block">{setting.risk}</span>}
          {(origin || note) && (
            <span className="mt-1 block text-muted-foreground">
              {[origin, note].filter(Boolean).join(" ")}
            </span>
          )}
        </Explain>
      </div>

      <div
        className={cn(
          "flex min-h-8 min-w-0 items-center justify-end pointer-coarse:min-h-11",
          CONTROL,
          control !== "switch" && "@max-md/ssh-setting:col-span-2 @max-md/ssh-setting:my-1",
        )}
      >
        {control === "switch" ? (
          <Switch
            id={id}
            aria-label={setting.label}
            checked={value === "yes"}
            onCheckedChange={(on) => onChange(on ? "yes" : "no")}
          />
        ) : control === "segments" ? (
          <Segments
            id={id}
            label={setting.label}
            value={value}
            options={(setting.options ?? []).map((option) => ({ value: option, label: option }))}
            onChange={onChange}
            fill
          />
        ) : control === "select" ? (
          <Select
            value={value}
            onValueChange={onChange}
            id={id}
            size="sm"
            className="w-full"
            aria-label={setting.label}
          >
            {setting.options?.map((option) => (
              <SelectItem key={option} value={option}>
                {option}
              </SelectItem>
            ))}
          </Select>
        ) : (
          <Input
            id={id}
            value={value}
            placeholder={placeholderOf(setting)}
            inputMode={control === "number" ? "numeric" : undefined}
            spellCheck={false}
            autoComplete="off"
            className="h-8 font-mono text-xs"
            aria-label={setting.label}
            onChange={(e) => onChange(e.target.value)}
          />
        )}
      </div>

      <code className="block min-w-0 truncate font-mono text-hint text-muted-foreground">
        {setting.key}
      </code>
      {/* Always there, so a row is one height whatever it has to say. */}
      <p
        className={cn(
          "numeric min-h-4 max-w-full text-right text-hint leading-4 wrap-anywhere text-muted-foreground @max-md/ssh-setting:max-w-36",
          CONTROL,
        )}
      >
        {changed && (
          <span style={{ color: "var(--git-modified)" }}>
            sshd runs <span className="align-top font-mono">{setting.value || "unset"}</span>
          </span>
        )}
      </p>
    </div>
  )
}

/**
 * A section's count at its title line's far end, as `PanelHeader count` draws
 * one. It stands at a chip's height, so the Edited filter and the section's
 * state landing beside it move neither the head nor the rows under it.
 */
function SectionCount({ children }: { children: React.ReactNode }) {
  return (
    <span
      data-slot="panel-count"
      className="numeric mr-1 inline-flex min-h-7 items-center text-hint text-muted-foreground"
    >
      {children}
    </span>
  )
}
