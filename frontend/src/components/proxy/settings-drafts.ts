import type { ProxySetting, ProxySettings } from "@/lib/types"

export type SettingDrafts = Record<string, { base: ProxySetting; value: string }>

/** Unset text fields show nginx's default as a placeholder. Choices show it selected. */
export function initialOf(setting: ProxySetting): string {
  return setting.set || setting.choices ? setting.value : ""
}

export function normal(value: string) {
  return value.trim().replace(/\s+/g, " ")
}

/**
 * Keep the text as typed while editing, including a space between two TLS
 * protocols. On a fresh read, let go of anything reverted to the old value
 * or already applied on the server. Neither should become a later edit.
 */
export function reconcileDrafts(
  drafts: SettingDrafts,
  before: ProxySettings,
  after: ProxySettings,
) {
  const kept = { ...drafts }
  for (const setting of [...before.settings, ...after.settings]) {
    const draft = kept[setting.name]
    if (draft && normal(draft.value) === normal(initialOf(setting))) delete kept[setting.name]
  }
  return kept
}

/** A line can move when another directive changes. A different file or value needs a decision. */
export function settingChanges(drafts: SettingDrafts, report: ProxySettings) {
  const changes: { name: string; value: string }[] = []
  const conflicts = new Set<string>()
  const missing = new Set(Object.keys(drafts))
  for (const setting of report.settings) {
    const { name } = setting
    missing.delete(name)
    const draft = drafts[name]
    if (!draft || normal(draft.value) === normal(initialOf(setting))) continue
    changes.push({ name, value: normal(draft.value) })
    const { base } = draft
    if (
      base.set !== setting.set ||
      base.file !== setting.file ||
      normal(base.value) !== normal(setting.value)
    ) {
      conflicts.add(name)
    }
  }
  return { changes, conflicts, missing }
}
