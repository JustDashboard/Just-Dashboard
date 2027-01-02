"use client"

import { useConfirm } from "@/components/confirm-dialog"
import { Field, OptionList, OptionRow } from "@/components/form"
import {
  HSTS_DEFAULT_MAX_AGE,
  HSTS_MAX_AGES,
  HSTS_PRELOAD_MAX_AGE,
  withPreload,
  type HSTSValues,
} from "@/components/hsts-fields-model"
import { Select, SelectItem } from "@/components/ui/select"

/**
 * Sites and deployment routes offer the same header once HTTPS is available.
 * The page owns the draft. Preload changes its dependent fields together,
 * only after the operator has read what persists beyond this server.
 */
export function HSTSFields({
  id,
  domain,
  value,
  onChange,
  disabled,
  info,
  trailing,
  children,
}: {
  id: string
  domain?: string
  value: HSTSValues
  /** Only the changed fields. An explicit undefined clears a saved override. */
  onChange: (change: HSTSValues) => void
  disabled?: boolean
  /** In site Settings the lifetime tip lives beside the label. */
  info?: boolean
  trailing?: React.ReactNode
  children?: React.ReactNode
}) {
  const { confirm, dialog } = useConfirm()
  const maxAge = value.maxAge || HSTS_DEFAULT_MAX_AGE
  const listed = HSTS_MAX_AGES.some((age) => age.value === maxAge)
  const tip = "Start short while checking every subdomain works over HTTPS, then raise it."
  const askPreload = () =>
    confirm({
      title: "Ask browsers to preload HSTS",
      description: (
        <>
          <p>
            Once a domain is on the browser preload list, every subdomain must serve HTTPS. Removal
            takes months of browser releases.
          </p>
          <p>
            The policy will cover all subdomains for at least a year. Adding{" "}
            <code className="font-mono">preload</code> to the header lets{" "}
            <span className="wrap-anywhere">{domain || "the domain"}</span> be submitted to the
            list.
          </p>
        </>
      ),
      confirmLabel: "Turn on preload",
      sendsNothing: true,
      action: async () => onChange(withPreload(value)),
    })

  return (
    <div data-slot="hsts-fields" className="space-y-3">
      <Field
        label="Remember for"
        htmlFor={id}
        hint={info ? undefined : tip}
        info={info ? tip : undefined}
        trailing={trailing}
      >
        <Select
          id={id}
          className="w-full"
          disabled={disabled}
          value={String(maxAge)}
          onValueChange={(age) =>
            onChange({ maxAge: Number(age) === HSTS_DEFAULT_MAX_AGE ? undefined : Number(age) })
          }
        >
          {!listed && <SelectItem value={String(maxAge)}>{`${maxAge} seconds`}</SelectItem>}
          {HSTS_MAX_AGES.map((age) => (
            <SelectItem
              key={age.value}
              value={String(age.value)}
              disabled={value.preload && age.value < HSTS_PRELOAD_MAX_AGE}
            >
              {age.label}
            </SelectItem>
          ))}
        </Select>
      </Field>
      {/* In a nested flow at large type, give the consequences the whole
          line before the switch would split even “Preload” into two. */}
      <OptionList className="[&_[role=switch]]:ml-auto [&_label]:flex-wrap [&_label>span]:grow [&_label>span]:basis-32">
        <OptionRow
          title="Include subdomains"
          hint="Every subdomain must serve HTTPS too, including those on other servers."
          checked={Boolean(value.includeSubDomains)}
          disabled={disabled}
          onCheckedChange={(on) =>
            onChange({
              includeSubDomains: on || undefined,
              preload: on ? value.preload : undefined,
            })
          }
        />
        <OptionRow
          title="Preload"
          hint="Lets browsers ship with the domain. Requires a year and all subdomains. Removal can take months."
          checked={Boolean(value.preload)}
          disabled={disabled}
          onCheckedChange={(on) => (on ? askPreload() : onChange({ preload: undefined }))}
        />
      </OptionList>
      {children}
      {dialog}
    </div>
  )
}
