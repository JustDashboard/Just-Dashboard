"use client"

import { Field, FieldRow, FormSection, OptionList, OptionRow } from "@/components/form"
import { Input } from "@/components/ui/input"
import { Select, SelectItem } from "@/components/ui/select"
import { CAKE_NUMBERS, type CakeNumbers } from "./cake-profile"
import type { SQMDraft } from "./sqm-profile"
import type { UploadDraft } from "./upload-profile"

type CommonDraft = Pick<SQMDraft, "diffserv" | "nat" | "linkLayer"> & CakeNumbers
type Fairness<F extends string> = F | "triple-isolate" | "flows"
type Choice<K extends string> = readonly [K, string]

/** Fairness follows the direction. The extra switches keep their own polarity and payload. */
export function CakeFields<F extends SQMDraft["flowMode"] | UploadDraft["flowMode"]>({
  id,
  draft,
  disabled,
  onChange,
  hostChoice,
  hint,
  classes,
  fairness,
  nat,
  children,
}: {
  id: "upload" | "sqm"
  draft: CommonDraft & { flowMode: Fairness<F> }
  disabled: boolean
  onChange: (patch: Partial<CommonDraft & { flowMode: Fairness<F> }>) => void
  hostChoice: Choice<F>
  hint: string
  classes: string
  fairness: string
  nat: string
  children: React.ReactNode
}) {
  const number = (key: keyof CakeNumbers, suffix: string = key) => {
    const { field, min, max, hint } = CAKE_NUMBERS[key]
    const control = `${id}-${suffix}`
    return (
      <Field label={field} htmlFor={control} hint={`${min} to ${max}. ${hint}`}>
        <Input
          id={control}
          inputMode="numeric"
          autoComplete="off"
          value={draft[key]}
          disabled={disabled}
          onChange={(event) => onChange({ [key]: event.target.value })}
          className="font-mono"
        />
      </Field>
    )
  }
  return (
    <FormSection title={id === "upload" ? "Upload CAKE profile" : "Download CAKE profile"}>
      <p className="text-hint text-muted-foreground">{hint}</p>
      <FieldRow>
        <ProfileChoice<CommonDraft["diffserv"]>
          id={`${id}-classes`}
          label="Traffic classes"
          value={draft.diffserv}
          choices={[
            ["besteffort", "One class"],
            ["diffserv3", "Three DSCP classes"],
            ["diffserv4", "Four DSCP classes"],
          ]}
          hint={classes}
          disabled={disabled}
          onChange={(diffserv) => onChange({ diffserv })}
        />
        <ProfileChoice<Fairness<F>>
          id={`${id}-fairness`}
          label="Fairness"
          value={draft.flowMode}
          choices={[
            hostChoice,
            ["triple-isolate", "Source, destination and flows"],
            ["flows", "Flows only"],
          ]}
          hint={fairness}
          disabled={disabled}
          onChange={(flowMode) => onChange({ flowMode })}
        />
      </FieldRow>
      <OptionList>
        <OptionRow
          title="Look up NAT host addresses"
          hint={nat}
          checked={draft.nat}
          disabled={disabled}
          onCheckedChange={(nat) => onChange({ nat })}
        />
        {children}
      </OptionList>
      <ProfileChoice<CommonDraft["linkLayer"]>
        id={`${id}-link-layer`}
        label="Link accounting"
        value={draft.linkLayer}
        choices={[
          ["noatm", "No cell accounting"],
          ["atm", "ATM cells (ADSL)"],
          ["ptm", "PTM framing (VDSL)"],
        ]}
        hint="Match the access link. Encapsulation overhead is an operator estimate."
        disabled={disabled}
        onChange={(linkLayer) => onChange({ linkLayer })}
      />
      <FieldRow>
        {number("overhead")}
        {number("mpu")}
      </FieldRow>
      {number("rttMillis", "rtt")}
    </FormSection>
  )
}

function ProfileChoice<K extends string>({
  id,
  label,
  hint,
  value,
  choices,
  disabled,
  onChange,
}: {
  id: string
  label: string
  hint: string
  value: K
  choices: Choice<K>[]
  disabled: boolean
  onChange: (value: K) => void
}) {
  return (
    <Field label={label} htmlFor={id} hint={hint}>
      <Select
        value={value}
        onValueChange={(key) => {
          const selected = choices.find(([value]) => value === key)
          if (selected) onChange(selected[0])
        }}
        disabled={disabled}
        id={id}
        className="w-full"
      >
        {choices.map(([key, title]) => (
          <SelectItem key={key} value={key}>
            {title}
          </SelectItem>
        ))}
      </Select>
    </Field>
  )
}
