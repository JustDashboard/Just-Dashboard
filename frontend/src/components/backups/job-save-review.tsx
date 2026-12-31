import type { BackupJob } from "@/lib/types"
import type { JobBody } from "@/components/backups/job-draft"
import { Well } from "@/components/panel"

const FIELDS = [
  ["name", "Name"],
  ["sources", "Folders"],
  ["excludes", "Left out"],
  ["targetKind", "Destination kind"],
  ["target", "Destination settings"],
  ["schedule", "Schedule"],
  ["retention", "Backups to keep"],
  ["retentionDays", "Days to keep"],
  ["enabled", "Schedule enabled"],
  ["sqlitePaths", "SQLite files"],
  ["databaseDumps", "Database dumps"],
  ["pauseContainers", "Containers to pause"],
  ["encrypt", "Encrypted"],
  ["recovery", "Recovery check"],
] as const

/** One setting as text that compares: keys in order, nothing as an empty list. */
function shown(value: unknown, key: string) {
  return JSON.stringify(
    value ?? (key === "recovery" ? null : []),
    (_key, part) =>
      part && typeof part === "object" && !Array.isArray(part)
        ? Object.fromEntries(Object.entries(part).sort(([a], [b]) => a.localeCompare(b)))
        : part,
    2,
  )
}

/** The settings the draft would change, by name: what the save bar counts. */
export function changedSettings(current: Partial<Record<string, unknown>>, draft: JobBody) {
  return FIELDS.filter(([key]) => shown(current[key], key) !== shown(draft[key], key))
}

/**
 * The saved job against the draft, setting by setting, for a save the server
 * refused because somebody else saved the job first. It is the one place a
 * job's settings are shown as data rather than as fields: a person deciding
 * whether to write over another person's change has to see both.
 */
export function JobSaveReview({ current, draft }: { current: BackupJob; draft: JobBody }) {
  const changes = changedSettings(current as unknown as Record<string, unknown>, draft)
  if (changes.length === 0) return <p>The saved settings match your draft.</p>
  return (
    <Well plain className="max-h-72 p-1">
      <table className="w-full text-left text-xs">
        <caption className="sr-only">Differences from the current saved backup job</caption>
        <thead>
          <tr className="border-b border-hairline">
            <th className="p-2">Setting</th>
            <th className="p-2">Current saved value</th>
            <th className="p-2">Your draft</th>
          </tr>
        </thead>
        <tbody>
          {changes.map(([key, label]) => (
            <tr key={key} className="border-b border-hairline last:border-b-0">
              <th className="p-2 align-top font-medium">{label}</th>
              <td className="p-2 align-top">
                <pre className="wrap-anywhere whitespace-pre-wrap">
                  {shown((current as unknown as Record<string, unknown>)[key], key)}
                </pre>
              </td>
              <td className="p-2 align-top">
                <pre className="wrap-anywhere whitespace-pre-wrap">{shown(draft[key], key)}</pre>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </Well>
  )
}
