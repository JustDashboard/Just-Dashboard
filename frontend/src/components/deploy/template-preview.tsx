"use client"

import type { BlueprintDetail } from "@/lib/types"
import { FormNote } from "@/components/form"
import { ProductLogo, imageProduct } from "@/components/product-logo"
import { Tag } from "@/components/tag"
import { MonoValue } from "@/components/wire/mono-value"

/** The tag is often the only difference between images. Give it the full line
 * under the service name even in a narrow sheet. */
export function TemplateService({
  name,
  image,
  isPublic,
  role,
}: {
  name: string
  image: string
  isPublic?: boolean
  role?: string
}) {
  return (
    <li className="flex min-w-0 items-center gap-2 text-body">
      <ProductLogo id={imageProduct(image)} size="sm" />
      <div className="min-w-0 flex-1 wrap-anywhere">
        <div className="flex items-baseline gap-2">
          <span className="min-w-0 font-id">{name}</span>
          {isPublic ? <Tag tone="success">Public</Tag> : role && <Tag>{role}</Tag>}
        </div>
        <p className="font-id text-hint text-muted-foreground">{image}</p>
      </div>
    </li>
  )
}

/**
 * What a template made from a Compose file or a deployment will ask, read off
 * the definition the server built in a dry run: what it runs, which answers
 * the next deployment gives when it chooses it, which secrets are asked for
 * on its Variables screen, and which are generated there. Nothing in it is a
 * value of the deployment it came from — the definition holds none.
 */
export function TemplatePreviewFacts({ definition }: { definition: BlueprintDetail }) {
  const inputs = definition.inputs ?? []
  const asked = inputs.filter((input) => input.kind !== "secret")
  const secrets = inputs.filter((input) => input.kind === "secret")
  const generated = definition.secrets ?? []
  const services = definition.services ?? []
  return (
    <div
      className="min-w-0 space-y-4 wrap-anywhere"
      role="group"
      aria-label="What the template asks"
    >
      <div className="min-w-0 space-y-1.5">
        <p className="eyebrow">Runs</p>
        {services.length > 0 ? (
          <ul className="min-w-0 space-y-3">
            {services.map((service) => (
              <TemplateService
                key={service.name}
                name={service.name}
                image={service.image.reference}
                isPublic={service.ports?.some((port) => port.exposure === "proxy")}
              />
            ))}
          </ul>
        ) : (
          <p className="flex min-w-0 items-center gap-2 text-body">
            <ProductLogo id={imageProduct(definition.image.reference)} size="sm" />
            <span className="min-w-0 font-id text-foreground">{definition.image.reference}</span>
          </p>
        )}
      </div>
      {asked.length > 0 && (
        <div className="min-w-0 space-y-1.5">
          <p className="eyebrow">Template inputs</p>
          <ul className="min-w-0 space-y-1 text-body">
            {asked.map((input) => (
              <li key={input.name} className="min-w-0">
                <span className="text-foreground">{input.label}</span>
                <span className="text-hint text-muted-foreground">
                  {input.default
                    ? ` — defaults to ${input.default}`
                    : input.required
                      ? " — required"
                      : " — optional"}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {secrets.length > 0 && (
        <div className="min-w-0 space-y-1.5">
          <p className="eyebrow">Secrets to enter in Variables</p>
          <p className="min-w-0 font-id text-body break-words text-foreground">
            <MonoValue value={secrets.map((input) => input.variable).join(", ")} />
          </p>
        </div>
      )}
      {generated.length > 0 && (
        <div className="min-w-0 space-y-1.5">
          <p className="eyebrow">Generated per deployment</p>
          <p className="min-w-0 font-id text-body break-words text-foreground">
            <MonoValue value={generated.map((secret) => secret.variable).join(", ")} />
          </p>
        </div>
      )}
      <FormNote>
        Each deployment uses its own secrets and domain. The template saves neither.
      </FormNote>
    </div>
  )
}
