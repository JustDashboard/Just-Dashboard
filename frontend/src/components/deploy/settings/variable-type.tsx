"use client"

import { cn } from "@/lib/utils"
import type { DeploymentVariable } from "@/lib/types"
import { ProductLogo } from "@/components/product-logo"
import { Segments } from "@/components/segments"
import { Code, Eye, EyeOff, LockClosed } from "@/components/icons"
import { secretValueField } from "@/lib/secret-field"
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@/components/ui/input-group"

/**
 * A variable's two faces, shared by an environment's variables and the
 * shared ones they read, so the two lists draw and choose a type alike.
 */

type Sensitivity = DeploymentVariable["sensitivity"]

/**
 * The tile a variable is drawn on: the service its name says holds it, the
 * engine a reference points at, or — for a name that says nothing — a lock
 * for a secret and brackets for a setting. Never a guess: `DATABASE_URL`
 * without a reference is no product.
 */
export function VariableMark({
  variable,
  product,
}: {
  variable: Pick<DeploymentVariable, "sensitivity">
  product?: string
}) {
  return (
    <ProductLogo
      size="sm"
      id={product}
      fallback={variable.sensitivity === "secret" ? LockClosed : Code}
    />
  )
}

/**
 * A stored value read back, drawn in the place its mask was, so revealing one
 * moves nothing on the page. It was a framed band under the row, which pushed
 * every variable below it down for the length of a look. One line however long
 * the value is: it scrolls sideways, a press selects all of it, and the row's
 * copy verb takes it exactly, line breaks included. A press stays here because
 * the row around it opens the editor.
 */
export function RevealedValue({ name, value }: { name: string; value: string }) {
  return (
    // eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- a value to read and select: it scrolls sideways under the keyboard, and its onClick only keeps the press from the row around it
    <span
      // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- a value to read and select: it scrolls sideways under the keyboard, and its onClick only keeps the press from the row around it
      tabIndex={0}
      aria-label={`Value of ${name}`}
      onClick={(event) => event.stopPropagation()}
      className={cn(
        "block h-4 animate-rise cursor-text [scrollbar-width:none] overflow-x-auto rounded-sm font-mono leading-4 whitespace-nowrap focus-ring-inset select-all [&::-webkit-scrollbar]:hidden",
        value ? "text-foreground" : "text-muted-foreground",
      )}
    >
      {value || "empty"}
    </span>
  )
}

/**
 * Secret or setting, as the two faces of one control. It was two filter chips
 * — a control for narrowing a list, pressed into service as a choice — beside
 * a field three times their height.
 */
export function ValueType({
  value,
  onChange,
}: {
  value: Sensitivity
  onChange: (value: Sensitivity) => void
}) {
  return (
    <Segments<Sensitivity>
      activation="manual"
      label="Value type"
      size="field"
      value={value}
      onChange={onChange}
      options={[
        {
          value: "secret",
          label: "Secret",
          icon: <LockClosed className={cn("size-3.5", value === "secret" && "text-brand")} />,
        },
        {
          value: "plain",
          label: "Config",
          icon: <Code className={cn("size-3.5", value === "plain" && "text-brand")} />,
        },
      ]}
      className="max-sm:w-full max-sm:[&>button]:flex-1"
    />
  )
}

/**
 * Both scopes mask a secret until the operator asks to see this draft.
 * Reading a saved value and generating a replacement are environment commands.
 */
export function VariableValueInput({
  id,
  value,
  secret,
  shown,
  onShownChange,
  onChange,
  required,
  invalid,
  placeholder,
  children,
}: {
  id: string
  value: string
  secret: boolean
  shown: boolean
  onShownChange: (shown: boolean) => void
  onChange: (value: string) => void
  required?: boolean
  invalid?: boolean
  placeholder?: string
  children?: React.ReactNode
}) {
  const canShow = secret && value.length > 0
  return (
    <InputGroup>
      <InputGroupInput
        id={id}
        {...secretValueField(secret && !shown)}
        value={value}
        onChange={(event) => {
          if (!event.target.value) onShownChange(false)
          onChange(event.target.value)
        }}
        required={required}
        aria-invalid={invalid}
        placeholder={placeholder}
      />
      {(canShow || children) && (
        <InputGroupAddon align="inline-end" className="gap-0 p-0">
          {canShow && (
            <InputGroupButton
              aria-label={shown ? "Hide value" : "Show value"}
              onClick={() => onShownChange(!shown)}
            >
              {shown ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
            </InputGroupButton>
          )}
          {children}
        </InputGroupAddon>
      )}
    </InputGroup>
  )
}
