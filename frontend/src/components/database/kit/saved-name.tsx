import { Field } from "@/components/form"
import { Input } from "@/components/ui/input"

/** A saved statement's name. Each editor owns its storage, limits and collision policy. */
export function SavedName({
  id,
  name,
  onName,
  placeholder,
  hint,
  maxLength,
  error,
}: {
  id: string
  name: string
  onName: (value: string) => void
  placeholder: string
  hint: string
  maxLength?: number
  error?: string
}) {
  return (
    <Field label="Name" htmlFor={id} hint={hint} error={error}>
      <Input
        id={id}
        autoFocus
        autoComplete="off"
        maxLength={maxLength}
        value={name}
        placeholder={placeholder}
        onChange={(event) => onName(event.target.value)}
      />
    </Field>
  )
}
