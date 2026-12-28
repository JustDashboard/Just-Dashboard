import { Field, FieldRow } from "@/components/form"
import { Input } from "@/components/ui/input"
import { Select, SelectItem } from "@/components/ui/select"

/** Local Git can derive the folder from a URL. A GitHub App clone supplies
 * its repository name and requires an explicit folder. */
export function CloneDestination({
  roots,
  parent,
  onParent,
  name,
  onName,
  suggested,
  problem,
  disabled,
}: {
  roots?: string[]
  parent: string
  onParent: (parent: string) => void
  name: string
  onName: (name: string) => void
  suggested?: string
  problem?: string
  disabled?: boolean
}) {
  const local = suggested !== undefined
  const id = local ? "clone-name" : "github-clone-name"
  return (
    <FieldRow>
      <Field label="Into">
        <Select
          value={parent}
          onValueChange={onParent}
          className="w-full font-mono"
          aria-label="Into"
          disabled={disabled || !roots?.length}
          placeholder={roots ? "No Local Git roots" : "Reading the roots…"}
        >
          {roots?.map((root) => (
            <SelectItem key={root} value={root} className="font-mono">
              {root}
            </SelectItem>
          ))}
        </Select>
      </Field>
      <Field
        label={local ? "Folder name" : "Folder"}
        htmlFor={id}
        error={problem}
        hint={local ? "Leave empty to use the name from the URL." : undefined}
      >
        <Input
          id={id}
          autoComplete="off"
          spellCheck={false}
          value={name}
          onChange={(e) => onName(e.target.value)}
          disabled={disabled}
          placeholder={local ? suggested || "repo" : undefined}
          className="font-mono"
        />
      </Field>
    </FieldRow>
  )
}
